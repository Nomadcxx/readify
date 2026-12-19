import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  GripVertical,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Settings,
  SkipBack,
  SkipForward,
  Square,
  X,
} from 'lucide-react';
import type {
  ExtensionSettings,
  PlaybackStateSnapshot,
  ProviderId,
} from '../../shared/types';
import { QuickSettings } from './QuickSettings';
import { SpeedPopover } from './SpeedPopover';
import { VoiceDrawer } from './VoiceDrawer';

export interface FloatingPlayerProps {
  visible: boolean;
  forceTheme?: 'dark' | 'light';
  state: PlaybackStateSnapshot;
  settings: ExtensionSettings;
  isFollowingScroll: boolean;
  pendingConfirmChars: number | null;
  onConfirmLargePage: () => void;
  onCancelLargePage: () => void;
  onPlayPage: () => void;
  onTogglePlayPause: () => void;
  onStop: () => void;
  onPrevChunk: () => void;
  onNextChunk: () => void;
  onSeekDelta: (deltaMs: number) => void;
  onChangeRate: (rate: number) => void;
  onSelectVoice: (
    provider: ProviderId,
    voiceId: string,
    model: string,
    voiceName: string,
    avatarUrl?: string
  ) => void;
  onToggleFavorite: (key: string) => void;
  onUpdateSettings: (patch: Partial<ExtensionSettings>) => void;
  onResumeFollow: () => void;
  onRescan: () => void;
  onOpenOptions: () => void;
  onDismiss: () => void;
}

type ActivePopover = 'none' | 'voices' | 'speed' | 'settings';

export const FloatingPlayer: React.FC<FloatingPlayerProps> = ({
  visible,
  forceTheme,
  state,
  settings,
  isFollowingScroll,
  pendingConfirmChars,
  onConfirmLargePage,
  onCancelLargePage,
  onPlayPage,
  onTogglePlayPause,
  onStop,
  onPrevChunk,
  onNextChunk,
  onSeekDelta,
  onChangeRate,
  onSelectVoice,
  onToggleFavorite,
  onUpdateSettings,
  onResumeFollow,
  onRescan,
  onOpenOptions,
  onDismiss,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [popover, setPopover] = useState<ActivePopover>('none');
  const [pos, setPos] = useState<{ right: number; bottom: number }>({
    right: 20,
    bottom: 24,
  });

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origRight: number;
    origBottom: number;
  } | null>(null);

  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    if (state.status === 'playing' || state.status === 'loading' || state.status === 'error') {
      setExpanded(true);
    }
  }, [state.status]);

  if (!visible) return null;

  const dark =
    forceTheme !== undefined
      ? forceTheme === 'dark'
      : settings.theme === 'dark' || (settings.theme === 'auto' && systemDark);

  const isPlaying = state.status === 'playing';
  const isLoading = state.status === 'loading';
  const isPaused = state.status === 'paused';
  const hasSession = state.totalChunks > 0 && state.status !== 'idle';

  const progressPct =
    state.totalChunks > 0
      ? Math.min(
          100,
          Math.round(((state.currentChunkIndex + (isPlaying ? 0.5 : 0)) / state.totalChunks) * 100)
        )
      : 0;

  const remainingChars = Math.max(0, state.stats.totalCharsInDoc - state.stats.completedChars);
  const estRemainingMin = Math.max(
    1,
    Math.ceil(remainingChars / (900 * Math.max(0.5, state.playbackRate)))
  );

  const startDrag = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origRight: pos.right,
      origBottom: pos.bottom,
    };

    const onMove = (me: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = me.clientX - dragRef.current.startX;
      const dy = me.clientY - dragRef.current.startY;
      setPos({
        right: Math.max(8, Math.min(window.innerWidth - 90, dragRef.current.origRight - dx)),
        bottom: Math.max(8, Math.min(window.innerHeight - 70, dragRef.current.origBottom - dy)),
      });
    };

    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const togglePopover = (target: ActivePopover) => {
    setPopover((prev) => (prev === target ? 'none' : target));
  };

  const surface = dark
    ? 'bg-zinc-900/95 border-zinc-700/80 text-zinc-100'
    : 'bg-white/95 border-zinc-300/90 text-zinc-900';
  const subtle = dark ? 'text-zinc-400' : 'text-zinc-500';
  const iconBtn = dark
    ? 'hover:bg-zinc-800 text-zinc-300 hover:text-white'
    : 'hover:bg-zinc-100 text-zinc-600 hover:text-zinc-900';

  return (
    <div
      style={{
        position: 'fixed',
        right: `${pos.right}px`,
        bottom: `${pos.bottom}px`,
        zIndex: 2147483646,
        pointerEvents: 'auto',
      }}
      className="sai-root flex flex-col items-end gap-2 select-none"
    >
      {/* Large Page Guardrail Banner */}
      {pendingConfirmChars !== null && (
        <div
          className={`w-80 p-3.5 rounded-2xl border sai-panel-shadow backdrop-blur-xl ${surface}`}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <p className="text-xs font-semibold mb-1">Large document detected</p>
          <p className={`text-[11px] mb-3 ${subtle}`}>
            This page has ~{pendingConfirmChars.toLocaleString()} readable characters.
            Audio is synthesized chunk-by-chunk as you listen and cached locally.
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancelLargePage}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer ${iconBtn}`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirmLargePage}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
            >
              Start Reading
            </button>
          </div>
        </div>
      )}

      {/* Active Popover */}
      {expanded && popover === 'voices' && (
        <VoiceDrawer
          dark={dark}
          settings={settings}
          activeProvider={state.provider}
          activeModel={state.model}
          activeVoiceId={state.voiceId}
          onSelectVoice={(prov, voiceId, model, name, avatar) => {
            onSelectVoice(prov, voiceId, model, name, avatar);
          }}
          onToggleFavorite={onToggleFavorite}
          onClose={() => setPopover('none')}
        />
      )}

      {expanded && popover === 'speed' && (
        <SpeedPopover
          dark={dark}
          rate={state.playbackRate}
          onChangeRate={onChangeRate}
        />
      )}

      {expanded && popover === 'settings' && (
        <QuickSettings
          dark={dark}
          settings={settings}
          stats={state.stats}
          onUpdateSettings={onUpdateSettings}
          onRescan={onRescan}
          onOpenOptions={onOpenOptions}
        />
      )}

      {/* Resume Follow Pill */}
      {isPlaying && settings.highlight.autoScroll && !isFollowingScroll && (
        <button
          type="button"
          onClick={onResumeFollow}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold sai-play-shadow transition cursor-pointer"
        >
          <Compass className="w-3.5 h-3.5" />
          <span>Follow Reading</span>
        </button>
      )}

      {/* Collapsed Dock Pill (with crisp Shadow-DOM-safe sai-panel-shadow) */}
      {!expanded ? (
        <div
          data-testid="sai-collapsed-pill"
          className={`flex items-center gap-1.5 pl-1.5 pr-2 py-1.5 rounded-full border sai-panel-shadow backdrop-blur-xl ${surface}`}
        >
          <div
            onMouseDown={startDrag}
            title="Drag player"
            className={`p-1 cursor-grab active:cursor-grabbing ${subtle}`}
          >
            <GripVertical className="w-3.5 h-3.5" />
          </div>

          <button
            type="button"
            onClick={hasSession ? onTogglePlayPause : onPlayPage}
            title={isPlaying ? 'Pause' : 'Play page'}
            className="w-8 h-8 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center sai-play-shadow transition cursor-pointer"
          >
            {isLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          {isPlaying && (
            <div className="flex items-end gap-0.5 h-3.5 px-1">
              <span className="w-0.5 h-full bg-indigo-500 rounded-full sai-eq-1 origin-bottom" />
              <span className="w-0.5 h-full bg-indigo-500 rounded-full sai-eq-2 origin-bottom" />
              <span className="w-0.5 h-full bg-indigo-500 rounded-full sai-eq-3 origin-bottom" />
            </div>
          )}

          <button
            type="button"
            onClick={() => setExpanded(true)}
            title="Expand player"
            className={`p-1.5 rounded-full transition cursor-pointer ${iconBtn}`}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      ) : (
        /* Expanded Floating Dock */
        <div
          data-testid="sai-floating-player"
          className={`w-[368px] rounded-2xl border sai-panel-shadow backdrop-blur-xl overflow-hidden ${surface}`}
        >
          {state.status === 'error' && state.errorMessage && (
            <div className="px-3.5 py-2 bg-rose-500/15 border-b border-rose-500/30 text-[11px] text-rose-400 flex items-center justify-between gap-2">
              <span className="truncate" title={state.errorMessage}>
                {state.errorMessage}
              </span>
              <button
                type="button"
                onClick={onOpenOptions}
                className="shrink-0 underline font-semibold hover:text-rose-300 cursor-pointer"
              >
                Fix
              </button>
            </div>
          )}

          {/* Top Bar */}
          <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5 gap-1.5">
            <div
              onMouseDown={startDrag}
              title="Drag floating player"
              className={`p-1 rounded-lg cursor-grab active:cursor-grabbing ${subtle}`}
            >
              <GripVertical className="w-3.5 h-3.5" />
            </div>

            <button
              type="button"
              data-testid="sai-voice-btn"
              onClick={() => togglePopover('voices')}
              className={`flex-1 min-w-0 flex items-center gap-2 px-2 py-1 rounded-xl border transition cursor-pointer ${
                popover === 'voices'
                  ? 'border-indigo-500 bg-indigo-600/15'
                  : dark
                    ? 'border-zinc-800 bg-zinc-800/60 hover:border-zinc-700'
                    : 'border-zinc-200 bg-zinc-50 hover:border-zinc-300'
              }`}
            >
              {state.voiceAvatarUrl ? (
                <img
                  src={state.voiceAvatarUrl}
                  alt={state.voiceName}
                  className="w-6 h-6 rounded-full object-cover shrink-0"
                />
              ) : (
                <div className="w-6 h-6 rounded-full shrink-0 sai-avatar-bg text-white text-[10px] font-bold flex items-center justify-center">
                  {(state.voiceName || 'AI').slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1 text-left">
                <div className="text-xs font-semibold leading-tight truncate">
                  {state.voiceName || state.voiceId}
                </div>
                <div className={`text-[10px] leading-tight truncate ${subtle}`}>
                  {state.model} · {state.provider}
                </div>
              </div>
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                  popover === 'voices' ? 'rotate-180 text-indigo-500' : subtle
                }`}
              />
            </button>

            <button
              type="button"
              title="Collapse player"
              onClick={() => {
                setPopover('none');
                setExpanded(false);
              }}
              className={`p-1.5 rounded-lg transition cursor-pointer ${iconBtn}`}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              title="Stop & hide player"
              onClick={() => {
                setPopover('none');
                onDismiss();
              }}
              className={`p-1.5 rounded-lg transition cursor-pointer ${iconBtn}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Main Transport Controls */}
          <div className="flex items-center justify-between px-3 py-1.5">
            <button
              type="button"
              data-testid="sai-speed-btn"
              onClick={() => togglePopover('speed')}
              className={`px-2 py-1 rounded-xl text-xs font-bold tabular-nums transition cursor-pointer ${
                popover === 'speed'
                  ? 'bg-indigo-600 text-white'
                  : dark
                    ? 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                    : 'bg-zinc-100 text-zinc-800 hover:bg-zinc-200'
              }`}
              title="Playback speed"
            >
              {state.playbackRate.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}×
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Previous block (Alt+Shift+Left)"
                onClick={onPrevChunk}
                disabled={!hasSession}
                className={`p-1.5 rounded-xl transition disabled:opacity-35 cursor-pointer ${iconBtn}`}
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                title="Back 10s"
                onClick={() => onSeekDelta(-10_000)}
                disabled={!hasSession}
                className={`p-1.5 rounded-xl transition disabled:opacity-35 cursor-pointer ${iconBtn}`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="sai-play-btn"
                title={isPlaying ? 'Pause (Alt+Shift+P)' : 'Listen'}
                onClick={hasSession ? onTogglePlayPause : onPlayPage}
                className="w-10 h-10 mx-0.5 rounded-full bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white flex items-center justify-center sai-play-shadow transition cursor-pointer"
              >
                {isLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isPlaying ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                title="Forward 10s"
                onClick={() => onSeekDelta(10_000)}
                disabled={!hasSession}
                className={`p-1.5 rounded-xl transition disabled:opacity-35 cursor-pointer ${iconBtn}`}
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                title="Next block (Alt+Shift+Right)"
                onClick={onNextChunk}
                disabled={!hasSession}
                className={`p-1.5 rounded-xl transition disabled:opacity-35 cursor-pointer ${iconBtn}`}
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-0.5">
              {hasSession && (
                <button
                  type="button"
                  title="Stop playback"
                  onClick={onStop}
                  className={`p-1.5 rounded-xl transition cursor-pointer ${iconBtn}`}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                </button>
              )}
              <button
                type="button"
                title="Quick reading settings"
                onClick={() => togglePopover('settings')}
                className={`p-1.5 rounded-xl transition cursor-pointer ${
                  popover === 'settings' ? 'bg-indigo-600 text-white' : iconBtn
                }`}
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Progress Footer */}
          <div className="px-3 pb-2.5 pt-0.5">
            <div className={`w-full h-1 rounded-full overflow-hidden mb-1.5 ${dark ? 'bg-zinc-800' : 'bg-zinc-200'}`}>
              <div
                className="h-full sai-progress-fill transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className={`flex items-center justify-between text-[10px] ${subtle}`}>
              <span>
                {isLoading
                  ? 'Synthesizing...'
                  : isPlaying
                    ? `Block ${state.currentChunkIndex + 1} of ${state.totalChunks}`
                    : isPaused
                      ? `Paused · Block ${state.currentChunkIndex + 1}/${state.totalChunks}`
                      : 'Ready to read this page'}
              </span>
              <span>
                {hasSession
                  ? `~${estRemainingMin}m left`
                  : state.stats.billedChars > 0
                    ? `${state.stats.billedChars.toLocaleString()} chars`
                    : 'Alt+Shift+P'}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
