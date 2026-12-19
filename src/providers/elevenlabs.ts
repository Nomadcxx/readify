import { base64ToArrayBuffer } from '../shared/hash';
import type { ElevenLabsProviderSettings, VoiceInfo, WordMark } from '../shared/types';
import { ProviderError, type SynthesisRequest, type SynthesisResult, type TTSProvider } from './types';

interface RawElevenLabsVoice {
  voice_id: string;
  name: string;
  category?: string;
  preview_url?: string;
  labels?: Record<string, string>;
}

interface RawElevenLabsAlignment {
  characters?: string[];
  character_start_times_seconds?: number[];
  character_end_times_seconds?: number[];
}

interface RawElevenLabsTimestampResponse {
  audio_base64?: string;
  alignment?: RawElevenLabsAlignment;
  normalized_alignment?: RawElevenLabsAlignment;
}

const ELEVENLABS_MODELS = [
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2' },
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 (Low Latency)' },
  { id: 'eleven_turbo_v2_5', label: 'Turbo v2.5' },
];

/**
 * Converts ElevenLabs per-character alignment arrays into word-level WordMark[].
 */
export function alignmentToWordMarks(
  alignment: RawElevenLabsAlignment | undefined
): WordMark[] {
  if (!alignment?.characters?.length) return [];
  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds ?? [];
  const ends = alignment.character_end_times_seconds ?? [];
  const marks: WordMark[] = [];

  let wordStart = -1;
  let wordChars = '';
  let wordStartSec = 0;
  let wordEndSec = 0;

  const flush = (endIdx: number) => {
    if (wordStart !== -1 && wordChars.length > 0) {
      marks.push({
        start: wordStart,
        end: endIdx,
        startTimeMs: Math.round(wordStartSec * 1000),
        endTimeMs: Math.round(wordEndSec * 1000),
        value: wordChars,
      });
    }
    wordStart = -1;
    wordChars = '';
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/\s/.test(ch)) {
      flush(i);
    } else {
      if (wordStart === -1) {
        wordStart = i;
        wordStartSec = starts[i] ?? wordEndSec;
      }
      wordChars += ch;
      wordEndSec = ends[i] ?? wordStartSec;
    }
  }
  flush(chars.length);
  return marks;
}

export class ElevenLabsProvider implements TTSProvider {
  readonly id = 'elevenlabs' as const;
  readonly displayName = 'ElevenLabs';
  readonly supportsWordMarks = true;

  private readonly settings: ElevenLabsProviderSettings;
  private readonly fetchImpl: typeof fetch;

  constructor(settings: ElevenLabsProviderSettings, fetchImpl: typeof fetch = (i, n) => globalThis.fetch(i, n)) {
    this.settings = settings;
    this.fetchImpl = fetchImpl;
  }

  private requireKey(): string {
    const key = this.settings.apiKey.trim();
    if (!key) {
      throw new ProviderError('ElevenLabs API key is not configured.', {
        code: 'AUTH',
        retryable: false,
      });
    }
    return key;
  }

  async listVoices(opts?: { signal?: AbortSignal }): Promise<VoiceInfo[]> {
    const key = this.requireKey();
    const res = await this.fetchImpl('https://api.elevenlabs.io/v1/voices', {
      headers: { 'xi-api-key': key, Accept: 'application/json' },
      signal: opts?.signal,
    });
    if (!res.ok) {
      throw new ProviderError(`ElevenLabs voices failed (${res.status})`, {
        code: res.status === 401 ? 'AUTH' : 'NETWORK',
        status: res.status,
      });
    }
    const data = (await res.json()) as { voices?: RawElevenLabsVoice[] };
    return (data.voices ?? []).map((v) => ({
      id: v.voice_id,
      provider: 'elevenlabs',
      name: v.name,
      locale: v.labels?.accent || 'en-US',
      gender:
        v.labels?.gender === 'male' || v.labels?.gender === 'female'
          ? v.labels.gender
          : undefined,
      type: v.category === 'cloned' || v.category === 'generated' ? 'personal' : 'shared',
      previewAudioUrl: v.preview_url,
      tags: Object.values(v.labels ?? {}).filter(Boolean),
      models: ELEVENLABS_MODELS,
    }));
  }

  async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
    const key = this.requireKey();
    const voiceId = req.voiceId || this.settings.voiceId;
    const model = req.model || this.settings.model || 'eleven_multilingual_v2';

    const res = await this.fetchImpl(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': key,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          text: req.text,
          model_id: model,
        }),
        signal: req.signal,
      }
    );

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new ProviderError(`ElevenLabs synthesis failed (${res.status}): ${txt.slice(0, 180)}`, {
        code: res.status === 401 ? 'AUTH' : res.status === 429 ? 'RATE_LIMIT' : 'NETWORK',
        status: res.status,
        retryable: res.status === 429 || res.status >= 500,
      });
    }

    const data = (await res.json()) as RawElevenLabsTimestampResponse;
    if (!data.audio_base64) {
      throw new ProviderError('ElevenLabs returned empty audio_base64.', {
        code: 'UNKNOWN',
      });
    }

    return {
      audioBytes: base64ToArrayBuffer(data.audio_base64),
      mimeType: 'audio/mpeg',
      speechMarks: alignmentToWordMarks(data.alignment ?? data.normalized_alignment),
      billableChars: req.text.length,
    };
  }

  async testConnection(signal?: AbortSignal): Promise<{
    ok: boolean;
    message: string;
    voiceCount?: number;
  }> {
    try {
      const voices = await this.listVoices({ signal });
      return {
        ok: true,
        message: `Connected to ElevenLabs (${voices.length} voices).`,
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
