import type { ExtensionSettings, ProviderId } from '../shared/types';
import { ElevenLabsProvider } from './elevenlabs';
import { OpenAICompatProvider } from './openai-compat';
import { SpeechifyAIProvider } from './speechify';
import type { TTSProvider } from './types';
import { WebSpeechProvider } from './web-speech';

export function createProvider(
  providerId: ProviderId,
  settings: ExtensionSettings,
  fetchImpl: typeof fetch = (i, n) => globalThis.fetch(i, n)
): TTSProvider {
  switch (providerId) {
    case 'speechify':
      return new SpeechifyAIProvider(settings.providers.speechify, fetchImpl);
    case 'elevenlabs':
      return new ElevenLabsProvider(settings.providers.elevenlabs, fetchImpl);
    case 'openai-compat':
      return new OpenAICompatProvider(settings.providers['openai-compat'], fetchImpl);
    case 'web-speech':
      return new WebSpeechProvider();
  }
}
