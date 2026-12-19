import { describe, expect, it } from 'vitest';
import { findActiveWordMark } from '../../src/offscreen/sync';
import type { WordMark } from '../../src/shared/types';

const MARKS: WordMark[] = [
  { start: 0, end: 5, startTimeMs: 120, endTimeMs: 420, value: 'Hello' },
  { start: 6, end: 11, startTimeMs: 450, endTimeMs: 780, value: 'world' },
  { start: 12, end: 16, startTimeMs: 800, endTimeMs: 1200, value: 'now.' },
];

describe('findActiveWordMark', () => {
  it('returns null for empty marks', () => {
    expect(findActiveWordMark([], 500)).toBeNull();
  });

  it('returns the first mark during initial leading silence', () => {
    expect(findActiveWordMark(MARKS, 0)?.value).toBe('Hello');
    expect(findActiveWordMark(MARKS, 119)?.value).toBe('Hello');
  });

  it('returns exact word inside each timestamp window', () => {
    expect(findActiveWordMark(MARKS, 120)?.value).toBe('Hello');
    expect(findActiveWordMark(MARKS, 500)?.value).toBe('world');
    expect(findActiveWordMark(MARKS, 950)?.value).toBe('now.');
  });

  it('holds the preceding word during brief inter-word gaps without flickering', () => {
    expect(findActiveWordMark(MARKS, 435)?.value).toBe('Hello');
    expect(findActiveWordMark(MARKS, 790)?.value).toBe('world');
  });

  it('returns the final word after end of speech', () => {
    expect(findActiveWordMark(MARKS, 2500)?.value).toBe('now.');
  });
});
