import { describe, expect, it, vi } from 'vitest';
import { buildChunkCacheKey, MemoryAudioCache } from '../../src/background/cache';
import { ChunkPrefetcher } from '../../src/background/prefetch';
import type { TTSProvider } from '../../src/providers/types';
import type { SpeechChunk } from '../../src/shared/types';

function makeChunks(n: number): SpeechChunk[] {
  return Array.from({ length: n }, (_, i) => ({
    chunkIndex: i,
    blockId: `blk-${i}`,
    sentenceStartIndex: 0,
    sentenceEndIndex: 0,
    blockCharOffset: 0,
    text: `Chunk number ${i} spoken text.`,
  }));
}

describe('MemoryAudioCache & ChunkPrefetcher', () => {
  it('evicts least-recently-used entries when maxEntries is exceeded', async () => {
    const cache = new MemoryAudioCache(1024 * 1024, 2);
    const buf = new Uint8Array([1, 2, 3, 4]).buffer;

    await cache.set({ key: 'k1', audioBytes: buf, mimeType: 'audio/mpeg', speechMarks: [], billableChars: 4 });
    await cache.set({ key: 'k2', audioBytes: buf, mimeType: 'audio/mpeg', speechMarks: [], billableChars: 4 });
    expect(await cache.get('k1')).not.toBeNull();
    await cache.set({ key: 'k3', audioBytes: buf, mimeType: 'audio/mpeg', speechMarks: [], billableChars: 4 });

    expect(await cache.get('k1')).not.toBeNull();
    expect(await cache.get('k2')).toBeNull();
    expect(await cache.get('k3')).not.toBeNull();
  });

  it('produces distinct SHA-256 keys when model or voice changes', async () => {
    const k1 = await buildChunkCacheKey({
      provider: 'speechify',
      model: 'simba-3.5',
      voiceId: 'harper_32',
      text: 'Hello',
    });
    const k2 = await buildChunkCacheKey({
      provider: 'speechify',
      model: 'simba-3.2',
      voiceId: 'harper_32',
      text: 'Hello',
    });
    expect(k1).not.toBe(k2);
  });

  it('prefetches lookahead chunks, serves replays from cache at 0 billed chars, and aborts on reset()', async () => {
    const cache = new MemoryAudioCache();
    const prefetcher = new ChunkPrefetcher(cache, 2);
    const chunks = makeChunks(5);

    let abortedCount = 0;
    let resolveInflightEntered: (() => void) | null = null;
    const inflightEntered = new Promise<void>((r) => {
      resolveInflightEntered = r;
    });

    const synthesize = vi.fn<TTSProvider['synthesize']>(async (req) => {
      if (req.text.includes('Chunk number 3')) {
        resolveInflightEntered?.();
        req.signal?.addEventListener('abort', () => {
          abortedCount++;
        });
        await new Promise((r) => setTimeout(r, 80));
      } else {
        await new Promise((r) => setTimeout(r, 10));
      }
      return {
        audioBytes: new Uint8Array([9, 8, 7]).buffer,
        mimeType: 'audio/mpeg',
        speechMarks: [],
        billableChars: req.text.length,
      };
    });

    const mockProvider: TTSProvider = {
      id: 'speechify',
      displayName: 'Mock',
      supportsWordMarks: true,
      listVoices: async () => [],
      synthesize,
      testConnection: async () => ({ ok: true, message: 'ok' }),
    };

    const ctx = { provider: mockProvider, model: 'simba-3.5', voiceId: 'harper_32' };
    const first = await prefetcher.getChunk(chunks, 0, ctx);
    expect(first.fromCache).toBe(false);
    expect(first.result.billableChars).toBe(chunks[0].text.length);

    await new Promise((r) => setTimeout(r, 50));
    expect(synthesize).toHaveBeenCalledTimes(3); // chunks 0, 1, 2

    // Replay chunk 0 from cache -> 0 billed chars
    const replay = await prefetcher.getChunk(chunks, 0, ctx);
    expect(replay.fromCache).toBe(true);
    expect(replay.result.billableChars).toBe(0);
    expect(synthesize).toHaveBeenCalledTimes(3);

    // Start chunk 3, wait until synthesize() is active, then reset() -> aborts in-flight signal
    const p3 = prefetcher.getChunk(chunks, 3, ctx).catch(() => {});
    await inflightEntered;
    prefetcher.reset();
    await p3;
    expect(abortedCount).toBe(1);

    // Pre-network abort (reset immediately before hash finishes) skips synthesize() completely
    const callsBefore = synthesize.mock.calls.length;
    const p4 = prefetcher.getChunk(chunks, 4, ctx).catch(() => {});
    prefetcher.reset();
    await p4;
    expect(synthesize).toHaveBeenCalledTimes(callsBefore);
  });
});
