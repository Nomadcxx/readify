import type { VoiceInfo } from '../shared/types';
import type { SynthesisRequest, SynthesisResult, TTSProvider } from './types';

/**
 * Browser-native Web Speech API provider.
 * Synthesis executes inside the Offscreen document via `speechSynthesis`
 * with `onboundary` word sync ticks (0 API cost).
 */
export class WebSpeechProvider implements TTSProvider {
  readonly id = 'web-speech' as const;
  readonly displayName = 'Browser Speech (Free)';
  readonly supportsWordMarks = true;
  readonly isLocalWebSpeech = true;

  async listVoices(): Promise<VoiceInfo[]> {
    // Service worker lacks speechSynthesis; returns default + known Chromium option.
    // Offscreen/popup can also enumerate live browser voices if desired.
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

  async synthesize(_req: SynthesisRequest): Promise<SynthesisResult> {
    throw new Error('WebSpeechProvider is executed directly via Offscreen speechSynthesis.');
  }

  async testConnection(): Promise<{ ok: boolean; message: string; voiceCount?: number }> {
    return {
      ok: true,
      message: 'Browser Web Speech fallback is always available offline (0 API cost).',
      voiceCount: 1,
    };
  }
}
