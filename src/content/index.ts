import type { BackgroundRequest, ContentPushMessage } from '../shared/messages';
import { DEFAULT_SETTINGS } from '../shared/storage';
import type {
  ExtensionSettings,
  PlaybackStateSnapshot,
  ProviderId,
} from '../shared/types';
import {
  extractPageDocument,
  extractPageDocumentFromRoot,
  extractSelectionDocument,
  findChunkIndexForElement,
  type ExtractedDocument,
} from './extractor';
import { DualLayerHighlighter } from './highlighter';
import { HoverAndSelectionTriggers } from './hover-play';
import { ShadowPlayerHost } from './player/mount';

if (!(globalThis as { __saiReaderLoaded?: boolean }).__saiReaderLoaded) {
  (globalThis as { __saiReaderLoaded?: boolean }).__saiReaderLoaded = true;
  void bootstrapContentScript();
}

async function bootstrapContentScript(): Promise<void> {
  if (document.contentType === 'application/pdf') return;

  let settings: ExtensionSettings = structuredClone(DEFAULT_SETTINGS);
  let state: PlaybackStateSnapshot = {
    tabId: null,
    status: 'idle',
    provider: 'speechify',
    model: 'simba-3.5',
    voiceId: 'harper_32',
    voiceName: 'Harper',
    playbackRate: 1.0,
    volume: 1.0,
    totalChunks: 0,
    currentChunkIndex: 0,
    sync: null,
    pageTitle: document.title,
    pageUrl: location.href,
    stats: {
      billedChars: 0,
      cacheHits: 0,
      totalCharsInDoc: 0,
      completedChars: 0,
    },
  };

  try {
    const [loadedSettings, loadedState] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'GET_SETTINGS' } satisfies BackgroundRequest) as Promise<ExtensionSettings>,
      chrome.runtime.sendMessage({ type: 'GET_STATE' } satisfies BackgroundRequest) as Promise<PlaybackStateSnapshot>,
    ]);
    if (loadedSettings) settings = loadedSettings;
    if (loadedState) state = loadedState;
  } catch {
    // Background may still be waking
  }

  const isHostDisabled = () =>
    settings.disabledHosts.some(
      (h) => h.trim().toLowerCase() === location.hostname.toLowerCase()
    );

  let playerVisible = settings.floatingPlayerDefaultOpen && !isHostDisabled();
  let extracted: ExtractedDocument | null = null;
  let isFollowingScroll = true;
  let pendingConfirmDoc: { doc: ExtractedDocument; startChunkIndex: number } | null = null;

  const playerHost = new ShadowPlayerHost();
  const highlighter = new DualLayerHighlighter(document, settings.highlight, (following) => {
    isFollowingScroll = following;
    renderPlayer();
  });

  const getFavicon = (): string | undefined => {
    const link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    return link?.href || undefined;
  };

  const dispatchStartReading = async (doc: ExtractedDocument, startChunkIndex: number) => {
    extracted = doc;
    playerVisible = true;
    isFollowingScroll = true;
    highlighter.resumeFollow();
    renderPlayer();

    const nextState = (await chrome.runtime.sendMessage({
      type: 'START_READING',
      chunks: doc.chunks,
      startChunkIndex,
      pageTitle: document.title || location.hostname,
      pageUrl: location.href,
      pageFavicon: getFavicon(),
      totalChars: doc.totalChars,
    } satisfies BackgroundRequest)) as PlaybackStateSnapshot;

    if (nextState) {
      state = nextState;
      renderPlayer();
    }
  };

  const startFromDocument = async (
    doc: ExtractedDocument,
    startChunkIndex = 0,
    skipConfirm = false
  ) => {
    if (doc.chunks.length === 0) {
      playerVisible = true;
      state = {
        ...state,
        status: 'error',
        errorMessage: 'No readable text could be extracted on this page.',
      };
      renderPlayer();
      return;
    }

    const remainingChars = doc.chunks
      .slice(startChunkIndex)
      .reduce((acc, c) => acc + c.text.length, 0);

    if (
      !skipConfirm &&
      settings.largePageWarnThreshold > 0 &&
      remainingChars > settings.largePageWarnThreshold
    ) {
      playerVisible = true;
      pendingConfirmDoc = { doc, startChunkIndex };
      renderPlayer();
      return;
    }

    pendingConfirmDoc = null;
    await dispatchStartReading(doc, startChunkIndex);
  };

  const startFullPage = async () => {
    const doc = extractPageDocument(document, settings.skipRules);
    await startFromDocument(doc, 0);
  };

  const startFromElement = async (el: Element) => {
    let doc = extractPageDocument(document, settings.skipRules);
    let idx = findChunkIndexForElement(doc, el);
    // If clicked paragraph sits outside main <article> container, re-extract from document.body
    if (idx < 0 && document.body && doc.rootElement !== document.body) {
      doc = extractPageDocumentFromRoot(document, document.body, settings.skipRules);
      idx = findChunkIndexForElement(doc, el);
    }
    await startFromDocument(doc, idx >= 0 ? idx : 0);
  };

  const startSelection = async () => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      const doc = extractSelectionDocument(sel, settings.skipRules);
      if (doc) {
        await startFromDocument(doc, 0, true);
        return;
      }
    }
    await startFullPage();
  };

  const sendBg = async (req: BackgroundRequest) => {
    const res = (await chrome.runtime.sendMessage(req)) as PlaybackStateSnapshot | undefined;
    if (res && typeof res === 'object' && 'status' in res) {
      state = res;
      if (state.status === 'idle') {
        highlighter.clear();
      }
      renderPlayer();
    }
  };

  const renderPlayer = () => {
    playerHost.mount({
      visible: playerVisible,
      state,
      settings,
      isFollowingScroll,
      pendingConfirmChars: pendingConfirmDoc
        ? pendingConfirmDoc.doc.chunks
            .slice(pendingConfirmDoc.startChunkIndex)
            .reduce((s, c) => s + c.text.length, 0)
        : null,
      onConfirmLargePage: () => {
        if (pendingConfirmDoc) {
          const { doc, startChunkIndex } = pendingConfirmDoc;
          pendingConfirmDoc = null;
          void dispatchStartReading(doc, startChunkIndex);
        }
      },
      onCancelLargePage: () => {
        pendingConfirmDoc = null;
        renderPlayer();
      },
      onPlayPage: () => void startFullPage(),
      onTogglePlayPause: () => {
        if (state.status === 'playing' || state.status === 'loading') {
          void sendBg({ type: 'PAUSE' });
        } else if (state.status === 'paused' && extracted) {
          void sendBg({ type: 'RESUME' });
        } else {
          void startFullPage();
        }
      },
      onStop: () => {
        highlighter.clear();
        void sendBg({ type: 'STOP' });
      },
      onPrevChunk: () => void sendBg({ type: 'PREV_CHUNK' }),
      onNextChunk: () => void sendBg({ type: 'NEXT_CHUNK' }),
      onSeekDelta: (deltaMs) => void sendBg({ type: 'SEEK_DELTA_MS', deltaMs }),
      onChangeRate: (rate) => void sendBg({ type: 'SET_RATE', rate }),
      onSelectVoice: (
        provider: ProviderId,
        voiceId: string,
        model: string,
        voiceName: string,
        voiceAvatarUrl?: string
      ) => {
        void sendBg({
          type: 'SET_VOICE_OR_MODEL',
          provider,
          voiceId,
          model,
          voiceName,
          voiceAvatarUrl,
        });
      },
      onToggleFavorite: (key: string) => {
        const exists = settings.favoriteVoices.includes(key);
        const favoriteVoices = exists
          ? settings.favoriteVoices.filter((v) => v !== key)
          : [key, ...settings.favoriteVoices];
        void updateSettings({ favoriteVoices });
      },
      onUpdateSettings: (patch) => void updateSettings(patch),
      onResumeFollow: () => {
        highlighter.resumeFollow();
        isFollowingScroll = true;
        renderPlayer();
      },
      onRescan: () => {
        extracted = extractPageDocument(document, settings.skipRules);
        if (state.status === 'playing' || state.status === 'paused') {
          void startFromDocument(extracted, 0, true);
        }
      },
      onOpenOptions: () => {
        void chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' } satisfies BackgroundRequest);
      },
      onDismiss: () => {
        highlighter.clear();
        playerVisible = false;
        pendingConfirmDoc = null;
        if (state.status !== 'idle') {
          void sendBg({ type: 'STOP' });
        }
        renderPlayer();
      },
    });
  };

  const updateSettings = async (patch: Partial<ExtensionSettings>) => {
    const next = (await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      patch,
    } satisfies BackgroundRequest)) as ExtensionSettings | undefined;
    if (next) {
      settings = next;
      highlighter.updateSettings(settings.highlight);
      triggers.setEnabled(
        settings.hoverPlayEnabled && !isHostDisabled(),
        settings.selectionPillEnabled && !isHostDisabled()
      );
      renderPlayer();
    }
  };

  const triggers = new HoverAndSelectionTriggers({
    hoverEnabled: settings.hoverPlayEnabled && !isHostDisabled(),
    selectionEnabled: settings.selectionPillEnabled && !isHostDisabled(),
    onPlayFromElement: (el) => void startFromElement(el),
    onPlaySelection: () => void startSelection(),
  });

  chrome.runtime.onMessage.addListener((rawMsg: unknown) => {
    const msg = rawMsg as ContentPushMessage;
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'STATE_UPDATE':
        state = msg.state;
        if (state.status === 'idle') {
          highlighter.clear();
        }
        renderPlayer();
        break;
      case 'SYNC_TICK':
        state = { ...state, sync: msg.sync };
        highlighter.highlightSync(extracted, msg.sync);
        break;
      case 'SETTINGS_UPDATED':
        settings = msg.settings;
        highlighter.updateSettings(settings.highlight);
        triggers.setEnabled(
          settings.hoverPlayEnabled && !isHostDisabled(),
          settings.selectionPillEnabled && !isHostDisabled()
        );
        renderPlayer();
        break;
      case 'CMD_TOGGLE_PLAY_PAUSE':
        playerVisible = true;
        if (state.status === 'playing' || state.status === 'loading') {
          void sendBg({ type: 'PAUSE' });
        } else if (state.status === 'paused' && extracted) {
          void sendBg({ type: 'RESUME' });
        } else {
          void startFullPage();
        }
        break;
      case 'CMD_READ_SELECTION':
        playerVisible = true;
        void startSelection();
        break;
      case 'CMD_OPEN_PLAYER':
        playerVisible = true;
        renderPlayer();
        break;
      case 'CMD_STOP':
        extracted = null;
        highlighter.clear();
        break;
    }
  });

  let lastHref = location.href;
  const navCheck = window.setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      extracted = null;
      highlighter.clear();
    }
  }, 1000);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(navCheck);
    triggers.destroy();
    highlighter.destroy();
    playerHost.destroy();
  });

  if (playerVisible) {
    renderPlayer();
  }
}
