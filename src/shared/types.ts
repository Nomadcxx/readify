export type ProviderId = 'speechify' | 'elevenlabs' | 'openai-compat' | 'web-speech';

export interface VoiceModelInfo {
  id: string;
  label: string;
  locales?: string[];
}

export interface VoiceInfo {
  id: string;
  provider: ProviderId;
  name: string;
  locale: string;
  gender?: 'male' | 'female' | 'neutral';
  type?: 'shared' | 'personal';
  avatarUrl?: string;
  previewAudioUrl?: string;
  staffPickRank?: number;
  tags?: string[];
  models: VoiceModelInfo[];
}

export interface WordMark {
  /** 0-based UTF-16 start offset in the spoken chunk text */
  start: number;
  /** 0-based UTF-16 end offset in the spoken chunk text */
  end: number;
  /** Start timestamp in milliseconds */
  startTimeMs: number;
  /** End timestamp in milliseconds */
  endTimeMs: number;
  /** Spoken token text */
  value: string;
}

export interface SentenceSpan {
  index: number;
  /** Start offset within the parent block's spoken text */
  start: number;
  /** End offset within the parent block's spoken text */
  end: number;
  text: string;
}

export interface ReadingBlockMeta {
  id: string;
  /** Spoken text after applying skip rules */
  spokenText: string;
  sentences: SentenceSpan[];
  /** Optional page number for PDF blocks (1-based) */
  pageNumber?: number;
  /** Optional tag hint (h1, p, li, etc.) */
  tagName?: string;
}

export interface SpeechChunk {
  chunkIndex: number;
  blockId: string;
  sentenceStartIndex: number;
  sentenceEndIndex: number;
  /** Character offset of this chunk's text inside ReadingBlockMeta.spokenText */
  blockCharOffset: number;
  text: string;
  pageNumber?: number;
}

export interface SkipRules {
  skipHeadersFooters: boolean;
  skipUrls: boolean;
  skipCitations: boolean;
  skipParentheses: boolean;
  skipCodeBlocks: boolean;
  skipTables: boolean;
}

export interface HighlightSettings {
  enabled: boolean;
  autoScroll: boolean;
  sentenceLightColor: string;
  wordLightColor: string;
  sentenceDarkColor: string;
  wordDarkColor: string;
  renderMode: 'auto' | 'overlay';
}

export interface SpeechifyProviderSettings {
  apiKey: string;
  baseUrl: string;
  model: string; // 'simba-3.5' | 'simba-3.2' | 'simba-3.0'
  voiceId: string;
  language: string; // 'en-US' or '' for auto-detect
  textNormalization: boolean;
  loudnessNormalization: boolean;
}

export interface ElevenLabsProviderSettings {
  apiKey: string;
  model: string;
  voiceId: string;
}

export interface OpenAICompatProviderSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  voiceId: string;
  availableVoices: string[];
}

export interface WebSpeechProviderSettings {
  voiceId: string;
}

export interface ExtensionSettings {
  schemaVersion: number;
  activeProvider: ProviderId;
  playbackRate: number;
  volume: number;
  hoverPlayEnabled: boolean;
  selectionPillEnabled: boolean;
  floatingPlayerDefaultOpen: boolean;
  autoOpenPdfReader: boolean;
  largePageWarnThreshold: number;
  theme: 'auto' | 'light' | 'dark';
  disabledHosts: string[];
  favoriteVoices: string[]; // `${provider}:${voiceId}`
  recentVoices: string[];   // `${provider}:${voiceId}`
  skipRules: SkipRules;
  highlight: HighlightSettings;
  providers: {
    speechify: SpeechifyProviderSettings;
    elevenlabs: ElevenLabsProviderSettings;
    'openai-compat': OpenAICompatProviderSettings;
    'web-speech': WebSpeechProviderSettings;
  };
}

export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'error';

export interface ActiveSyncPosition {
  chunkIndex: number;
  blockId: string;
  sentenceIndex: number;
  sentenceEndIndex?: number;
  /** Offset relative to the active ReadingBlockMeta.spokenText */
  wordStartInBlock: number;
  wordEndInBlock: number;
  /** End offset of the active chunk inside ReadingBlockMeta.spokenText (used when provider lacks word marks) */
  chunkEndInBlock?: number;
  wordValue: string;
  currentTimeMs: number;
  durationMs: number;
  pageNumber?: number;
}

export interface SessionStats {
  billedChars: number;
  cacheHits: number;
  totalCharsInDoc: number;
  completedChars: number;
}

export interface PlaybackStateSnapshot {
  tabId: number | null;
  status: PlaybackStatus;
  errorMessage?: string;
  provider: ProviderId;
  model: string;
  voiceId: string;
  voiceName: string;
  voiceAvatarUrl?: string;
  playbackRate: number;
  volume: number;
  totalChunks: number;
  currentChunkIndex: number;
  sync: ActiveSyncPosition | null;
  pageTitle: string;
  pageUrl: string;
  stats: SessionStats;
}
