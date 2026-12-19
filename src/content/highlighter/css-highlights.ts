import type { HighlightSettings } from '../../shared/types';

const STYLE_TAG_ID = 'sai-reader-highlight-styles';
const SENTENCE_LIGHT = 'sai-sentence-light';
const WORD_LIGHT = 'sai-word-light';
const SENTENCE_DARK = 'sai-sentence-dark';
const WORD_DARK = 'sai-word-dark';

const ALL_NAMES = [SENTENCE_LIGHT, WORD_LIGHT, SENTENCE_DARK, WORD_DARK] as const;

export function supportsCssHighlights(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    typeof (globalThis as { Highlight?: unknown }).Highlight === 'function'
  );
}

/**
 * Walks up ancestors to determine whether the text sits on a dark or light backdrop
 * so highlight washes maintain high readability on both light and dark websites.
 */
export function detectBackdropTheme(el: Element | null): 'light' | 'dark' {
  let curr: Element | null = el;
  const view = el?.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') return 'light';

  while (curr) {
    const bg = view.getComputedStyle(curr).backgroundColor;
    const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (match) {
      const a = match[4] !== undefined ? parseFloat(match[4]) : 1;
      if (a > 0.25) {
        const r = Number(match[1]);
        const g = Number(match[2]);
        const b = Number(match[3]);
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return luminance < 0.45 ? 'dark' : 'light';
      }
    }
    curr = curr.parentElement;
  }

  return view.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export class CssHighlightRenderer {
  private doc: Document;

  constructor(doc: Document) {
    this.doc = doc;
  }

  ensureStyles(settings: HighlightSettings): void {
    let style = this.doc.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
    if (!style) {
      style = this.doc.createElement('style');
      style.id = STYLE_TAG_ID;
      (this.doc.head || this.doc.documentElement).appendChild(style);
    }
    style.textContent = `
      ::highlight(${SENTENCE_LIGHT}) {
        background-color: ${settings.sentenceLightColor};
      }
      ::highlight(${WORD_LIGHT}) {
        background-color: ${settings.wordLightColor};
      }
      ::highlight(${SENTENCE_DARK}) {
        background-color: ${settings.sentenceDarkColor};
      }
      ::highlight(${WORD_DARK}) {
        background-color: ${settings.wordDarkColor};
      }
    `;
  }

  paint(
    sentenceRange: Range | null,
    wordRange: Range | null,
    backdrop: 'light' | 'dark',
    settings: HighlightSettings
  ): void {
    if (!supportsCssHighlights()) return;
    this.ensureStyles(settings);
    this.clear();

    const sentenceName = backdrop === 'dark' ? SENTENCE_DARK : SENTENCE_LIGHT;
    const wordName = backdrop === 'dark' ? WORD_DARK : WORD_LIGHT;

    if (sentenceRange && !sentenceRange.collapsed) {
      const hl = new Highlight(sentenceRange);
      hl.priority = 1;
      CSS.highlights.set(sentenceName, hl);
    }

    if (wordRange && !wordRange.collapsed) {
      const hl = new Highlight(wordRange);
      hl.priority = 2;
      CSS.highlights.set(wordName, hl);
    }
  }

  clear(): void {
    if (!supportsCssHighlights()) return;
    for (const name of ALL_NAMES) {
      CSS.highlights.delete(name);
    }
  }
}
