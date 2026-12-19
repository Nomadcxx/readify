import { createProvider } from '../providers/registry';
import type {
  BackgroundRequest,
  CacheStatsResponse,
  ContentPushMessage,
  OffscreenEvent,
  TestProviderResponse,
  VoiceListResponse,
} from '../shared/messages';
import {
  loadSettings,
  redactSettingsForContent,
  sanitizeContentSettingsPatch,
  saveSettings,
} from '../shared/storage';
import { sendOffscreenCommand } from './offscreen-manager';
import { PlaybackOrchestrator } from './orchestrator';
import { getVoicesForProvider } from './voices';

const orchestrator = new PlaybackOrchestrator();
void orchestrator.ensureReady();

const MENU_READ_SELECTION = 'sai-read-selection';
const MENU_READ_PAGE = 'sai-read-page';
const MENU_OPEN_PDF = 'sai-open-pdf';

function isExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  const extOrigin = chrome.runtime.getURL('');
  return Boolean(sender.url?.startsWith(extOrigin));
}

function isPdfUrl(url?: string): boolean {
  if (!url) return false;
  if (url.startsWith(chrome.runtime.getURL('src/pdf-viewer/pdf-viewer.html'))) return false;
  try {
    const parsed = new URL(url);
    return parsed.pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return url.toLowerCase().endsWith('.pdf');
  }
}

async function openPdfReaderTab(srcUrl?: string): Promise<void> {
  const base = chrome.runtime.getURL('src/pdf-viewer/pdf-viewer.html');
  const url = srcUrl ? `${base}?src=${encodeURIComponent(srcUrl)}` : base;
  await chrome.tabs.create({ url });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_READ_SELECTION,
      title: 'Read selection with Readify',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: MENU_READ_PAGE,
      title: 'Read page with Readify',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_OPEN_PDF,
      title: 'Open PDF in Readify',
      contexts: ['page', 'link'],
      targetUrlPatterns: ['*://*/*.pdf', '*://*/*.pdf?*', 'file:///*.pdf'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_OPEN_PDF) {
    void openPdfReaderTab(info.linkUrl || info.pageUrl);
    return;
  }
  if (!tab?.id) return;
  if (info.menuItemId === MENU_READ_SELECTION) {
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'CMD_READ_SELECTION',
        text: info.selectionText,
      } satisfies ContentPushMessage)
      .catch(() => {});
  } else if (info.menuItemId === MENU_READ_PAGE) {
    chrome.tabs
      .sendMessage(tab.id, { type: 'CMD_TOGGLE_PLAY_PAUSE' } satisfies ContentPushMessage)
      .catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  await orchestrator.ensureReady();
  if (command === 'next-sentence') {
    await orchestrator.nextChunk();
    return;
  }
  if (command === 'prev-sentence') {
    await orchestrator.prevChunk();
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (command === 'toggle-play-pause') {
    chrome.tabs
      .sendMessage(tab.id, { type: 'CMD_TOGGLE_PLAY_PAUSE' } satisfies ContentPushMessage)
      .catch(() => {});
  } else if (command === 'read-selection') {
    chrome.tabs
      .sendMessage(tab.id, { type: 'CMD_READ_SELECTION' } satisfies ContentPushMessage)
      .catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  orchestrator.handleTabClosed(tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const url = changeInfo.url ?? tab.url;
  if (!url) return;
  if (isPdfUrl(url)) {
    chrome.action.setBadgeText({ tabId, text: 'PDF' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#4f46e5' }).catch(() => {});
    if (changeInfo.status === 'loading') {
      const settings = await loadSettings();
      if (settings.autoOpenPdfReader) {
        const viewerUrl = `${chrome.runtime.getURL('src/pdf-viewer/pdf-viewer.html')}?src=${encodeURIComponent(url)}`;
        chrome.tabs.update(tabId, { url: viewerUrl }).catch(() => {});
      }
    }
  } else if (changeInfo.url) {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
});

function isOffscreenEvent(msg: unknown): msg is OffscreenEvent {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    typeof (msg as { type: unknown }).type === 'string' &&
    [
      'OFFSCREEN_SYNC_TICK',
      'OFFSCREEN_CHUNK_ENDED',
      'OFFSCREEN_PLAYBACK_ERROR',
      'OFFSCREEN_MEDIA_ACTION',
      'OFFSCREEN_PREVIEW_ENDED',
    ].includes((msg as { type: string }).type)
  );
}

chrome.runtime.onMessage.addListener((rawMsg: unknown, sender, sendResponse) => {
  if (isOffscreenEvent(rawMsg)) {
    void orchestrator.ensureReady().then(() => orchestrator.handleOffscreenEvent(rawMsg));
    return false;
  }

  const rawType = (rawMsg as { type?: unknown } | null)?.type;
  if (typeof rawType !== 'string') return false;
  if (
    rawType.startsWith('OFFSCREEN_') ||
    rawType === 'STATE_UPDATE' ||
    rawType === 'SYNC_TICK' ||
    rawType === 'PREVIEW_ENDED'
  ) {
    return false;
  }
  const msg = rawMsg as BackgroundRequest;

  (async () => {
    await orchestrator.ensureReady();
    const fromExtPage = isExtensionSender(sender);

    switch (msg.type) {
      case 'START_READING': {
        const tabId = msg.tabId ?? sender.tab?.id ?? null;
        return orchestrator.startReading({
          tabId,
          chunks: msg.chunks,
          startChunkIndex: msg.startChunkIndex,
          pageTitle: msg.pageTitle,
          pageUrl: msg.pageUrl,
          pageFavicon: msg.pageFavicon,
          totalChars: msg.totalChars,
        });
      }
      case 'PAUSE':
        return orchestrator.pause();
      case 'RESUME':
        return orchestrator.resume();
      case 'TOGGLE_PLAY_PAUSE': {
        const st = orchestrator.getState().status;
        return st === 'playing' || st === 'loading'
          ? orchestrator.pause()
          : orchestrator.resume();
      }
      case 'STOP':
        return orchestrator.stop();
      case 'NEXT_CHUNK':
        return orchestrator.nextChunk();
      case 'PREV_CHUNK':
        return orchestrator.prevChunk();
      case 'SEEK_DELTA_MS':
        await orchestrator.seekDeltaMs(msg.deltaMs);
        return orchestrator.getState();
      case 'JUMP_TO_CHUNK':
        return orchestrator.jumpToChunk(msg.chunkIndex);
      case 'SET_RATE':
        return orchestrator.setRate(msg.rate);
      case 'SET_VOLUME':
        return orchestrator.setVolume(msg.volume);
      case 'SET_VOICE_OR_MODEL': {
        const nextState = await orchestrator.setVoiceOrModel(msg);
        return sender.tab?.id !== undefined
          ? orchestrator.getStateForTab(sender.tab.id)
          : nextState;
      }
      case 'GET_STATE': {
        const targetTabId = msg.tabId ?? (fromExtPage ? null : sender.tab?.id ?? null);
        return targetTabId !== null
          ? orchestrator.getStateForTab(targetTabId)
          : orchestrator.getState();
      }
      case 'GET_SETTINGS': {
        const s = await loadSettings();
        return fromExtPage ? s : redactSettingsForContent(s);
      }
      case 'UPDATE_SETTINGS': {
        const patch = fromExtPage ? msg.patch : sanitizeContentSettingsPatch(msg.patch);
        const next = await saveSettings(patch);
        await orchestrator.onSettingsUpdated(next);
        return fromExtPage ? next : redactSettingsForContent(next);
      }
      case 'LIST_VOICES': {
        try {
          const settings = await loadSettings();
          const { voices, cached } = await getVoicesForProvider(
            msg.provider,
            settings,
            Boolean(msg.forceRefresh)
          );
          // Refresh active voice display name & avatar once catalog is hydrated
          void orchestrator.refreshActiveVoiceMeta();
          return { ok: true, voices, cached } satisfies VoiceListResponse;
        } catch (err) {
          return {
            ok: false,
            voices: [],
            error: err instanceof Error ? err.message : String(err),
          } satisfies VoiceListResponse;
        }
      }
      case 'TEST_PROVIDER': {
        const settings = await loadSettings();
        const provider = createProvider(msg.provider, settings);
        const res = await provider.testConnection();
        return res satisfies TestProviderResponse;
      }
      case 'GET_CACHE_STATS': {
        const stats = await orchestrator.cache.stats();
        return stats satisfies CacheStatsResponse;
      }
      case 'CLEAR_CACHE': {
        await orchestrator.cache.clear();
        return { ok: true };
      }
      case 'OPEN_PDF_READER': {
        await openPdfReaderTab(msg.srcUrl);
        return { ok: true };
      }
      case 'OPEN_OPTIONS': {
        await chrome.runtime.openOptionsPage();
        return { ok: true };
      }
      case 'PREVIEW_VOICE_AUDIO': {
        await sendOffscreenCommand({ type: 'OFFSCREEN_PREVIEW_URL', url: msg.url });
        return { ok: true };
      }
      case 'STOP_PREVIEW_AUDIO': {
        await sendOffscreenCommand({ type: 'OFFSCREEN_STOP_PREVIEW' });
        return { ok: true };
      }
      default:
        return { ok: false };
    }
  })()
    .then((res) => sendResponse(res))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });

  return true;
});
