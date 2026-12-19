import type { ReadingBlockMeta, SentenceSpan, SpeechChunk } from '../../shared/types';

export interface SegmenterOptions {
  locale?: string;
  /** Keep first chunk short for crisp time-to-first-audio */
  firstChunkMaxChars?: number;
  /** Target max chars for subsequent chunks */
  chunkMaxChars?: number;
}

function createSentenceSegmenter(locale?: string): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
    return null;
  }
  try {
    return new Intl.Segmenter(locale || undefined, { granularity: 'sentence' });
  } catch {
    try {
      return new Intl.Segmenter(undefined, { granularity: 'sentence' });
    } catch {
      return null;
    }
  }
}

export function splitIntoSentences(text: string, locale?: string): SentenceSpan[] {
  if (!text.trim()) return [];
  const spans: SentenceSpan[] = [];
  const segmenter = createSentenceSegmenter(locale);

  if (segmenter) {
    let idx = 0;
    for (const seg of segmenter.segment(text)) {
      const raw = seg.segment;
      const leadingWs = raw.match(/^\s*/)?.[0].length ?? 0;
      const trailingWs = raw.match(/\s*$/)?.[0].length ?? 0;
      const start = seg.index + leadingWs;
      const end = seg.index + raw.length - trailingWs;
      if (end > start) {
        spans.push({
          index: idx++,
          start,
          end,
          text: text.slice(start, end),
        });
      }
    }
    if (spans.length > 0) return spans;
  }

  // Regex fallback if Intl.Segmenter is absent
  const rx = /[^.!?\n]+(?:[.!?]+|$)/g;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = rx.exec(text)) !== null) {
    const raw = m[0];
    const leadingWs = raw.match(/^\s*/)?.[0].length ?? 0;
    const trailingWs = raw.match(/\s*$/)?.[0].length ?? 0;
    const start = m.index + leadingWs;
    const end = m.index + raw.length - trailingWs;
    if (end > start) {
      spans.push({
        index: idx++,
        start,
        end,
        text: text.slice(start, end),
      });
    }
  }

  return spans;
}

/**
 * Splits overly long individual sentences safely on clause/word boundaries so
 * no single chunk ever exceeds provider caps.
 */
function splitLongSpan(
  blockId: string,
  spokenText: string,
  sentence: SentenceSpan,
  maxChars: number,
  pageNumber?: number
): Array<Omit<SpeechChunk, 'chunkIndex'>> {
  const result: Array<Omit<SpeechChunk, 'chunkIndex'>> = [];
  let cursor = sentence.start;

  while (cursor < sentence.end) {
    let sliceEnd = Math.min(cursor + maxChars, sentence.end);
    if (sliceEnd < sentence.end) {
      const sub = spokenText.slice(cursor, sliceEnd);
      const lastBreak = Math.max(
        sub.lastIndexOf('; '),
        sub.lastIndexOf(', '),
        sub.lastIndexOf(' ')
      );
      if (lastBreak > maxChars * 0.4) {
        sliceEnd = cursor + lastBreak + 1;
      }
    }
    const piece = spokenText.slice(cursor, sliceEnd).trim();
    if (piece.length > 0) {
      const leadShift = spokenText.slice(cursor, sliceEnd).search(/\S/);
      const adjustedStart = cursor + (leadShift > 0 ? leadShift : 0);
      result.push({
        blockId,
        sentenceStartIndex: sentence.index,
        sentenceEndIndex: sentence.index,
        blockCharOffset: adjustedStart,
        text: piece,
        pageNumber,
      });
    }
    cursor = sliceEnd;
  }

  return result;
}

/**
 * Groups sentences inside each ReadingBlock into prosody-friendly SpeechChunks.
 * Never merges across different DOM blocks so every chunk has an exact
 * blockId + blockCharOffset for lossless word highlighting.
 */
export function buildSpeechChunks(
  blocks: ReadingBlockMeta[],
  opts: SegmenterOptions = {}
): SpeechChunk[] {
  const firstMax = opts.firstChunkMaxChars ?? 240;
  const normalMax = opts.chunkMaxChars ?? 620;
  const chunks: SpeechChunk[] = [];

  for (const block of blocks) {
    if (!block.spokenText.trim() || block.sentences.length === 0) continue;

    let groupStartSent = -1;
    let groupEndSent = -1;
    let groupStartOffset = 0;
    let groupEndOffset = 0;

    const flushGroup = () => {
      if (groupStartSent === -1) return;
      const text = block.spokenText.slice(groupStartOffset, groupEndOffset).trim();
      if (text.length > 0) {
        chunks.push({
          chunkIndex: chunks.length,
          blockId: block.id,
          sentenceStartIndex: groupStartSent,
          sentenceEndIndex: groupEndSent,
          blockCharOffset: groupStartOffset,
          text,
          pageNumber: block.pageNumber,
        });
      }
      groupStartSent = -1;
      groupEndSent = -1;
    };

    for (const sent of block.sentences) {
      const maxForCurrent = chunks.length === 0 ? firstMax : normalMax;

      if (sent.text.length > maxForCurrent) {
        flushGroup();
        const pieces = splitLongSpan(
          block.id,
          block.spokenText,
          sent,
          maxForCurrent,
          block.pageNumber
        );
        for (const p of pieces) {
          chunks.push({ ...p, chunkIndex: chunks.length });
        }
        continue;
      }

      if (groupStartSent === -1) {
        groupStartSent = sent.index;
        groupEndSent = sent.index;
        groupStartOffset = sent.start;
        groupEndOffset = sent.end;
      } else {
        const candidateLen = sent.end - groupStartOffset;
        if (candidateLen > maxForCurrent) {
          flushGroup();
          groupStartSent = sent.index;
          groupEndSent = sent.index;
          groupStartOffset = sent.start;
          groupEndOffset = sent.end;
        } else {
          groupEndSent = sent.index;
          groupEndOffset = sent.end;
        }
      }
    }

    flushGroup();
  }

  return chunks;
}
