import { createProvider } from '../providers/registry';
import { arrayBufferToBase64 } from '../shared/hash';
import type { ContentPushMessage, OffscreenEvent } from '../shared/messages';
import {
  getActiveVoiceConfig,
  loadSettings,
  redactSettingsForContent,
  saveSettings,
} from '../shared/storage';
import type {
  ActiveSyncPosition,
  ExtensionSettings,
  PlaybackStateSnapshot,
  ProviderId,
  SpeechChunk,
} from '../shared/types';
import { createAudioCache } from './cache';
import { sendOffscreenCommand } from './offscreen-manager';
import { ChunkPrefetcher } from './prefetch';
import { clearMemoryVoiceCache, lookupVoiceMeta } from './voices';

const SESSION_STATE_KEY = 'sai_active_session_v1';

interface PersistedSession {
  sessionId: string;
  activeTabId: number | null;
  pageFavicon?: string;
  chunks: SpeechChunk[];
  state: PlaybackStateSnapshot;
}

export class PlaybackOrchestrator {
  readonly cache = createAudioCache();
  private readonly prefetcher = new ChunkPrefetcher(this.cache, 2);

  private initPromise: Promise<void> | null = null;
  private sessionId = '';
  private chunks: SpeechChunk[] = [];
  private activeTabId: number | null = null;
  private pageFavicon?: string;
  private activeLanguage?: string;

  private state: PlaybackStateSnapshot = {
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
    pageTitle: '',
    pageUrl: '',
    stats: {
      billedChars: 0,
      cacheHits: 0,
      totalCharsInDoc: 0,
      completedChars: 0,
    },
  };

  ensureReady(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initInternal();
    }
    return this.initPromise;
  }

  private async initInternal(): Promise<void> {
    try {
      const stored = await chrome.storage.session?.get(SESSION_STATE_KEY);
      const saved = stored?.[SESSION_STATE_KEY] as PersistedSession | undefined;
      if (saved && saved.state) {
        this.sessionId = saved.sessionId || '';
        this.activeTabId = saved.activeTabId ?? null;
        this.pageFavicon = saved.pageFavicon;
        this.chunks = Array.isArray(saved.chunks) ? saved.chunks : [];
        this.state = saved.state;
      }
    } catch {
      // storage.session unavailable in non-extension test environments
    }

    const settings = await loadSettings();
    await this.syncIdentityFromSettings(settings);
  }

  private async persistSession(): Promise<void> {
    try {
      const payload: PersistedSession = {
        sessionId: this.sessionId,
        activeTabId: this.activeTabId,
        pageFavicon: this.pageFavicon,
        chunks: this.chunks,
        state: this.state,
      };
      await chrome.storage.session?.set({ [SESSION_STATE_KEY]: payload });
    } catch {
      // Ignore quota or unavailable session storage
    }
  }

  getStateForTab(callerTabId?: number | null): PlaybackStateSnapshot {
    if (
      callerTabId !== undefined &&
      callerTabId !== null &&
      this.state.tabId !== callerTabId
    ) {
      return {
        ...this.state,
        tabId: callerTabId,
        status: 'idle',
        errorMessage: undefined,
        totalChunks: 0,
        currentChunkIndex: 0,
        sync: null,
        stats: {
          billedChars: this.state.stats.billedChars,
          cacheHits: this.state.stats.cacheHits,
          totalCharsInDoc: 0,
          completedChars: 0,
        },
      };
    }
    return this.state;
  }

  getState(): PlaybackStateSnapshot {
    return this.state;
  }

  private async syncIdentityFromSettings(settings: ExtensionSettings): Promise<void> {
    const cfg = getActiveVoiceConfig(settings);
    const meta = await lookupVoiceMeta(cfg.provider, cfg.voiceId);
    this.activeLanguage = cfg.language;
    this.state = {
      ...this.state,
      provider: cfg.provider,
      model: cfg.model,
      voiceId: cfg.voiceId,
      voiceName: meta.name,
      voiceAvatarUrl: meta.avatarUrl,
      playbackRate: settings.playbackRate,
      volume: settings.volume,
    };
  }

  async refreshActiveVoiceMeta(): Promise<void> {
    await this.ensureReady();
    const settings = await loadSettings();
    await this.syncIdentityFromSettings(settings);
    this.broadcastState();
  }

  private broadcastState(): void {
    const msg: ContentPushMessage = { type: 'STATE_UPDATE', state: this.state };
    if (this.activeTabId !== null) {
      chrome.tabs.sendMessage(this.activeTabId, msg).catch(() => {});
    }
    chrome.runtime.sendMessage(msg).catch(() => {});
  }

  private async broadcastIdentityToInactiveTabs(): Promise<void> {
    try {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab.id === undefined || tab.id === this.activeTabId) continue;
        const localView = this.getStateForTab(tab.id);
        chrome.tabs
          .sendMessage(tab.id, {
            type: 'STATE_UPDATE',
            state: localView,
          } satisfies ContentPushMessage)
          .catch(() => {});
      }
    } catch {
      // Ignore query failures
    }
  }

  private broadcastSync(sync: ActiveSyncPosition): void {
    this.state = { ...this.state, sync };
    const msg: ContentPushMessage = { type: 'SYNC_TICK', sync };
    if (this.activeTabId !== null) {
      chrome.tabs.sendMessage(this.activeTabId, msg).catch(() => {});
    }
  }

  async startReading(params: {
    tabId: number | null;
    chunks: SpeechChunk[];
    startChunkIndex?: number;
    pageTitle: string;
    pageUrl: string;
    pageFavicon?: string;
    totalChars: number;
  }): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    this.prefetcher.reset();
    await sendOffscreenCommand({ type: 'OFFSCREEN_STOP' }).catch(() => {});

    const settings = await loadSettings();
    await this.syncIdentityFromSettings(settings);

    const prevTabId = this.activeTabId;
    if (prevTabId !== null && prevTabId !== params.tabId) {
      chrome.tabs
        .sendMessage(prevTabId, { type: 'CMD_STOP' } satisfies ContentPushMessage)
        .catch(() => {});
      chrome.tabs
        .sendMessage(prevTabId, {
          type: 'STATE_UPDATE',
          state: {
            ...this.state,
            tabId: prevTabId,
            status: 'idle',
            errorMessage: undefined,
            totalChunks: 0,
            currentChunkIndex: 0,
            sync: null,
          },
        } satisfies ContentPushMessage)
        .catch(() => {});
    }

    this.sessionId = crypto.randomUUID();
    this.chunks = params.chunks;
    this.activeTabId = params.tabId;
    this.pageFavicon = params.pageFavicon;

    const startIndex = Math.max(
      0,
      Math.min(params.startChunkIndex ?? 0, Math.max(0, params.chunks.length - 1))
    );

    if (params.chunks.length === 0) {
      this.state = {
        ...this.state,
        tabId: params.tabId,
        status: 'error',
        errorMessage: 'No readable text found on this page.',
        totalChunks: 0,
        currentChunkIndex: 0,
        sync: null,
        pageTitle: params.pageTitle,
        pageUrl: params.pageUrl,
      };
      this.broadcastState();
      await this.persistSession();
      return this.state;
    }

    const completedChars = params.chunks
      .slice(0, startIndex)
      .reduce((acc, c) => acc + c.text.length, 0);

    this.state = {
      ...this.state,
      tabId: params.tabId,
      status: 'loading',
      errorMessage: undefined,
      totalChunks: params.chunks.length,
      currentChunkIndex: startIndex,
      sync: null,
      pageTitle: params.pageTitle,
      pageUrl: params.pageUrl,
      stats: {
        billedChars: this.state.stats.billedChars,
        cacheHits: this.state.stats.cacheHits,
        totalCharsInDoc: params.totalChars,
        completedChars,
      },
    };
    this.broadcastState();
    await this.persistSession();

    void this.playChunkAt(startIndex, this.sessionId);
    return this.state;
  }

  private async playChunkAt(chunkIndex: number, expectedSessionId: string): Promise<void> {
    if (expectedSessionId !== this.sessionId) return;
    const chunk = this.chunks[chunkIndex];
    if (!chunk) {
      this.state = {
        ...this.state,
        status: 'idle',
        sync: null,
        stats: {
          ...this.state.stats,
          completedChars: this.state.stats.totalCharsInDoc,
        },
      };
      this.broadcastState();
      await this.persistSession();
      return;
    }

    const settings = await loadSettings();
    if (expectedSessionId !== this.sessionId) return;
    const cfg = getActiveVoiceConfig(settings);
    const provider = createProvider(cfg.provider, settings);

    const completedChars = this.chunks
      .slice(0, chunkIndex)
      .reduce((acc, c) => acc + c.text.length, 0);

    this.state = {
      ...this.state,
      status: 'loading',
      errorMessage: undefined,
      currentChunkIndex: chunkIndex,
      stats: {
        ...this.state.stats,
        completedChars,
      },
    };
    this.broadcastState();
    await this.persistSession();
    if (expectedSessionId !== this.sessionId) return;

    const chunkEndInBlock = chunk.blockCharOffset + chunk.text.length;

    if (provider.isLocalWebSpeech) {
      if (expectedSessionId !== this.sessionId) return;
      this.state = { ...this.state, status: 'playing' };
      this.broadcastState();
      await this.persistSession();
      if (expectedSessionId !== this.sessionId) return;
      await sendOffscreenCommand({
        type: 'OFFSCREEN_SPEAK_WEBSPEECH',
        sessionId: expectedSessionId,
        chunkIndex,
        blockId: chunk.blockId,
        blockCharOffset: chunk.blockCharOffset,
        chunkEndInBlock,
        sentenceStartIndex: chunk.sentenceStartIndex,
        sentenceEndIndex: chunk.sentenceEndIndex,
        pageNumber: chunk.pageNumber,
        text: chunk.text,
        voiceId: cfg.voiceId,
        rate: settings.playbackRate,
        volume: settings.volume,
      });
      return;
    }

    try {
      const resolved = await this.prefetcher.getChunk(this.chunks, chunkIndex, {
        provider,
        model: cfg.model,
        voiceId: cfg.voiceId,
        language: cfg.language,
        textNormalization:
          cfg.provider === 'speechify' ? settings.providers.speechify.textNormalization : undefined,
        loudnessNormalization:
          cfg.provider === 'speechify'
            ? settings.providers.speechify.loudnessNormalization
            : undefined,
      });

      if (expectedSessionId !== this.sessionId) return;

      this.state = {
        ...this.state,
        status: 'playing',
        errorMessage: undefined,
        stats: {
          ...this.state.stats,
          billedChars: this.state.stats.billedChars + resolved.result.billableChars,
          cacheHits: this.state.stats.cacheHits + (resolved.fromCache ? 1 : 0),
        },
      };
      this.broadcastState();
      await this.persistSession();
      if (expectedSessionId !== this.sessionId) return;

      await sendOffscreenCommand({
        type: 'OFFSCREEN_PLAY_CHUNK',
        sessionId: expectedSessionId,
        chunkIndex,
        blockId: chunk.blockId,
        blockCharOffset: chunk.blockCharOffset,
        chunkEndInBlock,
        sentenceStartIndex: chunk.sentenceStartIndex,
        sentenceEndIndex: chunk.sentenceEndIndex,
        pageNumber: chunk.pageNumber,
        audioBase64: arrayBufferToBase64(resolved.result.audioBytes),
        mimeType: resolved.result.mimeType,
        speechMarks: resolved.result.speechMarks,
        rate: settings.playbackRate,
        volume: settings.volume,
        metadata: {
          title: this.state.pageTitle || 'Readify',
          artist: `${this.state.voiceName} · ${this.state.model}`,
          artworkUrl: this.state.voiceAvatarUrl || this.pageFavicon,
        },
      });
    } catch (err) {
      if (expectedSessionId !== this.sessionId) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.state = {
        ...this.state,
        status: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
      this.broadcastState();
      await this.persistSession();
    }
  }

  async pause(): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    if (this.state.status === 'playing' || this.state.status === 'loading') {
      await sendOffscreenCommand({ type: 'OFFSCREEN_PAUSE' }).catch(() => {});
      this.state = { ...this.state, status: 'paused' };
      this.broadcastState();
      await this.persistSession();
    }
    return this.state;
  }

  async resume(): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    if (this.state.status === 'paused') {
      // If offscreen audio was invalidated (voice switch while paused, or SW/offscreen restart),
      // re-synthesize & play current chunk with the active voice/model cleanly.
      if (!this.sessionId && this.chunks.length > 0) {
        this.sessionId = crypto.randomUUID();
        void this.playChunkAt(this.state.currentChunkIndex, this.sessionId);
        return this.state;
      }
      try {
        await sendOffscreenCommand({ type: 'OFFSCREEN_RESUME' });
        this.state = { ...this.state, status: 'playing' };
        this.broadcastState();
        await this.persistSession();
      } catch {
        if (this.chunks.length > 0) {
          this.sessionId = crypto.randomUUID();
          void this.playChunkAt(this.state.currentChunkIndex, this.sessionId);
        }
      }
    }
    return this.state;
  }

  async stop(): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    this.sessionId = '';
    this.chunks = [];
    this.prefetcher.reset();
    await sendOffscreenCommand({ type: 'OFFSCREEN_STOP' }).catch(() => {});
    this.state = {
      ...this.state,
      status: 'idle',
      errorMessage: undefined,
      totalChunks: 0,
      currentChunkIndex: 0,
      sync: null,
    };
    this.broadcastState();
    await this.persistSession();
    return this.state;
  }

  async jumpToChunk(chunkIndex: number): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    if (this.chunks.length === 0) return this.state;
    const clamped = Math.max(0, Math.min(chunkIndex, this.chunks.length - 1));
    this.prefetcher.reset();
    this.sessionId = crypto.randomUUID();
    await sendOffscreenCommand({ type: 'OFFSCREEN_STOP' }).catch(() => {});
    void this.playChunkAt(clamped, this.sessionId);
    return this.state;
  }

  async nextChunk(): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    return this.jumpToChunk(this.state.currentChunkIndex + 1);
  }

  async prevChunk(): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    return this.jumpToChunk(this.state.currentChunkIndex - 1);
  }

  async seekDeltaMs(deltaMs: number): Promise<void> {
    await this.ensureReady();
    if (this.state.status === 'playing' || this.state.status === 'paused') {
      await sendOffscreenCommand({ type: 'OFFSCREEN_SEEK_DELTA_MS', deltaMs }).catch(() => {});
    }
  }

  async setRate(rate: number): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    const clamped = Math.max(0.5, Math.min(4.0, Math.round(rate * 20) / 20));
    await saveSettings({ playbackRate: clamped });
    this.state = { ...this.state, playbackRate: clamped };
    await sendOffscreenCommand({ type: 'OFFSCREEN_SET_RATE', rate: clamped }).catch(() => {});
    this.broadcastState();
    void this.broadcastIdentityToInactiveTabs();
    await this.persistSession();
    return this.state;
  }

  async setVolume(volume: number): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();
    const clamped = Math.max(0, Math.min(1, volume));
    await saveSettings({ volume: clamped });
    this.state = { ...this.state, volume: clamped };
    await sendOffscreenCommand({ type: 'OFFSCREEN_SET_VOLUME', volume: clamped }).catch(() => {});
    this.broadcastState();
    await this.persistSession();
    return this.state;
  }

  private async hotSwapPlaybackIfNeeded(wasActive: boolean, wasPaused: boolean): Promise<void> {
    if (wasActive && this.chunks.length > 0) {
      const nextSession = crypto.randomUUID();
      this.sessionId = nextSession;
      this.prefetcher.reset();
      await sendOffscreenCommand({ type: 'OFFSCREEN_STOP' }).catch(() => {});
      if (this.sessionId !== nextSession) return;
      this.state = { ...this.state, status: 'loading', errorMessage: undefined };
      this.broadcastState();
      void this.broadcastIdentityToInactiveTabs();
      await this.persistSession();
      void this.playChunkAt(this.state.currentChunkIndex, nextSession);
    } else if (wasPaused && this.chunks.length > 0) {
      // Clear sessionId + stop offscreen audio so Resume immediately synthesizes in the new voice!
      this.sessionId = '';
      this.prefetcher.reset();
      await sendOffscreenCommand({ type: 'OFFSCREEN_STOP' }).catch(() => {});
      this.broadcastState();
      void this.broadcastIdentityToInactiveTabs();
      await this.persistSession();
    } else {
      this.prefetcher.reset();
      this.broadcastState();
      void this.broadcastIdentityToInactiveTabs();
      await this.persistSession();
    }
  }

  async setVoiceOrModel(params: {
    provider: ProviderId;
    voiceId: string;
    model?: string;
    voiceName?: string;
    voiceAvatarUrl?: string;
  }): Promise<PlaybackStateSnapshot> {
    await this.ensureReady();

    // Immediately capture playback state and invalidate any in-flight syntheses/audio
    // BEFORE awaiting storage writes so stale chunks can never win the race.
    const wasActive = this.state.status === 'playing' || this.state.status === 'loading';
    const wasPaused = this.state.status === 'paused';
    const swapToken = crypto.randomUUID();
    this.sessionId = swapToken;
    this.prefetcher.reset();
    if (wasActive || wasPaused) {
      void sendOffscreenCommand({ type: 'OFFSCREEN_STOP' }).catch(() => {});
    }

    const current = await loadSettings();
    const recentKey = `${params.provider}:${params.voiceId}`;
    const recentVoices = [
      recentKey,
      ...current.recentVoices.filter((v) => v !== recentKey),
    ].slice(0, 12);

    const providerPatch: Partial<ExtensionSettings['providers']> = {};
    if (params.provider === 'speechify') {
      providerPatch.speechify = {
        ...current.providers.speechify,
        voiceId: params.voiceId,
        model: params.model ?? current.providers.speechify.model,
      };
    } else if (params.provider === 'elevenlabs') {
      providerPatch.elevenlabs = {
        ...current.providers.elevenlabs,
        voiceId: params.voiceId,
        model: params.model ?? current.providers.elevenlabs.model,
      };
    } else if (params.provider === 'openai-compat') {
      providerPatch['openai-compat'] = {
        ...current.providers['openai-compat'],
        voiceId: params.voiceId,
        model: params.model ?? current.providers['openai-compat'].model,
      };
    } else {
      providerPatch['web-speech'] = {
        ...current.providers['web-speech'],
        voiceId: params.voiceId,
      };
    }

    const updated = await saveSettings({
      activeProvider: params.provider,
      recentVoices,
      providers: providerPatch as ExtensionSettings['providers'],
    });

    const meta =
      params.voiceName !== undefined
        ? { name: params.voiceName, avatarUrl: params.voiceAvatarUrl }
        : await lookupVoiceMeta(params.provider, params.voiceId);

    // If another rapid voice click superseded this one while saving, bail cleanly
    if (this.sessionId !== swapToken) {
      return this.state;
    }

    const cfg = getActiveVoiceConfig(updated);
    this.activeLanguage = cfg.language;
    this.state = {
      ...this.state,
      provider: cfg.provider,
      model: cfg.model,
      voiceId: cfg.voiceId,
      voiceName: meta.name,
      voiceAvatarUrl: meta.avatarUrl,
    };

    await this.hotSwapPlaybackIfNeeded(wasActive, wasPaused);
    return this.state;
  }

  async onSettingsUpdated(next: ExtensionSettings): Promise<void> {
    await this.ensureReady();
    const prevProvider = this.state.provider;
    const prevModel = this.state.model;
    const prevVoiceId = this.state.voiceId;
    const prevLanguage = this.activeLanguage;
    const wasActive = this.state.status === 'playing' || this.state.status === 'loading';
    const wasPaused = this.state.status === 'paused';

    clearMemoryVoiceCache();
    await this.syncIdentityFromSettings(next);

    const cfg = getActiveVoiceConfig(next);
    const voiceOrModelChanged =
      cfg.provider !== prevProvider ||
      cfg.model !== prevModel ||
      cfg.voiceId !== prevVoiceId ||
      cfg.language !== prevLanguage;

    if (voiceOrModelChanged) {
      await this.hotSwapPlaybackIfNeeded(wasActive, wasPaused);
    } else {
      this.broadcastState();
      void this.broadcastIdentityToInactiveTabs();
    }

    // Send full settings ONLY to extension pages (options/popup/pdf-viewer)
    chrome.runtime
      .sendMessage({ type: 'SETTINGS_UPDATED', settings: next } satisfies ContentPushMessage)
      .catch(() => {});

    // Send REDACTED settings (no API keys!) to all webpage tabs
    const redacted = redactSettingsForContent(next);
    const extOrigin = chrome.runtime.getURL('');
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      const isExtTab = Boolean(tab.url?.startsWith(extOrigin));
      chrome.tabs
        .sendMessage(tab.id, {
          type: 'SETTINGS_UPDATED',
          settings: isExtTab ? next : redacted,
        } satisfies ContentPushMessage)
        .catch(() => {});
    }
  }

  handleOffscreenEvent(evt: OffscreenEvent): void {
    switch (evt.type) {
      case 'OFFSCREEN_SYNC_TICK':
        if (evt.sessionId === this.sessionId) {
          this.broadcastSync(evt.sync);
        }
        break;
      case 'OFFSCREEN_CHUNK_ENDED':
        if (evt.sessionId === this.sessionId && evt.chunkIndex === this.state.currentChunkIndex) {
          void this.playChunkAt(evt.chunkIndex + 1, evt.sessionId);
        }
        break;
      case 'OFFSCREEN_PLAYBACK_ERROR':
        if (evt.sessionId === this.sessionId) {
          this.state = {
            ...this.state,
            status: 'error',
            errorMessage: evt.message,
          };
          this.broadcastState();
          void this.persistSession();
        }
        break;
      case 'OFFSCREEN_MEDIA_ACTION':
        if (evt.action === 'play') void this.resume();
        else if (evt.action === 'pause') void this.pause();
        else if (evt.action === 'nexttrack') void this.nextChunk();
        else if (evt.action === 'previoustrack') void this.prevChunk();
        else if (evt.action === 'seekforward') void this.seekDeltaMs(10_000);
        else if (evt.action === 'seekbackward') void this.seekDeltaMs(-10_000);
        break;
      case 'OFFSCREEN_PREVIEW_ENDED':
        void this.broadcastPreviewEnded();
        break;
    }
  }

  private async broadcastPreviewEnded(): Promise<void> {
    const msg: ContentPushMessage = { type: 'PREVIEW_ENDED' };
    chrome.runtime.sendMessage(msg).catch(() => {});
    try {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab.id !== undefined) {
          chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
        }
      }
    } catch {
      // Ignore
    }
  }

  handleTabClosed(tabId: number): void {
    if (tabId === this.activeTabId) {
      void this.stop();
      this.activeTabId = null;
    }
  }
}
