import type { ProviderId, VoiceInfo, WordMark } from '../shared/types';

export interface SynthesisRequest {
  text: string;
  voiceId: string;
  model: string;
  language?: string;
  textNormalization?: boolean;
  loudnessNormalization?: boolean;
  signal?: AbortSignal;
}

export interface SynthesisResult {
  audioBytes: ArrayBuffer;
  mimeType: string;
  speechMarks: WordMark[];
  billableChars: number;
}

export class ProviderError extends Error {
  readonly code: 'AUTH' | 'QUOTA' | 'RATE_LIMIT' | 'NETWORK' | 'BAD_REQUEST' | 'UNKNOWN';
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    opts: {
      code: ProviderError['code'];
      status?: number;
      retryable?: boolean;
    }
  ) {
    super(message);
    this.name = 'ProviderError';
    this.code = opts.code;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

export interface TTSProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly supportsWordMarks: boolean;
  readonly isLocalWebSpeech?: boolean;

  listVoices(opts?: { signal?: AbortSignal }): Promise<VoiceInfo[]>;
  synthesize(req: SynthesisRequest): Promise<SynthesisResult>;
  testConnection(signal?: AbortSignal): Promise<{
    ok: boolean;
    message: string;
    voiceCount?: number;
  }>;
}
