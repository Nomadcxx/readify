import type { ActiveSyncPosition, HighlightSettings } from '../../shared/types';
import type { ExtractedDocument } from '../extractor';
import { createRangeFromSpokenOffsets } from '../extractor/skip-rules';
import {
  CssHighlightRenderer,
  detectBackdropTheme,
  supportsCssHighlights,
} from './css-highlights';
import { RectOverlayRenderer } from './rect-overlay';

/**
 * Finds the nearest vertically scrollable ancestor container (supports nested
 * scroll shells such as pdf-viewer.html <main>, Notion, Gmail, and docs SPAs).
 * Returns null if scrolling belongs to the top-level window.
 */
export function findNearestScrollContainer(node: Node | null): HTMLElement | null {
  let curr: HTMLElement | null =
    node?.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : (node?.parentElement ?? null);

  const doc = node?.ownerDocument;
  const view = doc?.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') return null;

  while (curr && curr !== doc?.body && curr !== doc?.documentElement) {
    const style = view.getComputedStyle(curr);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      curr.scrollHeight > curr.clientHeight + 4
    ) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

export class DualLayerHighlighter {
  private readonly doc: Document;
  private readonly cssRenderer: CssHighlightRenderer;
  private readonly overlayRenderer: RectOverlayRenderer;
  private settings: HighlightSettings;

  private followPausedByUser = false;
  private lastScrollAt = 0;
  private lastScrolledElement: Element | null = null;
  private onFollowChange?: (following: boolean) => void;
  private boundUserScroll: () => void;

  constructor(
    doc: Document,
    settings: HighlightSettings,
    onFollowChange?: (following: boolean) => void
  ) {
    this.doc = doc;
    this.settings = settings;
    this.onFollowChange = onFollowChange;
    this.cssRenderer = new CssHighlightRenderer(doc);
    this.overlayRenderer = new RectOverlayRenderer(doc);

    this.boundUserScroll = () => {
      if (!this.followPausedByUser) {
        this.followPausedByUser = true;
        this.onFollowChange?.(false);
      }
    };

    const view = doc.defaultView;
    view?.addEventListener('wheel', this.boundUserScroll, { passive: true });
    view?.addEventListener('touchmove', this.boundUserScroll, { passive: true });
  }

  updateSettings(settings: HighlightSettings): void {
    this.settings = settings;
    if (!settings.enabled) {
      this.clear();
    }
  }

  isFollowing(): boolean {
    return this.settings.autoScroll && !this.followPausedByUser;
  }

  resumeFollow(): void {
    this.followPausedByUser = false;
    this.onFollowChange?.(true);
    if (this.lastScrolledElement?.isConnected) {
      this.scrollTargetIntoView(this.lastScrolledElement, true);
    }
  }

  highlightSync(extracted: ExtractedDocument | null, sync: ActiveSyncPosition): void {
    if (!this.settings.enabled || !extracted) {
      this.clear();
      return;
    }

    const block = extracted.blocksById.get(sync.blockId);
    if (!block) return;

    const hasWordMark = sync.wordEndInBlock > sync.wordStartInBlock;

    let sentenceRange: Range | null = null;
    if (!hasWordMark && sync.chunkEndInBlock && sync.chunkEndInBlock > sync.wordStartInBlock) {
      // Non-word-mark providers (OpenAI / local TTS): highlight the entire active chunk cleanly
      sentenceRange = createRangeFromSpokenOffsets(
        block.textMap,
        sync.wordStartInBlock,
        sync.chunkEndInBlock
      );
    } else {
      const sentence =
        block.sentences.find(
          (s) => sync.wordStartInBlock >= s.start && sync.wordStartInBlock < s.end
        ) ?? block.sentences[sync.sentenceIndex] ?? block.sentences[0];

      sentenceRange = sentence
        ? createRangeFromSpokenOffsets(block.textMap, sentence.start, sentence.end)
        : null;
    }

    const wordRange = hasWordMark
      ? createRangeFromSpokenOffsets(
          block.textMap,
          sync.wordStartInBlock,
          sync.wordEndInBlock
        )
      : null;

    const backdrop = detectBackdropTheme(block.element);
    const useOverlay =
      this.settings.renderMode === 'overlay' ||
      block.inShadowRoot ||
      !supportsCssHighlights();

    if (useOverlay) {
      this.cssRenderer.clear();
      this.overlayRenderer.paint(sentenceRange, wordRange, backdrop, this.settings);
    } else {
      this.overlayRenderer.clear();
      this.cssRenderer.paint(sentenceRange, wordRange, backdrop, this.settings);
    }

    this.lastScrolledElement = block.element;
    if (this.settings.autoScroll && !this.followPausedByUser) {
      const anchorRange = wordRange ?? sentenceRange;
      if (anchorRange) {
        this.scrollRangeIfNeeded(anchorRange);
      } else {
        this.scrollTargetIntoView(block.element, false);
      }
    }
  }

  private scrollRangeIfNeeded(range: Range): void {
    const now = Date.now();
    if (now - this.lastScrollAt < 350) return;
    const view = this.doc.defaultView;
    if (!view) return;
    const rect = range.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) return;

    const container = findNearestScrollContainer(range.startContainer);
    if (container) {
      const cRect = container.getBoundingClientRect();
      const comfortTop = cRect.top + cRect.height * 0.16;
      const comfortBottom = cRect.top + cRect.height * 0.72;
      if (rect.top < comfortTop || rect.bottom > comfortBottom) {
        this.lastScrollAt = now;
        const delta = rect.top - (cRect.top + cRect.height * 0.34);
        container.scrollTo({
          top: Math.max(0, container.scrollTop + delta),
          behavior: 'smooth',
        });
      }
      return;
    }

    const vh = view.innerHeight;
    const comfortTop = vh * 0.16;
    const comfortBottom = vh * 0.72;

    if (rect.top < comfortTop || rect.bottom > comfortBottom) {
      this.lastScrollAt = now;
      const targetY = view.scrollY + rect.top - vh * 0.34;
      view.scrollTo({
        top: Math.max(0, targetY),
        behavior: 'smooth',
      });
    }
  }

  private scrollTargetIntoView(el: Element, force: boolean): void {
    const now = Date.now();
    if (!force && now - this.lastScrollAt < 350) return;
    this.lastScrollAt = now;
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      // Ignore in non-browser DOM environments
    }
  }

  clear(): void {
    this.cssRenderer.clear();
    this.overlayRenderer.clear();
  }

  destroy(): void {
    const view = this.doc.defaultView;
    view?.removeEventListener('wheel', this.boundUserScroll);
    view?.removeEventListener('touchmove', this.boundUserScroll);
    this.cssRenderer.clear();
    this.overlayRenderer.destroy();
  }
}
