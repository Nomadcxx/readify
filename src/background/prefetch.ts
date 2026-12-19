import type { SpeechChunk } from '../shared/types';
import type { SynthesisResult, TTSProvider } from '../providers/types';
import { type AudioChunkCache, buildChunkCacheKey } from './cache';

export interface ResolvedChunkAudio {
  chunkIndex: number;
  result: SynthesisResult;
  fromCache: boolean;
}

export interface PrefetchContext {
  provider: TTSProvider;
  model: string;
  voiceId: string;
  language?: string;
  textNormalization?: boolean;
  loudnessNormalization?: boolean;
}

/**
 * Manages cancellable lookahead synthesis (chunks N+1, N+2) with in-flight
 * deduplication and IndexedDB cache hits so transitions are gapless and
 * switching voices mid-article cancels stale requests immediately.
 */
export class ChunkPrefetcher {
  private readonly cache: AudioChunkCache;
  private readonly lookahead: number;
  private generation = 0;
  private controllers = new Map<number, AbortController>();
  private inflight = new Map<number, Promise<ResolvedChunkAudio>>();

  constructor(cache: AudioChunkCache, lookahead = 2) {
    this.cache = cache;
    this.lookahead = lookahead;
  }

  /** Cancel all pending syntheses (call on stop, seek, or voice/model hot-swap). */
  reset(): void {
    this.generation++;
    for (const ctrl of this.controllers.values()) {
      ctrl.abort();
    }
    this.controllers.clear();
    this.inflight.clear();
  }

  /** Ensure chunk `index` is synthesized (or retrieved from cache) and kick off lookahead. */
  async getChunk(
    chunks: SpeechChunk[],
    index: number,
    ctx: PrefetchContext
  ): Promise<ResolvedChunkAudio> {
    const chunk = chunks[index];
    if (!chunk) {
      throw new Error(`Chunk index ${index} out of bounds (total=${chunks.length})`);
    }
    const resolved = await this.fetchOrCache(chunk, ctx);
    this.scheduleLookahead(chunks, index, ctx);
    return resolved;
  }

  scheduleLookahead(chunks: SpeechChunk[], currentIndex: number, ctx: PrefetchContext): void {
    for (let offset = 1; offset <= this.lookahead; offset++) {
      const nextIdx = currentIndex + offset;
      const nextChunk = chunks[nextIdx];
      if (!nextChunk) break;
      if (this.inflight.has(nextIdx)) continue;
      void this.fetchOrCache(nextChunk, ctx).catch(() => {});
    }
  }

  private fetchOrCache(chunk: SpeechChunk, ctx: PrefetchContext): Promise<ResolvedChunkAudio> {
    const existing = this.inflight.get(chunk.chunkIndex);
    if (existing) return existing;

    const myGen = this.generation;
    const controller = new AbortController();
    this.controllers.set(chunk.chunkIndex, controller);

    const task = (async (): Promise<ResolvedChunkAudio> => {
      const cacheKey = await buildChunkCacheKey({
        provider: ctx.provider.id,
        model: ctx.model,
        voiceId: ctx.voiceId,
        language: ctx.language,
        textNormalization: ctx.textNormalization,
        loudnessNormalization: ctx.loudnessNormalization,
        text: chunk.text,
      });

      if (controller.signal.aborted || myGen !== this.generation) {
        throw new DOMException('Synthesis aborted before cache check', 'AbortError');
      }

      const cached = await this.cache.get(cacheKey);
      if (cached) {
        return {
          chunkIndex: chunk.chunkIndex,
          fromCache: true,
          result: {
            audioBytes: cached.audioBytes,
            mimeType: cached.mimeType,
            speechMarks: cached.speechMarks,
            billableChars: 0,
          },
        };
      }

      if (controller.signal.aborted || myGen !== this.generation) {
        throw new DOMException('Synthesis aborted before network request', 'AbortError');
      }

      const result = await ctx.provider.synthesize({
        text: chunk.text,
        voiceId: ctx.voiceId,
        model: ctx.model,
        language: ctx.language,
        textNormalization: ctx.textNormalization,
        loudnessNormalization: ctx.loudnessNormalization,
        signal: controller.signal,
      });

      if (myGen === this.generation && !controller.signal.aborted) {
        await this.cache.set({
          key: cacheKey,
          audioBytes: result.audioBytes,
          mimeType: result.mimeType,
          speechMarks: result.speechMarks,
          billableChars: result.billableChars,
        });
      }

      return {
        chunkIndex: chunk.chunkIndex,
        fromCache: false,
        result,
      };
    })().finally(() => {
      if (this.controllers.get(chunk.chunkIndex) === controller) {
        this.controllers.delete(chunk.chunkIndex);
      }
      if (this.inflight.get(chunk.chunkIndex) === task) {
        this.inflight.delete(chunk.chunkIndex);
      }
    });

    this.inflight.set(chunk.chunkIndex, task);
    return task;
  }
}
