import type { HighlightSettings } from '../../shared/types';
import { OVERLAY_HOST_ID } from '../extractor/shadow-walker';

/**
 * Pointer-events-none DOMRect overlay renderer for open Shadow DOM content
 * (where document-level ::highlight() doesn't pierce shadow boundaries) and
 * optional high-contrast rounded-pill overlay mode.
 */
export class RectOverlayRenderer {
  private doc: Document;
  private container: HTMLDivElement | null = null;
  private lastSentenceRange: Range | null = null;
  private lastWordRange: Range | null = null;
  private lastBackdrop: 'light' | 'dark' = 'light';
  private lastSettings: HighlightSettings | null = null;
  private boundReposition: () => void;
  private active = false;

  constructor(doc: Document) {
    this.doc = doc;
    this.boundReposition = () => {
      if (this.active) {
        this.renderRects();
      }
    };
  }

  private ensureContainer(): HTMLDivElement {
    if (this.container && this.container.isConnected) return this.container;
    const existing = this.doc.getElementById(OVERLAY_HOST_ID) as HTMLDivElement | null;
    if (existing) {
      this.container = existing;
      return existing;
    }
    const div = this.doc.createElement('div');
    div.id = OVERLAY_HOST_ID;
    div.setAttribute('aria-hidden', 'true');
    Object.assign(div.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '2147483640',
      overflow: 'hidden',
    });
    (this.doc.body || this.doc.documentElement).appendChild(div);
    this.container = div;
    return div;
  }

  paint(
    sentenceRange: Range | null,
    wordRange: Range | null,
    backdrop: 'light' | 'dark',
    settings: HighlightSettings
  ): void {
    this.lastSentenceRange = sentenceRange;
    this.lastWordRange = wordRange;
    this.lastBackdrop = backdrop;
    this.lastSettings = settings;

    if (!this.active) {
      this.active = true;
      this.doc.defaultView?.addEventListener('scroll', this.boundReposition, {
        passive: true,
        capture: true,
      });
      this.doc.defaultView?.addEventListener('resize', this.boundReposition, { passive: true });
    }
    this.renderRects();
  }

  private renderRects(): void {
    if (!this.lastSettings) return;
    const container = this.ensureContainer();
    container.textContent = '';

    const sentenceBg =
      this.lastBackdrop === 'dark'
        ? this.lastSettings.sentenceDarkColor
        : this.lastSettings.sentenceLightColor;
    const wordBg =
      this.lastBackdrop === 'dark'
        ? this.lastSettings.wordDarkColor
        : this.lastSettings.wordLightColor;

    const appendRects = (range: Range | null, bg: string, radius: string, padX: number) => {
      if (!range || range.collapsed) return;
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.width <= 0 || r.height <= 0) continue;
        const box = this.doc.createElement('div');
        Object.assign(box.style, {
          position: 'fixed',
          left: `${r.left - padX}px`,
          top: `${r.top - 1}px`,
          width: `${r.width + padX * 2}px`,
          height: `${r.height + 2}px`,
          backgroundColor: bg,
          borderRadius: radius,
          pointerEvents: 'none',
          mixBlendMode: this.lastBackdrop === 'light' ? 'multiply' : 'screen',
        });
        container.appendChild(box);
      }
    };

    appendRects(this.lastSentenceRange, sentenceBg, '3px', 1);
    appendRects(this.lastWordRange, wordBg, '4px', 2);
  }

  clear(): void {
    this.active = false;
    this.lastSentenceRange = null;
    this.lastWordRange = null;
    this.doc.defaultView?.removeEventListener('scroll', this.boundReposition, true);
    this.doc.defaultView?.removeEventListener('resize', this.boundReposition);
    if (this.container) {
      this.container.textContent = '';
    }
  }

  destroy(): void {
    this.clear();
    this.container?.remove();
    this.container = null;
  }
}
