import type { WordMark } from '../shared/types';

/**
 * Binary-searches sorted WordMark[] for the active word at `timeMs`.
 * - Before first word (leading silence): returns marks[0] so the sentence highlights immediately.
 * - Inside a word [startTimeMs, endTimeMs): returns that word.
 * - Between two words (inter-word gap): returns the preceding word to prevent highlight flicker.
 * - Past the last word: returns the last word.
 */
export function findActiveWordMark(marks: WordMark[], timeMs: number): WordMark | null {
  if (marks.length === 0) return null;
  if (timeMs < marks[0].startTimeMs) {
    return marks[0];
  }
  const last = marks[marks.length - 1];
  if (timeMs >= last.startTimeMs) {
    return last;
  }

  let lo = 0;
  let hi = marks.length - 1;
  let best = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const m = marks[mid];
    if (timeMs >= m.startTimeMs && timeMs < m.endTimeMs) {
      return m;
    }
    if (m.startTimeMs <= timeMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return marks[best] ?? marks[0];
}
