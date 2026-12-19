import type { ExtensionSettings, ProviderId, VoiceInfo } from './types';

export const SETTINGS_STORAGE_KEY = 'sai_settings_v1';
export const VOICE_CACHE_KEY_PREFIX = 'sai_voices_v1_';
export const VOICE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

export const DEFAULT_SETTINGS: ExtensionSettings = {
  schemaVersion: 1,
  activeProvider: 'speechify',
  playbackRate: 1.0,
  volume: 1.0,
  hoverPlayEnabled: true,
  selectionPillEnabled: true,
  floatingPlayerDefaultOpen: false,
  autoOpenPdfReader: false,
  largePageWarnThreshold: 50_000,
  theme: 'auto',
  disabledHosts: [],
  favoriteVoices: ['speechify:harper_32', 'speechify:beatrice_32', 'speechify:isabelle-agent'],
  recentVoices: [],
  skipRules: {
    skipHeadersFooters: true,
    skipUrls: true,
    skipCitations: true,
    skipParentheses: false,
    skipCodeBlocks: true,
    skipTables: false,
  },
  highlight: {
    enabled: true,
    autoScroll: true,
    sentenceLightColor: 'rgba(99, 102, 241, 0.16)',
    wordLightColor: 'rgba(79, 70, 229, 0.36)',
    sentenceDarkColor: 'rgba(129, 140, 248, 0.22)',
    wordDarkColor: 'rgba(165, 180, 252, 0.45)',
    renderMode: 'auto',
  },
  providers: {
    speechify: {
      apiKey: '',
      baseUrl: 'https://api.speechify.ai',
      model: 'simba-3.5',
      voiceId: 'harper_32',
      language: 'en-US',
      textNormalization: true,
      loudnessNormalization: true,
    },
    elevenlabs: {
      apiKey: '',
      model: 'eleven_multilingual_v2',
      voiceId: 'CwhRBWXzGAHq8TQ4Fs17',
    },
    'openai-compat': {
      baseUrl: 'http://127.0.0.1:8004/v1',
      apiKey: '',
      model: 'tts-1',
      voiceId: 'alloy',
      availableVoices: ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'],
    },
    'web-speech': {
      voiceId: '',
    },
  },
};

export function mergeSettings(
  base: ExtensionSettings,
  patch: Partial<ExtensionSettings>
): ExtensionSettings {
  return {
    ...base,
    ...patch,
    skipRules: {
      ...base.skipRules,
      ...(patch.skipRules ?? {}),
    },
    highlight: {
      ...base.highlight,
      ...(patch.highlight ?? {}),
    },
    providers: {
      speechify: {
        ...base.providers.speechify,
        ...(patch.providers?.speechify ?? {}),
      },
      elevenlabs: {
        ...base.providers.elevenlabs,
        ...(patch.providers?.elevenlabs ?? {}),
      },
      'openai-compat': {
        ...base.providers['openai-compat'],
        ...(patch.providers?.['openai-compat'] ?? {}),
      },
      'web-speech': {
        ...base.providers['web-speech'],
        ...(patch.providers?.['web-speech'] ?? {}),
      },
    },
  };
}

/**
 * Strips all secret API keys before sending settings to untrusted webpage content scripts.
 */
export function redactSettingsForContent(settings: ExtensionSettings): ExtensionSettings {
  return {
    ...settings,
    providers: {
      speechify: { ...settings.providers.speechify, apiKey: '' },
      elevenlabs: { ...settings.providers.elevenlabs, apiKey: '' },
      'openai-compat': { ...settings.providers['openai-compat'], apiKey: '' },
      'web-speech': { ...settings.providers['web-speech'] },
    },
  };
}

/**
 * Allows webpage content scripts to update safe UI/reading preferences only—never API keys or provider endpoints.
 */
export function sanitizeContentSettingsPatch(
  patch: Partial<ExtensionSettings>
): Partial<ExtensionSettings> {
  const safe: Partial<ExtensionSettings> = {};
  if (patch.playbackRate !== undefined) safe.playbackRate = patch.playbackRate;
  if (patch.volume !== undefined) safe.volume = patch.volume;
  if (patch.hoverPlayEnabled !== undefined) safe.hoverPlayEnabled = patch.hoverPlayEnabled;
  if (patch.selectionPillEnabled !== undefined) safe.selectionPillEnabled = patch.selectionPillEnabled;
  if (patch.theme !== undefined) safe.theme = patch.theme;
  if (patch.favoriteVoices !== undefined) safe.favoriteVoices = patch.favoriteVoices;
  if (patch.skipRules !== undefined) safe.skipRules = patch.skipRules;
  if (patch.highlight !== undefined) safe.highlight = patch.highlight;
  return safe;
}

/**
 * Formats raw provider voice IDs (e.g. "harper_32", "isabelle-agent") into clean display names
 * before the voice catalog cache is populated.
 */
export function formatFallbackVoiceName(voiceId: string): string {
  const trimmed = (voiceId || '').trim();
  if (!trimmed) return 'System Default';
  // Strip common model-version suffixes like _32
  const cleaned = trimmed.replace(/_\d+$/, '').replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return trimmed;
  return cleaned
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const raw = stored[SETTINGS_STORAGE_KEY] as Partial<ExtensionSettings> | undefined;
  if (!raw) return structuredClone(DEFAULT_SETTINGS);
  return mergeSettings(DEFAULT_SETTINGS, raw);
}

export async function saveSettings(
  patch: Partial<ExtensionSettings>
): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const next = mergeSettings(current, patch);
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

export interface CachedVoiceCatalog {
  fetchedAt: number;
  voices: VoiceInfo[];
}

export async function loadCachedVoices(
  provider: ProviderId
): Promise<CachedVoiceCatalog | null> {
  const key = `${VOICE_CACHE_KEY_PREFIX}${provider}`;
  const stored = await chrome.storage.local.get(key);
  const entry = stored[key] as CachedVoiceCatalog | undefined;
  if (!entry || !Array.isArray(entry.voices)) return null;
  return entry;
}

export async function saveCachedVoices(
  provider: ProviderId,
  voices: VoiceInfo[]
): Promise<void> {
  const key = `${VOICE_CACHE_KEY_PREFIX}${provider}`;
  const payload: CachedVoiceCatalog = {
    fetchedAt: Date.now(),
    voices,
  };
  await chrome.storage.local.set({ [key]: payload });
}

export function getActiveVoiceConfig(settings: ExtensionSettings): {
  provider: ProviderId;
  model: string;
  voiceId: string;
  language?: string;
} {
  const p = settings.activeProvider;
  switch (p) {
    case 'speechify':
      return {
        provider: p,
        model: settings.providers.speechify.model,
        voiceId: settings.providers.speechify.voiceId,
        language: settings.providers.speechify.language || undefined,
      };
    case 'elevenlabs':
      return {
        provider: p,
        model: settings.providers.elevenlabs.model,
        voiceId: settings.providers.elevenlabs.voiceId,
      };
    case 'openai-compat':
      return {
        provider: p,
        model: settings.providers['openai-compat'].model,
        voiceId: settings.providers['openai-compat'].voiceId,
      };
    case 'web-speech':
      return {
        provider: p,
        model: 'browser',
        voiceId: settings.providers['web-speech'].voiceId,
      };
  }
}
