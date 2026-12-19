import { createProvider } from '../providers/registry';
import {
  formatFallbackVoiceName,
  loadCachedVoices,
  saveCachedVoices,
  VOICE_CACHE_TTL_MS,
} from '../shared/storage';
import type { ExtensionSettings, ProviderId, VoiceInfo } from '../shared/types';
import { ensureOffscreenDocument } from './offscreen-manager';

const memoryCache = new Map<ProviderId, { fetchedAt: number; voices: VoiceInfo[] }>();

async function listLiveWebSpeechVoices(): Promise<VoiceInfo[]> {
  try {
    await ensureOffscreenDocument();
    const res = (await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_LIST_WEBSPEECH_VOICES',
    })) as { voices?: VoiceInfo[] } | undefined;
    if (res?.voices && res.voices.length > 0) {
      return res.voices;
    }
  } catch {
    // Fall back to default
  }
  return [
    {
      id: '',
      provider: 'web-speech',
      name: 'System Default Voice',
      locale: 'en-US',
      models: [{ id: 'browser', label: 'Browser Native' }],
    },
  ];
}

export async function getVoicesForProvider(
  providerId: ProviderId,
  settings: ExtensionSettings,
  forceRefresh = false
): Promise<{ voices: VoiceInfo[]; cached: boolean }> {
  if (providerId === 'web-speech') {
    const voices = await listLiveWebSpeechVoices();
    memoryCache.set('web-speech', { fetchedAt: Date.now(), voices });
    return { voices, cached: false };
  }

  const now = Date.now();

  if (!forceRefresh) {
    const mem = memoryCache.get(providerId);
    if (mem && now - mem.fetchedAt < VOICE_CACHE_TTL_MS) {
      return { voices: mem.voices, cached: true };
    }
    const stored = await loadCachedVoices(providerId);
    if (stored && now - stored.fetchedAt < VOICE_CACHE_TTL_MS && stored.voices.length > 0) {
      memoryCache.set(providerId, stored);
      return { voices: stored.voices, cached: true };
    }
  }

  const provider = createProvider(providerId, settings);
  const voices = await provider.listVoices();
  const entry = { fetchedAt: Date.now(), voices };
  memoryCache.set(providerId, entry);
  await saveCachedVoices(providerId, voices);
  return { voices, cached: false };
}

export async function lookupVoiceMeta(
  providerId: ProviderId,
  voiceId: string
): Promise<{ name: string; avatarUrl?: string }> {
  const mem = memoryCache.get(providerId);
  const list = mem?.voices ?? (await loadCachedVoices(providerId))?.voices ?? [];
  const found = list.find((v) => v.id === voiceId);
  if (found) {
    return { name: found.name, avatarUrl: found.avatarUrl };
  }
  return { name: formatFallbackVoiceName(voiceId) };
}

export function clearMemoryVoiceCache(providerId?: ProviderId): void {
  if (providerId) {
    memoryCache.delete(providerId);
  } else {
    memoryCache.clear();
  }
}
