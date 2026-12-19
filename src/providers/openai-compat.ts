import type { OpenAICompatProviderSettings, VoiceInfo } from '../shared/types';
import { ProviderError, type SynthesisRequest, type SynthesisResult, type TTSProvider } from './types';

/**
 * Supports any OpenAI-compatible /audio/speech server:
 * - Local Chatterbox-TTS-Server / OpenWebUI TTS proxy
 * - OpenAI Audio API
 * - Kokoro / Piper / LocalAI TTS gateways
 */
export class OpenAICompatProvider implements TTSProvider {
  readonly id = 'openai-compat' as const;
  readonly displayName = 'OpenAI / Local TTS';
  readonly supportsWordMarks = false;

  private readonly settings: OpenAICompatProviderSettings;
  private readonly fetchImpl: typeof fetch;

  constructor(settings: OpenAICompatProviderSettings, fetchImpl: typeof fetch = (i, n) => globalThis.fetch(i, n)) {
    this.settings = settings;
    this.fetchImpl = fetchImpl;
  }

  private get baseUrl(): string {
    return (this.settings.baseUrl || 'http://127.0.0.1:8004/v1').replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.settings.apiKey.trim()) {
      h.Authorization = `Bearer ${this.settings.apiKey.trim()}`;
    }
    return h;
  }

  async listVoices(opts?: { signal?: AbortSignal }): Promise<VoiceInfo[]> {
    const modelInfo = [{ id: this.settings.model || 'tts-1', label: this.settings.model || 'tts-1' }];

    // Best-effort probe of /audio/voices or /voices if supported by local server
    for (const ep of ['/audio/voices', '/voices']) {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}${ep}`, {
          headers: { ...this.authHeaders(), Accept: 'application/json' },
          signal: opts?.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as { voices?: Array<string | { id?: string; name?: string }> } | string[];
          const list = Array.isArray(data) ? data : data.voices ?? [];
          if (list.length > 0) {
            return list.map((item) => {
              const id = typeof item === 'string' ? item : item.id || item.name || 'default';
              const name = typeof item === 'string' ? item : item.name || item.id || 'default';
              return {
                id,
                provider: 'openai-compat' as const,
                name,
                locale: 'en-US',
                models: modelInfo,
              };
            });
          }
        }
      } catch {
        // Fall through to configured static list
      }
    }

    const fallback =
      this.settings.availableVoices.length > 0
        ? this.settings.availableVoices
        : [this.settings.voiceId || 'alloy'];

    return fallback.map((id) => ({
      id,
      provider: 'openai-compat',
      name: id,
      locale: 'en-US',
      models: modelInfo,
    }));
  }

  async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: {
        ...this.authHeaders(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: req.model || this.settings.model || 'tts-1',
        voice: req.voiceId || this.settings.voiceId || 'alloy',
        input: req.text,
        response_format: 'mp3',
      }),
      signal: req.signal,
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new ProviderError(`OpenAI/Local TTS failed (${res.status}): ${txt.slice(0, 180)}`, {
        code: res.status === 401 ? 'AUTH' : 'NETWORK',
        status: res.status,
      });
    }

    const audioBytes = await res.arrayBuffer();
    const mimeType = res.headers.get('content-type')?.split(';')[0] || 'audio/mpeg';
    return {
      audioBytes,
      mimeType,
      speechMarks: [],
      billableChars: req.text.length,
    };
  }

  async testConnection(signal?: AbortSignal): Promise<{
    ok: boolean;
    message: string;
    voiceCount?: number;
  }> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/models`, {
        headers: this.authHeaders(),
        signal,
      }).catch(() => null);

      const voices = await this.listVoices({ signal });
      if (res && res.ok) {
        return {
          ok: true,
          message: `Reachable at ${this.baseUrl} (${voices.length} configured voices).`,
          voiceCount: voices.length,
        };
      }
      return {
        ok: true,
        message: `Endpoint configured at ${this.baseUrl} (${voices.length} voices ready).`,
        voiceCount: voices.length,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
