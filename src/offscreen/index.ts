import { base64ToArrayBuffer } from '../shared/hash';
import type { OffscreenCommand, OffscreenEvent } from '../shared/messages';
import type { VoiceInfo, WordMark } from '../shared/types';
import { findActiveWordMark } from './sync';

let activeAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
let previewAudio: HTMLAudioElement | null = null;
let syncTimer: number | null = null;
let playbackNonce = 0;

interface ActivePlaybackContext {
  sessionId: string;
  chunkIndex: number;
  blockId: string;
  blockCharOffset: number;
  chunkEndInBlock: number;
  sentenceStartIndex: number;
  sentenceEndIndex: number;
  pageNumber?: number;
  speechMarks: WordMark[];
  lastEmittedKey: string;
  lastTickWallMs: number;
}

let ctx: ActivePlaybackContext | null = null;
let activeWebSpeechSessionId = '';

function emit(evt: OffscreenEvent): void {
  chrome.runtime.sendMessage(evt).catch(() => {});
}

function clearSyncTimer(): void {
  if (syncTimer !== null) {
    window.clearInterval(syncTimer);
    syncTimer = null;
  }
}

function cleanupAudio(): void {
  playbackNonce++;
  clearSyncTimer();
  if (activeAudio) {
    activeAudio.onended = null;
    activeAudio.onerror = null;
    activeAudio.pause();
    activeAudio.src = '';
    activeAudio = null;
  }
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
  if (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) {
    activeWebSpeechSessionId = '';
    speechSynthesis.cancel();
  }
  ctx = null;
}

function setupMediaSession(metadata: {
  title: string;
  artist: string;
  artworkUrl?: string;
}): void {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: metadata.title,
      artist: metadata.artist,
      album: 'Readify',
      artwork: metadata.artworkUrl ? [{ src: metadata.artworkUrl }] : [],
    });
    navigator.mediaSession.playbackState = 'playing';

    const bind = (
      action: MediaSessionAction,
      mapped: Extract<OffscreenEvent, { type: 'OFFSCREEN_MEDIA_ACTION' }>['action']
    ) => {
      try {
        navigator.mediaSession.setActionHandler(action, () => {
          emit({ type: 'OFFSCREEN_MEDIA_ACTION', action: mapped });
        });
      } catch {
        // Unsupported action on some platforms
      }
    };

    bind('play', 'play');
    bind('pause', 'pause');
    bind('nexttrack', 'nexttrack');
    bind('previoustrack', 'previoustrack');
    bind('seekforward', 'seekforward');
    bind('seekbackward', 'seekbackward');
  } catch {
    // Ignore mediaSession setup errors in headless environments
  }
}

function emitSyncNow(force = false): void {
  if (!ctx || !activeAudio) return;
  const currentTimeMs = Math.round((activeAudio.currentTime || 0) * 1000);
  const durationMs = Number.isFinite(activeAudio.duration)
    ? Math.round(activeAudio.duration * 1000)
    : 0;

  const mark = findActiveWordMark(ctx.speechMarks, currentTimeMs);
  const wordStartInBlock = mark ? ctx.blockCharOffset + mark.start : ctx.blockCharOffset;
  const wordEndInBlock = mark ? ctx.blockCharOffset + mark.end : ctx.blockCharOffset;
  const wordValue = mark?.value ?? '';

  const key = `${ctx.chunkIndex}:${wordStartInBlock}:${wordEndInBlock}`;
  const now = performance.now();
  if (!force && key === ctx.lastEmittedKey && now - ctx.lastTickWallMs < 250) {
    return;
  }

  ctx.lastEmittedKey = key;
  ctx.lastTickWallMs = now;

  emit({
    type: 'OFFSCREEN_SYNC_TICK',
    sessionId: ctx.sessionId,
    sync: {
      chunkIndex: ctx.chunkIndex,
      blockId: ctx.blockId,
      sentenceIndex: ctx.sentenceStartIndex,
      sentenceEndIndex: ctx.sentenceEndIndex,
      wordStartInBlock,
      wordEndInBlock,
      chunkEndInBlock: ctx.chunkEndInBlock,
      wordValue,
      currentTimeMs,
      durationMs,
      pageNumber: ctx.pageNumber,
    },
  });
}

async function handlePlayChunk(
  cmd: Extract<OffscreenCommand, { type: 'OFFSCREEN_PLAY_CHUNK' }>
): Promise<void> {
  cleanupAudio();
  const myNonce = playbackNonce;

  const bytes = base64ToArrayBuffer(cmd.audioBase64);
  const blob = new Blob([bytes], { type: cmd.mimeType || 'audio/mpeg' });
  const objectUrl = URL.createObjectURL(blob);
  activeObjectUrl = objectUrl;

  const audio = new Audio(objectUrl);
  audio.preload = 'auto';
  audio.playbackRate = cmd.rate;
  audio.preservesPitch = true;
  audio.volume = cmd.volume;
  activeAudio = audio;

  ctx = {
    sessionId: cmd.sessionId,
    chunkIndex: cmd.chunkIndex,
    blockId: cmd.blockId,
    blockCharOffset: cmd.blockCharOffset,
    chunkEndInBlock: cmd.chunkEndInBlock,
    sentenceStartIndex: cmd.sentenceStartIndex,
    sentenceEndIndex: cmd.sentenceEndIndex,
    pageNumber: cmd.pageNumber,
    speechMarks: cmd.speechMarks,
    lastEmittedKey: '',
    lastTickWallMs: 0,
  };

  audio.onended = () => {
    if (myNonce !== playbackNonce) return;
    const endedSession = ctx?.sessionId;
    const endedIdx = ctx?.chunkIndex;
    clearSyncTimer();
    if (endedSession && endedIdx !== undefined) {
      emit({
        type: 'OFFSCREEN_CHUNK_ENDED',
        sessionId: endedSession,
        chunkIndex: endedIdx,
      });
    }
  };

  audio.onerror = () => {
    if (myNonce !== playbackNonce) return;
    const errSession = ctx?.sessionId;
    const errIdx = ctx?.chunkIndex ?? 0;
    clearSyncTimer();
    if (errSession) {
      emit({
        type: 'OFFSCREEN_PLAYBACK_ERROR',
        sessionId: errSession,
        chunkIndex: errIdx,
        message: 'Audio decoding or playback failed in offscreen player.',
      });
    }
  };

  setupMediaSession(cmd.metadata);

  try {
    await audio.play();
    // Guard against OFFSCREEN_STOP or a newer OFFSCREEN_PLAY_CHUNK arriving while play() was pending
    if (myNonce !== playbackNonce || activeAudio !== audio) {
      audio.pause();
      audio.src = '';
      URL.revokeObjectURL(objectUrl);
      return;
    }
    emitSyncNow(true);
    syncTimer = window.setInterval(() => emitSyncNow(false), 30);
  } catch (err) {
    if (myNonce !== playbackNonce) return;
    emit({
      type: 'OFFSCREEN_PLAYBACK_ERROR',
      sessionId: cmd.sessionId,
      chunkIndex: cmd.chunkIndex,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function handleSpeakWebSpeech(
  cmd: Extract<OffscreenCommand, { type: 'OFFSCREEN_SPEAK_WEBSPEECH' }>
): void {
  cleanupAudio();
  if (typeof speechSynthesis === 'undefined') {
    emit({
      type: 'OFFSCREEN_PLAYBACK_ERROR',
      sessionId: cmd.sessionId,
      chunkIndex: cmd.chunkIndex,
      message: 'Browser Web Speech API is unavailable.',
    });
    return;
  }

  activeWebSpeechSessionId = cmd.sessionId;
  const utter = new SpeechSynthesisUtterance(cmd.text);
  utter.rate = Math.max(0.5, Math.min(3.5, cmd.rate));
  utter.volume = cmd.volume;

  if (cmd.voiceId) {
    const v = speechSynthesis
      .getVoices()
      .find((voice) => voice.voiceURI === cmd.voiceId || voice.name === cmd.voiceId);
    if (v) utter.voice = v;
  }

  utter.onboundary = (ev) => {
    if (activeWebSpeechSessionId !== cmd.sessionId) return;
    if (ev.name !== 'word' && ev.charLength === 0) return;
    const start = ev.charIndex;
    let end = ev.charLength > 0 ? start + ev.charLength : start;
    if (end <= start) {
      const rest = cmd.text.slice(start);
      const m = rest.match(/^\S+/);
      end = start + (m ? m[0].length : 1);
    }
    emit({
      type: 'OFFSCREEN_SYNC_TICK',
      sessionId: cmd.sessionId,
      sync: {
        chunkIndex: cmd.chunkIndex,
        blockId: cmd.blockId,
        sentenceIndex: cmd.sentenceStartIndex,
        sentenceEndIndex: cmd.sentenceEndIndex,
        wordStartInBlock: cmd.blockCharOffset + start,
        wordEndInBlock: cmd.blockCharOffset + end,
        chunkEndInBlock: cmd.chunkEndInBlock,
        wordValue: cmd.text.slice(start, end),
        currentTimeMs: Math.round(ev.elapsedTime * 1000),
        durationMs: 0,
        pageNumber: cmd.pageNumber,
      },
    });
  };

  utter.onend = () => {
    if (activeWebSpeechSessionId !== cmd.sessionId) return;
    emit({
      type: 'OFFSCREEN_CHUNK_ENDED',
      sessionId: cmd.sessionId,
      chunkIndex: cmd.chunkIndex,
    });
  };

  utter.onerror = (ev) => {
    if (activeWebSpeechSessionId !== cmd.sessionId || ev.error === 'canceled') return;
    emit({
      type: 'OFFSCREEN_PLAYBACK_ERROR',
      sessionId: cmd.sessionId,
      chunkIndex: cmd.chunkIndex,
      message: `Web Speech error: ${ev.error}`,
    });
  };

  emit({
    type: 'OFFSCREEN_SYNC_TICK',
    sessionId: cmd.sessionId,
    sync: {
      chunkIndex: cmd.chunkIndex,
      blockId: cmd.blockId,
      sentenceIndex: cmd.sentenceStartIndex,
      sentenceEndIndex: cmd.sentenceEndIndex,
      wordStartInBlock: cmd.blockCharOffset,
      wordEndInBlock: cmd.blockCharOffset,
      chunkEndInBlock: cmd.chunkEndInBlock,
      wordValue: '',
      currentTimeMs: 0,
      durationMs: 0,
      pageNumber: cmd.pageNumber,
    },
  });

  speechSynthesis.speak(utter);
}

function stopPreview(): void {
  if (previewAudio) {
    previewAudio.onended = null;
    previewAudio.onerror = null;
    previewAudio.pause();
    previewAudio.src = '';
    previewAudio = null;
  }
}

async function getBrowserSpeechVoices(): Promise<VoiceInfo[]> {
  if (typeof speechSynthesis === 'undefined') return [];
  let raw = speechSynthesis.getVoices();
  if (raw.length === 0) {
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      speechSynthesis.addEventListener('voiceschanged', done, { once: true });
      window.setTimeout(done, 400);
    });
    raw = speechSynthesis.getVoices();
  }
  return raw.map((v) => ({
    id: v.voiceURI || v.name,
    provider: 'web-speech' as const,
    name: v.name,
    locale: v.lang || 'en-US',
    models: [{ id: 'browser', label: v.localService ? 'Local Browser' : 'Cloud Browser' }],
  }));
}

chrome.runtime.onMessage.addListener((rawMsg: unknown, _sender, sendResponse) => {
  const cmd = rawMsg as OffscreenCommand;
  if (!cmd || typeof cmd.type !== 'string' || !cmd.type.startsWith('OFFSCREEN_')) {
    return false;
  }

  if (cmd.type === 'OFFSCREEN_LIST_WEBSPEECH_VOICES') {
    void getBrowserSpeechVoices().then((voices) => sendResponse({ voices }));
    return true;
  }

  switch (cmd.type) {
    case 'OFFSCREEN_PLAY_CHUNK':
      void handlePlayChunk(cmd);
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_SPEAK_WEBSPEECH':
      handleSpeakWebSpeech(cmd);
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_PAUSE':
      clearSyncTimer();
      activeAudio?.pause();
      if (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) {
        speechSynthesis.pause();
      }
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
      }
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_RESUME':
      if (activeAudio) {
        void activeAudio.play();
        clearSyncTimer();
        syncTimer = window.setInterval(() => emitSyncNow(false), 30);
      } else if (typeof speechSynthesis !== 'undefined' && speechSynthesis.paused) {
        speechSynthesis.resume();
      }
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_STOP':
      cleanupAudio();
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'none';
      }
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_SET_RATE':
      if (activeAudio) {
        activeAudio.playbackRate = cmd.rate;
        activeAudio.preservesPitch = true;
      }
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_SET_VOLUME':
      if (activeAudio) {
        activeAudio.volume = cmd.volume;
      }
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_SEEK_DELTA_MS':
      if (activeAudio && Number.isFinite(activeAudio.duration)) {
        const nextSec = Math.max(
          0,
          Math.min(activeAudio.duration, activeAudio.currentTime + cmd.deltaMs / 1000)
        );
        activeAudio.currentTime = nextSec;
        emitSyncNow(true);
      }
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_PREVIEW_URL':
      stopPreview();
      previewAudio = new Audio(cmd.url);
      previewAudio.volume = 0.9;
      previewAudio.onended = () => {
        stopPreview();
        emit({ type: 'OFFSCREEN_PREVIEW_ENDED' });
      };
      previewAudio.onerror = () => {
        stopPreview();
        emit({ type: 'OFFSCREEN_PREVIEW_ENDED' });
      };
      void previewAudio.play().catch(() => {
        stopPreview();
        emit({ type: 'OFFSCREEN_PREVIEW_ENDED' });
      });
      sendResponse({ ok: true });
      break;
    case 'OFFSCREEN_STOP_PREVIEW':
      stopPreview();
      sendResponse({ ok: true });
      break;
  }

  return false;
});
