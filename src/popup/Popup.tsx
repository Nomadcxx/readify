import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  Pause,
  Play,
  Settings,
  Sliders,
  Square,
  Volume2,
} from 'lucide-react';
import type { BackgroundRequest, ContentPushMessage } from '../shared/messages';
import { DEFAULT_SETTINGS } from '../shared/storage';
import type { ExtensionSettings, PlaybackStateSnapshot } from '../shared/types';

function isPdfTabUrl(url?: string): boolean {
  if (!url) return false;
  if (url.startsWith(chrome.runtime.getURL('src/pdf-viewer/pdf-viewer.html'))) return false;
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return url.toLowerCase().endsWith('.pdf');
  }
}

export const Popup: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [state, setState] = useState<PlaybackStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<chrome.tabs.Tab | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const [tabs, s, st] = await Promise.all([
        chrome.tabs.query({ active: true, currentWindow: true }),
        chrome.runtime.sendMessage({ type: 'GET_SETTINGS' } satisfies BackgroundRequest) as Promise<ExtensionSettings>,
        chrome.runtime.sendMessage({ type: 'GET_STATE' } satisfies BackgroundRequest) as Promise<PlaybackStateSnapshot>,
      ]);
      setActiveTab(tabs[0] ?? null);
      if (s) setSettings(s);
      if (st) setState(st);
    })();

    const listener = (rawMsg: unknown) => {
      const msg = rawMsg as ContentPushMessage;
      if (msg?.type === 'STATE_UPDATE') {
        setState(msg.state);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const isPdf = isPdfTabUrl(activeTab?.url);
  const isPlayingGlobal = state?.status === 'playing' || state?.status === 'loading';
  const isPlayingThisTab = isPlayingGlobal && state?.tabId === activeTab?.id;
  const isPlayingOtherTab = isPlayingGlobal && state?.tabId !== null && state?.tabId !== activeTab?.id;

  const missingSpeechifyKey =
    settings.activeProvider === 'speechify' && !settings.providers.speechify.apiKey.trim();

  const sendToActiveTab = async (msg: ContentPushMessage) => {
    if (!activeTab?.id) return;
    try {
      await chrome.tabs.sendMessage(activeTab.id, msg);
      window.close();
    } catch {
      if (activeTab.url?.startsWith('http')) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: activeTab.id },
            files: ['content.js'],
          });
          await new Promise((r) => setTimeout(r, 150));
          await chrome.tabs.sendMessage(activeTab.id, msg);
          window.close();
          return;
        } catch {
          // Fall through
        }
      }
      setNotice('Cannot inject into this page (restricted Chrome page). Try opening a webpage or PDF.');
    }
  };

  const openPdfReader = async (srcUrl?: string) => {
    await chrome.runtime.sendMessage({
      type: 'OPEN_PDF_READER',
      srcUrl,
    } satisfies BackgroundRequest);
    window.close();
  };

  const setRate = async (rate: number) => {
    const next = (await chrome.runtime.sendMessage({
      type: 'SET_RATE',
      rate,
    } satisfies BackgroundRequest)) as PlaybackStateSnapshot;
    if (next) setState(next);
  };

  const stopPlayback = async () => {
    const next = (await chrome.runtime.sendMessage({
      type: 'STOP',
    } satisfies BackgroundRequest)) as PlaybackStateSnapshot;
    if (next) setState(next);
  };

  return (
    <div className="p-4 space-y-3 bg-zinc-950 text-zinc-100">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="min-w-0 space-y-1">
          <h1>
            <img src={chrome.runtime.getURL('readify.svg')} className="h-7 scheme-dark" alt="Readify" />
          </h1>
          <p className="text-[11px] text-zinc-400 leading-tight truncate">
            {state ? `${state.voiceName} · ${state.model}` : 'Ready'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => chrome.runtime.openOptionsPage()}
          title="Open Settings"
          className="p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 transition cursor-pointer shrink-0"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* API Key Warning */}
      {missingSpeechifyKey && (
        <button
          type="button"
          onClick={() => chrome.runtime.openOptionsPage()}
          className="w-full flex items-start gap-2.5 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-left hover:bg-amber-500/15 transition cursor-pointer"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs">
            <div className="font-semibold text-amber-300">Add your Speechify AI API key</div>
            <div className="text-[11px] text-amber-200/75 mt-0.5">
              Open Settings to enter a key or choose a browser voice.
            </div>
          </div>
        </button>
      )}

      {/* Background Tab Playback Indicator */}
      {isPlayingOtherTab && state && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-[11px]">
          <div className="min-w-0">
            <div className="font-semibold text-indigo-300 truncate">
              Playing: {state.pageTitle || 'Another tab'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void stopPlayback()}
            className="px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-200 font-medium shrink-0 cursor-pointer"
          >
            Stop
          </button>
        </div>
      )}

      {/* PDF Tab Banner */}
      {isPdf ? (
        <button
          type="button"
          onClick={() => void openPdfReader(activeTab?.url)}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/20 transition cursor-pointer"
        >
          <FileText className="w-4 h-4" />
          <span>Open this PDF in Readify</span>
        </button>
      ) : (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void sendToActiveTab({ type: 'CMD_TOGGLE_PLAY_PAUSE' })}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/20 transition cursor-pointer"
          >
            {isPlayingThisTab ? (
              <>
                <Pause className="w-4 h-4 fill-current" />
                <span>Pause Reading</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-current" />
                <span>Listen to Page</span>
              </>
            )}
          </button>

          {isPlayingThisTab && (
            <button
              type="button"
              onClick={() => void stopPlayback()}
              title="Stop"
              className="p-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 transition cursor-pointer"
            >
              <Square className="w-4 h-4 fill-current" />
            </button>
          )}
        </div>
      )}

      {/* Quick Actions */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => void sendToActiveTab({ type: 'CMD_OPEN_PLAYER' })}
          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 transition cursor-pointer"
        >
          <Sliders className="w-3.5 h-3.5 text-indigo-400" />
          <span>Floating Player</span>
        </button>

        <button
          type="button"
          onClick={() => void openPdfReader()}
          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 transition cursor-pointer"
        >
          <FileText className="w-3.5 h-3.5 text-violet-400" />
          <span>PDF Reader</span>
        </button>
      </div>

      {/* Quick Speed Strip */}
      <div className="p-2.5 rounded-xl bg-zinc-900/90 border border-zinc-800/80">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-medium text-zinc-400 flex items-center gap-1">
            <Volume2 className="w-3.5 h-3.5 text-indigo-400" />
            Speed
          </span>
          <span className="text-xs font-bold text-indigo-400 tabular-nums">
            {(state?.playbackRate ?? settings.playbackRate).toFixed(2).replace(/\.00$/, '.0')}×
          </span>
        </div>
        <div className="grid grid-cols-5 gap-1">
          {[1.0, 1.25, 1.5, 2.0, 2.5].map((r) => {
            const active = Math.abs((state?.playbackRate ?? settings.playbackRate) - r) < 0.03;
            return (
              <button
                key={r}
                type="button"
                onClick={() => void setRate(r)}
                className={`py-1 rounded-lg text-[11px] font-medium tabular-nums transition cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                }`}
              >
                {r}×
              </button>
            );
          })}
        </div>
      </div>

      {notice && (
        <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
          {notice}
        </div>
      )}

      <div className="flex items-center justify-between text-[10px] text-zinc-500">
        <span>Shortcut: Alt+Shift+P</span>
        <span>Session: {(state?.stats.billedChars ?? 0).toLocaleString()} chars</span>
      </div>
    </div>
  );
};
