import type {
  ActiveSyncPosition,
  ExtensionSettings,
  PlaybackStateSnapshot,
  ProviderId,
  SpeechChunk,
  VoiceInfo,
  WordMark,
} from './types';

// --- Content / Popup / Options -> Background ---

export type BackgroundRequest =
  | {
      type: 'START_READING';
      chunks: SpeechChunk[];
      startChunkIndex?: number;
      pageTitle: string;
      pageUrl: string;
      pageFavicon?: string;
      totalChars: number;
      tabId?: number;
    }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'TOGGLE_PLAY_PAUSE' }
  | { type: 'STOP' }
  | { type: 'NEXT_CHUNK' }
  | { type: 'PREV_CHUNK' }
  | { type: 'SEEK_DELTA_MS'; deltaMs: number }
  | { type: 'JUMP_TO_CHUNK'; chunkIndex: number }
  | { type: 'SET_RATE'; rate: number }
  | { type: 'SET_VOLUME'; volume: number }
  | {
      type: 'SET_VOICE_OR_MODEL';
      provider: ProviderId;
      voiceId: string;
      model?: string;
      voiceName?: string;
      voiceAvatarUrl?: string;
    }
  | { type: 'GET_STATE'; tabId?: number }
  | { type: 'GET_SETTINGS' }
  | { type: 'UPDATE_SETTINGS'; patch: Partial<ExtensionSettings> }
  | { type: 'LIST_VOICES'; provider: ProviderId; forceRefresh?: boolean }
  | { type: 'TEST_PROVIDER'; provider: ProviderId }
  | { type: 'GET_CACHE_STATS' }
  | { type: 'CLEAR_CACHE' }
  | { type: 'OPEN_PDF_READER'; srcUrl?: string }
  | { type: 'OPEN_OPTIONS' }
  | { type: 'PREVIEW_VOICE_AUDIO'; url: string }
  | { type: 'STOP_PREVIEW_AUDIO' };

// --- Background -> Offscreen Document ---

export type OffscreenCommand =
  | {
      type: 'OFFSCREEN_PLAY_CHUNK';
      sessionId: string;
      chunkIndex: number;
      blockId: string;
      blockCharOffset: number;
      chunkEndInBlock: number;
      sentenceStartIndex: number;
      sentenceEndIndex: number;
      pageNumber?: number;
      audioBase64: string;
      mimeType: string;
      speechMarks: WordMark[];
      rate: number;
      volume: number;
      metadata: {
        title: string;
        artist: string;
        artworkUrl?: string;
      };
    }
  | {
      type: 'OFFSCREEN_SPEAK_WEBSPEECH';
      sessionId: string;
      chunkIndex: number;
      blockId: string;
      blockCharOffset: number;
      chunkEndInBlock: number;
      sentenceStartIndex: number;
      sentenceEndIndex: number;
      pageNumber?: number;
      text: string;
      voiceId: string;
      rate: number;
      volume: number;
    }
  | { type: 'OFFSCREEN_PAUSE' }
  | { type: 'OFFSCREEN_RESUME' }
  | { type: 'OFFSCREEN_STOP' }
  | { type: 'OFFSCREEN_SET_RATE'; rate: number }
  | { type: 'OFFSCREEN_SET_VOLUME'; volume: number }
  | { type: 'OFFSCREEN_SEEK_DELTA_MS'; deltaMs: number }
  | { type: 'OFFSCREEN_PREVIEW_URL'; url: string }
  | { type: 'OFFSCREEN_STOP_PREVIEW' }
  | { type: 'OFFSCREEN_LIST_WEBSPEECH_VOICES' };

// --- Offscreen Document -> Background ---

export type OffscreenEvent =
  | {
      type: 'OFFSCREEN_SYNC_TICK';
      sessionId: string;
      sync: ActiveSyncPosition;
    }
  | {
      type: 'OFFSCREEN_CHUNK_ENDED';
      sessionId: string;
      chunkIndex: number;
    }
  | {
      type: 'OFFSCREEN_PLAYBACK_ERROR';
      sessionId: string;
      chunkIndex: number;
      message: string;
    }
  | {
      type: 'OFFSCREEN_MEDIA_ACTION';
      action: 'play' | 'pause' | 'nexttrack' | 'previoustrack' | 'seekforward' | 'seekbackward';
    }
  | {
      type: 'OFFSCREEN_PREVIEW_ENDED';
    };

// --- Background -> Content Script (Active Tab) ---

export type ContentPushMessage =
  | { type: 'STATE_UPDATE'; state: PlaybackStateSnapshot }
  | { type: 'SYNC_TICK'; sync: ActiveSyncPosition }
  | { type: 'SETTINGS_UPDATED'; settings: ExtensionSettings }
  | { type: 'PREVIEW_ENDED' }
  | { type: 'CMD_TOGGLE_PLAY_PAUSE' }
  | { type: 'CMD_READ_SELECTION'; text?: string }
  | { type: 'CMD_OPEN_PLAYER' }
  | { type: 'CMD_STOP' };

// --- Helper Response Types ---

export interface VoiceListResponse {
  ok: boolean;
  voices: VoiceInfo[];
  error?: string;
  cached?: boolean;
}

export interface TestProviderResponse {
  ok: boolean;
  message: string;
  voiceCount?: number;
}

export interface CacheStatsResponse {
  entries: number;
  totalBytes: number;
}
