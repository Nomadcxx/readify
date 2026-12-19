import { base64ToArrayBuffer } from '../shared/hash';
import type { SpeechifyProviderSettings, VoiceInfo, VoiceModelInfo, WordMark } from '../shared/types';
import { ProviderError, type SynthesisRequest, type SynthesisResult, type TTSProvider } from './types';

interface RawSpeechifyModel {
  name: string;
  languages?: Array<{ locale?: string; preview_audio?: string }>;
}

interface RawSpeechifyVoice {
  id: string;
  type?: 'shared' | 'personal';
  display_name?: string;
  gender?: string;
  locale?: string;
  preview_audio?: string;
  avatar_image?: string;
  tags?: string[];
  staff_pick_rank?: number;
  models?: RawSpeechifyModel[];
}

interface RawVoicesPage {
  voices?: RawSpeechifyVoice[];
  next_cursor?: string | null;
  has_more?: boolean;
}

export interface RawSpeechMarkNode {
  type?: string;
  start?: number;
  end?: number;
  start_time?: number;
  end_time?: number;
  value?: string;
  chunks?: RawSpeechMarkNode[];
  nested_chunks?: RawSpeechMarkNode[];
}

interface RawSpeechResponse {
  audio_data?: string;
  audio_format?: string;
  speech_marks?: RawSpeechMarkNode | RawSpeechMarkNode[];
  billable_characters_count?: number;
}

export const SPEECHIFY_MODEL_LABELS: Record<string, string> = {
  'simba-3.5': 'Simba 3.5 (48 langs)',
  'simba-3.2': 'Simba 3.2 (Expressive EN)',
  'simba-3.0': 'Simba 3.0 (Legacy)',
};

/**
 * Recursively collects leaf word-level WordMarks from Speechify's speech_marks
 * tree (handles single-sentence, multi-sentence nested chunks, and flat arrays).
 */
export function parseSpeechifySpeechMarks(
  raw: RawSpeechMarkNode | RawSpeechMarkNode[] | undefined
): WordMark[] {
  if (!raw) return [];
  const marks: WordMark[] = [];

  const visit = (node: RawSpeechMarkNode): void => {
    const children = node.chunks ?? node.nested_chunks;
    if (node.type === 'word' || (!children?.length && typeof node.value === 'string')) {
      if (
        typeof node.start === 'number' &&
        typeof node.end === 'number' &&
        typeof node.start_time === 'number' &&
        typeof node.end_time === 'number'
      ) {
        marks.push({
          start: node.start,
          end: node.end,
          startTimeMs: node.start_time,
          endTimeMs: node.end_time,
          value: node.value ?? '',
        });
      }
      return;
    }
    if (Array.isArray(children)) {
      for (const child of children) {
        visit(child);
      }
    }
  };

  if (Array.isArray(raw)) {
    for (const item of raw) visit(item);
  } else {
    visit(raw);
  }

  marks.sort((a, b) => a.startTimeMs - b.startTimeMs || a.start - b.start);
  return marks;
}

/**
 * Parses SSE payload from POST /v1/audio/stream/with-timestamps into
 * concatenated MP3 bytes + flat WordMark[].
 */
export function parseSpeechifyTimestampSSE(sseText: string): {
  audioBytes: ArrayBuffer;
  speechMarks: WordMark[];
} {
  const audioChunks: Uint8Array[] = [];
  const marks: WordMark[] = [];
  let totalBytes = 0;

  for (const rawLine of sseText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr || jsonStr === '[DONE]') continue;
    try {
      const evt = JSON.parse(jsonStr) as {
        type?: string;
        audio?: string | null;
        speech_marks?: RawSpeechMarkNode[];
      };
      if (evt.audio) {
        const bytes = new Uint8Array(base64ToArrayBuffer(evt.audio));
        audioChunks.push(bytes);
        totalBytes += bytes.byteLength;
      }
      if (Array.isArray(evt.speech_marks)) {
        marks.push(...parseSpeechifySpeechMarks(evt.speech_marks));
      }
    } catch {
      // Ignore malformed SSE keepalive/comment frames
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of audioChunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  marks.sort((a, b) => a.startTimeMs - b.startTimeMs || a.start - b.start);
  return { audioBytes: merged.buffer, speechMarks: marks };
}

function normalizeGender(g?: string): VoiceInfo['gender'] {
  if (!g) return undefined;
  const lower = g.toLowerCase();
  if (lower === 'male' || lower === 'female') return lower;
  return 'neutral';
}

function mapVoice(raw: RawSpeechifyVoice): VoiceInfo {
  const models: VoiceModelInfo[] = (raw.models ?? []).map((m) => ({
    id: m.name,
    label: SPEECHIFY_MODEL_LABELS[m.name] ?? m.name,
    locales: (m.languages ?? []).map((l) => l.locale).filter((x): x is string => Boolean(x)),
  }));

  if (models.length === 0) {
    models.push({ id: 'simba-3.5', label: SPEECHIFY_MODEL_LABELS['simba-3.5'] });
  }

  const previewUrl =
    raw.preview_audio ||
    raw.models?.flatMap((m) => m.languages ?? []).find((l) => l.preview_audio)?.preview_audio;

  return {
    id: raw.id,
    provider: 'speechify',
    name: raw.display_name || raw.id,
    locale: raw.locale || 'en-US',
    gender: normalizeGender(raw.gender),
    type: raw.type === 'personal' ? 'personal' : 'shared',
    avatarUrl: raw.avatar_image || undefined,
    previewAudioUrl: previewUrl || undefined,
    staffPickRank: typeof raw.staff_pick_rank === 'number' ? raw.staff_pick_rank : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    models,
  };
}

function classifyHttpError(status: number, bodyText: string): ProviderError {
  const snippet = bodyText.slice(0, 240);
  if (status === 401 || status === 403) {
    return new ProviderError(`Speechify AI authentication failed (${status}). Check your API key.`, {
      code: 'AUTH',
      status,
      retryable: false,
    });
  }
  if (status === 402) {
    return new ProviderError(`Speechify AI quota/billing error (${status}): ${snippet}`, {
      code: 'QUOTA',
      status,
      retryable: false,
    });
  }
  if (status === 429) {
    return new ProviderError(`Speechify AI rate limit exceeded (429). Retrying shortly.`, {
      code: 'RATE_LIMIT',
      status,
      retryable: true,
    });
  }
  if (status >= 500) {
    return new ProviderError(`Speechify AI server error (${status}): ${snippet}`, {
      code: 'NETWORK',
      status,
      retryable: true,
    });
  }
  return new ProviderError(`Speechify AI request failed (${status}): ${snippet}`, {
    code: 'BAD_REQUEST',
    status,
    retryable: false,
  });
}

export class SpeechifyAIProvider implements TTSProvider {
  readonly id = 'speechify' as const;
  readonly displayName = 'Speechify AI';
  readonly supportsWordMarks = true;

  private readonly settings: SpeechifyProviderSettings;
  private readonly fetchImpl: typeof fetch;

  constructor(settings: SpeechifyProviderSettings, fetchImpl: typeof fetch = (i, n) => globalThis.fetch(i, n)) {
    this.settings = settings;
    this.fetchImpl = fetchImpl;
  }

  private get baseUrl(): string {
    return (this.settings.baseUrl || 'https://api.speechify.ai').replace(/\/+$/, '');
  }

  private requireKey(): string {
    const key = this.settings.apiKey.trim();
    if (!key) {
      throw new ProviderError(
        'Speechify AI API key is not configured. Open Extension Options to add your key.',
        { code: 'AUTH', retryable: false }
      );
    }
    return key;
  }

  async listVoices(opts?: { signal?: AbortSignal }): Promise<VoiceInfo[]> {
    const key = this.requireKey();
    const collected: VoiceInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;

    // Cursor-paginate up to 40 pages (2,000+ voices safety ceiling)
    for (let page = 0; page < 40; page++) {
      const url = cursor
        ? `${this.baseUrl}/v1/voices?cursor=${encodeURIComponent(cursor)}`
        : `${this.baseUrl}/v1/voices`;

      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
        },
        signal: opts?.signal,
      });

      if (!res.ok) {
        throw classifyHttpError(res.status, await res.text().catch(() => ''));
      }

      const data = (await res.json()) as RawVoicesPage | RawSpeechifyVoice[];
      const batch = Array.isArray(data) ? data : data.voices ?? [];
      for (const raw of batch) {
        if (!raw?.id || seen.has(raw.id)) continue;
        seen.add(raw.id);
        collected.push(mapVoice(raw));
      }

      if (Array.isArray(data) || !data.has_more || !data.next_cursor) {
        break;
      }
      cursor = data.next_cursor;
    }

    // Sort: personal clones first, then staff picks by rank, then alphabetical
    collected.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'personal' ? -1 : 1;
      const ra = a.staffPickRank ?? Number.MAX_SAFE_INTEGER;
      const rb = b.staffPickRank ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });

    return collected;
  }

  async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
    const key = this.requireKey();
    const model = req.model || this.settings.model || 'simba-3.5';
    const voiceId = req.voiceId || this.settings.voiceId || 'harper_32';
    const language = req.language !== undefined ? req.language : this.settings.language;

    const payload: Record<string, unknown> = {
      input: req.text,
      voice_id: voiceId,
      model,
      audio_format: 'mp3',
      options: {
        text_normalization: req.textNormalization ?? this.settings.textNormalization,
        loudness_normalization: req.loudnessNormalization ?? this.settings.loudnessNormalization,
      },
    };
    if (language && language.trim()) {
      payload.language = language.trim();
    }

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/v1/audio/speech`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          signal: req.signal,
        });

        if (!res.ok) {
          const err = classifyHttpError(res.status, await res.text().catch(() => ''));
          if (err.retryable && attempt === 0 && !req.signal?.aborted) {
            await new Promise((r) => setTimeout(r, 650));
            lastError = err;
            continue;
          }
          throw err;
        }

        const data = (await res.json()) as RawSpeechResponse;
        if (!data.audio_data) {
          throw new ProviderError('Speechify AI returned empty audio_data.', {
            code: 'UNKNOWN',
            retryable: false,
          });
        }

        const audioBytes = base64ToArrayBuffer(data.audio_data);
        const speechMarks = parseSpeechifySpeechMarks(data.speech_marks);
        const billableChars =
          typeof data.billable_characters_count === 'number'
            ? data.billable_characters_count
            : req.text.length;

        const mimeType =
          data.audio_format === 'ogg'
            ? 'audio/ogg'
            : data.audio_format === 'wav'
              ? 'audio/wav'
              : 'audio/mpeg';

        return {
          audioBytes,
          mimeType,
          speechMarks,
          billableChars,
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        lastError = err;
        if (err instanceof ProviderError && !err.retryable) throw err;
        if (attempt === 0 && !req.signal?.aborted) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        throw err instanceof ProviderError
          ? err
          : new ProviderError(`Speechify AI network error: ${String(err)}`, {
              code: 'NETWORK',
              retryable: true,
            });
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async testConnection(signal?: AbortSignal): Promise<{
    ok: boolean;
    message: string;
    voiceCount?: number;
  }> {
    try {
      const key = this.requireKey();
      const res = await this.fetchImpl(`${this.baseUrl}/v1/voices`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
        },
        signal,
      });
      if (!res.ok) {
        const err = classifyHttpError(res.status, await res.text().catch(() => ''));
        return { ok: false, message: err.message };
      }
      const data = (await res.json()) as RawVoicesPage | RawSpeechifyVoice[];
      const count = Array.isArray(data) ? data.length : (data.voices?.length ?? 0);
      const more = !Array.isArray(data) && data.has_more ? '+' : '';
      return {
        ok: true,
        message: `Connected to Speechify AI (${count}${more} voices available).`,
        voiceCount: count,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
