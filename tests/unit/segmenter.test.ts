import { describe, expect, it } from 'vitest';
import {
  buildSpeechChunks,
  splitIntoSentences,
} from '../../src/content/extractor/segmenter';
import type { ReadingBlockMeta } from '../../src/shared/types';

describe('segmenter', () => {
  it('splits multi-sentence paragraphs with accurate offsets', () => {
    const text = 'First sentence here. Second sentence follows! Is there a third?';
    const sentences = splitIntoSentences(text, 'en-US');
    expect(sentences.length).toBe(3);
    for (const s of sentences) {
      expect(text.slice(s.start, s.end)).toBe(s.text);
    }
  });

  it('caps the first chunk shorter for fast TTFA and preserves blockCharOffset', () => {
    const s1 = 'A'.repeat(120) + '.';
    const s2 = 'B'.repeat(150) + '.';
    const s3 = 'C'.repeat(150) + '.';
    const spokenText = `${s1} ${s2} ${s3}`;
    const sentences = splitIntoSentences(spokenText, 'en-US');

    const block: ReadingBlockMeta = {
      id: 'blk-0',
      spokenText,
      sentences,
    };

    const chunks = buildSpeechChunks([block], {
      firstChunkMaxChars: 200,
      chunkMaxChars: 400,
    });

    expect(chunks.length).toBe(2);
    expect(chunks[0].text).toBe(s1);
    expect(chunks[0].blockCharOffset).toBe(0);
    expect(chunks[1].text).toBe(`${s2} ${s3}`);
    expect(spokenText.slice(chunks[1].blockCharOffset, chunks[1].blockCharOffset + chunks[1].text.length)).toBe(
      chunks[1].text
    );
  });

  it('splits overly long sentences cleanly without dropping characters', () => {
    const longText = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ') + '.';
    const sentences = splitIntoSentences(longText, 'en-US');
    const chunks = buildSpeechChunks(
      [{ id: 'blk-long', spokenText: longText, sentences }],
      { firstChunkMaxChars: 80, chunkMaxChars: 80 }
    );

    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(80);
      expect(longText.slice(c.blockCharOffset, c.blockCharOffset + c.text.length)).toBe(c.text);
    }
  });
});
