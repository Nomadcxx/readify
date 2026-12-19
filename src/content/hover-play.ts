import { PLAYER_HOST_TAG } from './extractor/shadow-walker';

const HOVER_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'LI', 'BLOCKQUOTE']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const HIDE_DELAY_MS = 320;
const BUTTON_SIZE_PX = 26;

function createPlayIconSvg(size = 11): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  const poly = document.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '6 3 20 12 6 21 6 3');
  svg.appendChild(poly);
  return svg;
}

/**
 * Lightweight Shadow-DOM isolated margin Play button on hovered paragraphs
 * (with a continuous left-gutter hit corridor + grace delay so moving from the
 * paragraph onto the button never dismisses it) + floating "Listen" pill on
 * non-empty text selections.
 */
export class HoverAndSelectionTriggers {
  private host: HTMLDivElement | null = null;
  private hoverBtn: HTMLButtonElement | null = null;
  private selBtn: HTMLButtonElement | null = null;

  private hoverEnabled: boolean;
  private selectionEnabled: boolean;
  private hoveredEl: Element | null = null;
  private pressedTargetEl: Element | null = null;
  private btnBounds: { left: number; top: number; right: number; bottom: number } | null = null;
  private pointerOverButton = false;
  private hideTimer: number | null = null;
  private rafPending = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private onPlayFromElement: (el: Element) => void;
  private onPlaySelection: () => void;

  private boundMove: (e: PointerEvent) => void;
  private boundMouseUp: () => void;
  private boundSelectionChange: () => void;
  private boundScroll: () => void;

  constructor(opts: {
    hoverEnabled: boolean;
    selectionEnabled: boolean;
    onPlayFromElement: (el: Element) => void;
    onPlaySelection: () => void;
  }) {
    this.hoverEnabled = opts.hoverEnabled;
    this.selectionEnabled = opts.selectionEnabled;
    this.onPlayFromElement = opts.onPlayFromElement;
    this.onPlaySelection = opts.onPlaySelection;

    this.ensureDom();

    this.boundMove = (e: PointerEvent) => {
      if (!this.hoverEnabled) return;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      if (this.rafPending) return;
      this.rafPending = true;
      requestAnimationFrame(() => {
        this.rafPending = false;
        this.updateHoverTarget();
      });
    };

    this.boundMouseUp = () => {
      if (!this.selectionEnabled) return;
      window.setTimeout(() => this.updateSelectionPill(), 30);
    };

    this.boundSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.toString().trim().length < 12) {
        this.hideSelection();
      }
    };

    this.boundScroll = () => {
      this.hideHover();
      this.hideSelection();
    };

    document.addEventListener('pointermove', this.boundMove, { passive: true });
    document.addEventListener('mouseup', this.boundMouseUp, { passive: true });
    document.addEventListener('keyup', this.boundMouseUp, { passive: true });
    document.addEventListener('selectionchange', this.boundSelectionChange, { passive: true });
    window.addEventListener('scroll', this.boundScroll, { passive: true });
  }

  setEnabled(hoverEnabled: boolean, selectionEnabled: boolean): void {
    this.hoverEnabled = hoverEnabled;
    this.selectionEnabled = selectionEnabled;
    if (!hoverEnabled) this.hideHover();
    if (!selectionEnabled) this.hideSelection();
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private scheduleHideHover(): void {
    if (this.hideTimer !== null) return;
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.pointerOverButton && !this.isPointerInHoverCorridor(this.lastPointerX, this.lastPointerY)) {
        this.hideHover();
      }
    }, HIDE_DELAY_MS);
  }

  private ensureDom(): void {
    const host = document.createElement('div');
    host.id = 'sai-reader-hover-host';
    Object.assign(host.style, {
      all: 'initial',
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '2147483645',
    });
    (document.body || document.documentElement).appendChild(host);
    this.host = host;

    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      @media print { :host { display: none !important; } }
      .sai-hover-play {
        position: fixed;
        display: none;
        align-items: center;
        justify-content: center;
        width: ${BUTTON_SIZE_PX}px;
        height: ${BUTTON_SIZE_PX}px;
        border-radius: 9999px;
        border: 1px solid rgba(99, 102, 241, 0.45);
        background: rgba(79, 70, 229, 0.95);
        color: #ffffff;
        box-shadow: 0 4px 12px rgba(79, 70, 229, 0.35);
        cursor: pointer;
        pointer-events: auto;
        transition: transform 120ms ease, background 120ms ease;
        padding: 0;
      }
      .sai-hover-play:hover {
        transform: scale(1.1);
        background: #4338ca;
      }
      .sai-sel-pill {
        position: fixed;
        display: none;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 10px;
        border-radius: 9999px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: #18181b;
        color: #ffffff;
        font-family: Inter, system-ui, -apple-system, sans-serif;
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        box-shadow: 0 8px 20px rgba(0, 0, 0, 0.28);
        cursor: pointer;
        pointer-events: auto;
        transition: transform 120ms ease, background 120ms ease;
      }
      .sai-sel-pill:hover {
        transform: translateY(-1px);
        background: #4f46e5;
      }
    `;
    shadow.appendChild(style);

    const hBtn = document.createElement('button');
    hBtn.type = 'button';
    hBtn.className = 'sai-hover-play';
    hBtn.dataset.testid = 'sai-hover-play-btn';
    hBtn.title = 'Listen from here';
    hBtn.setAttribute('aria-label', 'Listen from this paragraph');
    hBtn.appendChild(createPlayIconSvg(11));

    hBtn.addEventListener('pointerenter', () => {
      this.pointerOverButton = true;
      this.clearHideTimer();
    });
    hBtn.addEventListener('pointerleave', () => {
      this.pointerOverButton = false;
      this.scheduleHideHover();
    });
    hBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.pressedTargetEl = this.hoveredEl;
    });
    hBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      this.pressedTargetEl = this.hoveredEl;
    });
    hBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = this.pressedTargetEl ?? this.hoveredEl;
      this.pressedTargetEl = null;
      if (target && target.isConnected) {
        this.onPlayFromElement(target);
        this.hideHover();
      }
    });
    shadow.appendChild(hBtn);
    this.hoverBtn = hBtn;

    const sBtn = document.createElement('button');
    sBtn.type = 'button';
    sBtn.className = 'sai-sel-pill';
    sBtn.dataset.testid = 'sai-selection-play-btn';
    sBtn.title = 'Read selection aloud';
    sBtn.appendChild(createPlayIconSvg(10));
    const label = document.createElement('span');
    label.textContent = 'Listen';
    sBtn.appendChild(label);
    sBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    sBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onPlaySelection();
      this.hideSelection();
    });
    shadow.appendChild(sBtn);
    this.selBtn = sBtn;
  }

  private isPointerNearButton(x: number, y: number, pad = 12): boolean {
    if (!this.btnBounds) return false;
    return (
      x >= this.btnBounds.left - pad &&
      x <= this.btnBounds.right + pad &&
      y >= this.btnBounds.top - pad &&
      y <= this.btnBounds.bottom + pad
    );
  }

  /**
   * Checks whether (x, y) lies inside the continuous corridor spanning the
   * hovered paragraph, the gutter gap, and the floating play button itself.
   */
  private isPointerInHoverCorridor(x: number, y: number): boolean {
    if (!this.hoveredEl || !this.hoveredEl.isConnected || !this.btnBounds) return false;
    const rect = this.hoveredEl.getBoundingClientRect();
    const minLeft = Math.min(this.btnBounds.left, rect.left) - 16;
    const maxRight = Math.max(this.btnBounds.right, rect.right) + 8;
    const minTop = Math.min(this.btnBounds.top, rect.top) - 10;
    const maxBottom = Math.max(this.btnBounds.bottom, rect.bottom) + 10;
    return x >= minLeft && x <= maxRight && y >= minTop && y <= maxBottom;
  }

  private updateHoverTarget(): void {
    // If the user is hovering directly over or right next to the play button, lock it in place.
    if (this.pointerOverButton || (this.hoveredEl && this.isPointerNearButton(this.lastPointerX, this.lastPointerY, 10))) {
      this.clearHideTimer();
      return;
    }

    const rawTarget = document.elementFromPoint(this.lastPointerX, this.lastPointerY);
    if (!rawTarget) {
      if (this.isPointerInHoverCorridor(this.lastPointerX, this.lastPointerY)) {
        this.clearHideTimer();
      } else {
        this.scheduleHideHover();
      }
      return;
    }

    if (rawTarget === this.host) {
      this.clearHideTimer();
      return;
    }
    if (rawTarget.tagName === PLAYER_HOST_TAG) {
      this.hideHover();
      return;
    }

    let el: Element | null = rawTarget;
    let candidate: Element | null = null;
    while (el && el !== document.body && el !== document.documentElement) {
      if (HOVER_TAGS.has(el.tagName)) {
        candidate = el;
        break;
      }
      el = el.parentElement;
    }

    if (candidate) {
      const invalid =
        Boolean(candidate.closest('nav, header, footer, aside')) ||
        (candidate.textContent ?? '').trim().length < 32;

      if (!invalid) {
        const rect = candidate.getBoundingClientRect();
        if (
          rect.width >= 120 &&
          rect.height >= 16 &&
          rect.top >= 0 &&
          rect.top <= window.innerHeight - 20
        ) {
          this.clearHideTimer();
          this.hoveredEl = candidate;
          if (this.hoverBtn) {
            const left = Math.max(6, rect.left - (BUTTON_SIZE_PX + 6));
            const top = Math.max(6, Math.min(window.innerHeight - 36, rect.top + 2));
            this.btnBounds = {
              left,
              top,
              right: left + BUTTON_SIZE_PX,
              bottom: top + BUTTON_SIZE_PX,
            };
            this.hoverBtn.style.left = `${left}px`;
            this.hoverBtn.style.top = `${top}px`;
            this.hoverBtn.style.display = 'flex';
          }
          return;
        }
      }
    }

    // Cursor moved off the paragraph: keep button visible across the gutter bridge to the button!
    if (this.isPointerInHoverCorridor(this.lastPointerX, this.lastPointerY)) {
      this.clearHideTimer();
      return;
    }

    this.scheduleHideHover();
  }

  private updateSelectionPill(): void {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.hideSelection();
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 12) {
      this.hideSelection();
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      this.hideSelection();
      return;
    }
    if (this.selBtn) {
      const left = Math.max(
        12,
        Math.min(window.innerWidth - 100, rect.left + rect.width / 2 - 42)
      );
      const top = Math.max(10, rect.top - 34);
      this.selBtn.style.left = `${left}px`;
      this.selBtn.style.top = `${top}px`;
      this.selBtn.style.display = 'flex';
    }
  }

  private hideHover(): void {
    this.clearHideTimer();
    this.pointerOverButton = false;
    this.btnBounds = null;
    if (this.hoverBtn) this.hoverBtn.style.display = 'none';
    this.hoveredEl = null;
    this.pressedTargetEl = null;
  }

  private hideSelection(): void {
    if (this.selBtn) this.selBtn.style.display = 'none';
  }

  destroy(): void {
    this.clearHideTimer();
    document.removeEventListener('pointermove', this.boundMove);
    document.removeEventListener('mouseup', this.boundMouseUp);
    document.removeEventListener('keyup', this.boundMouseUp);
    document.removeEventListener('selectionchange', this.boundSelectionChange);
    window.removeEventListener('scroll', this.boundScroll);
    this.host?.remove();
    this.host = null;
  }
}
