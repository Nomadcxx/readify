import type { SkipRules } from '../../shared/types';

export const PLAYER_HOST_TAG = 'READIFY-PLAYER-ROOT';
export const OVERLAY_HOST_ID = 'sai-reader-highlight-overlay';

const ALWAYS_SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'AUDIO',
  'VIDEO',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'BUTTON',
  'DIALOG',
  'HEAD',
  'META',
  'LINK',
  PLAYER_HOST_TAG,
]);

const BOILERPLATE_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);

const BOILERPLATE_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'menubar',
  'toolbar',
  'dialog',
  'alertdialog',
]);

const BOILERPLATE_CLASS_RE =
  /\b(cookie|consent|navbar|nav-bar|sidebar|side-bar|breadcrumb|footer|site-header|share-buttons|social-share|newsletter-signup|comments?-section|related-posts|ad-banner|promo-banner)\b/i;

const BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'DT',
  'DD',
  'TD',
  'TH',
  'PRE',
  'SUMMARY',
]);

const CONTAINER_TAGS = new Set([
  'ARTICLE',
  'SECTION',
  'MAIN',
  'DIV',
  'UL',
  'OL',
  'DL',
  'FIGURE',
  'TABLE',
  'TBODY',
  'THEAD',
  'TR',
  'DETAILS',
  'BODY',
]);

export interface CollectedDomBlock {
  element: Element;
  tagName: string;
  textNodes: Text[];
  inShadowRoot: boolean;
}

function isElementHidden(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (el.id === OVERLAY_HOST_ID || el.tagName === PLAYER_HOST_TAG) return true;

  const view = el.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') return false;
  try {
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
    if (style.opacity === '0' && el.getBoundingClientRect().height === 0) return true;
  } catch {
    // Ignore detached element style errors
  }
  return false;
}

export function shouldSkipElement(el: Element, skipRules: SkipRules): boolean {
  const tag = el.tagName.toUpperCase();
  if (ALWAYS_SKIP_TAGS.has(tag)) return true;
  if (isElementHidden(el)) return true;

  if (skipRules.skipCodeBlocks && (tag === 'PRE' || tag === 'CODE')) {
    // Skip <pre> and standalone code blocks; allow tiny inline <code> inside paragraphs
    if (tag === 'PRE') return true;
    const len = (el.textContent ?? '').trim().length;
    if (len > 40 || el.closest('pre')) return true;
  }

  if (skipRules.skipTables && tag === 'TABLE') {
    return true;
  }

  if (skipRules.skipCitations && tag === 'SUP') {
    const txt = (el.textContent ?? '').trim();
    if (/^\[?\d+[\],–\-0-9]*\]?$/.test(txt)) return true;
  }

  if (skipRules.skipHeadersFooters) {
    if (BOILERPLATE_TAGS.has(tag)) {
      // Allow <header> inside <article> if it contains the main H1 title
      if (tag === 'HEADER' && el.closest('article') && el.querySelector('h1, h2')) {
        return false;
      }
      return true;
    }
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    if (BOILERPLATE_ROLES.has(role)) return true;

    const idAndClass = `${el.id ?? ''} ${typeof el.className === 'string' ? el.className : ''}`;
    if (idAndClass.length > 1 && BOILERPLATE_CLASS_RE.test(idAndClass)) {
      // Never accidentally skip the main article container itself
      if (!el.matches('article, main, [role="main"]')) {
        return true;
      }
    }
  }

  return false;
}

function collectTextNodesWithin(
  root: Node,
  skipRules: SkipRules,
  out: Text[]
): void {
  const children = root.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child.nodeValue ?? '').trim().length > 0) {
        out.push(child as Text);
      }
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      if (shouldSkipElement(el, skipRules)) continue;
      if (el.shadowRoot) {
        collectTextNodesWithin(el.shadowRoot, skipRules, out);
      }
      collectTextNodesWithin(el, skipRules, out);
    }
  }
}

function hasReadableChildBlocks(el: Element, skipRules: SkipRules): boolean {
  const walk = (node: Node): boolean => {
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes[i];
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const childEl = child as Element;
      if (shouldSkipElement(childEl, skipRules)) continue;
      const tag = childEl.tagName.toUpperCase();
      if (BLOCK_TAGS.has(tag)) return true;
      if (childEl.shadowRoot && walk(childEl.shadowRoot)) return true;
      if (CONTAINER_TAGS.has(tag) && walk(childEl)) return true;
    }
    return false;
  };
  return walk(el);
}

/**
 * Recursively collects readable blocks from Light DOM and open Shadow DOM roots.
 */
export function collectReadableBlocks(
  root: Element | ShadowRoot,
  skipRules: SkipRules,
  inShadowRoot = false
): CollectedDomBlock[] {
  const blocks: CollectedDomBlock[] = [];

  const visit = (node: Node, insideShadow: boolean): void => {
    const childNodes = node.childNodes;
    for (let i = 0; i < childNodes.length; i++) {
      const child = childNodes[i];
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (shouldSkipElement(el, skipRules)) continue;

      const tag = el.tagName.toUpperCase();

      // Descend into open ShadowRoot first if present
      if (el.shadowRoot) {
        visit(el.shadowRoot, true);
      }

      if (BLOCK_TAGS.has(tag)) {
        // If a list item or blockquote contains nested <p>/<li> blocks, recurse into them
        if ((tag === 'LI' || tag === 'BLOCKQUOTE') && hasReadableChildBlocks(el, skipRules)) {
          visit(el, insideShadow);
          continue;
        }
        const textNodes: Text[] = [];
        collectTextNodesWithin(el, skipRules, textNodes);
        if (textNodes.length > 0) {
          blocks.push({
            element: el,
            tagName: tag.toLowerCase(),
            textNodes,
            inShadowRoot: insideShadow || el.getRootNode() instanceof ShadowRoot,
          });
        }
        continue;
      }

      if (CONTAINER_TAGS.has(tag) || el.childElementCount > 0) {
        if (!hasReadableChildBlocks(el, skipRules)) {
          // Leaf div/section containing direct readable text (common in Reddit/SPAs/cards)
          const textNodes: Text[] = [];
          collectTextNodesWithin(el, skipRules, textNodes);
          const totalLen = textNodes.reduce(
            (sum, t) => sum + (t.nodeValue ?? '').trim().length,
            0
          );
          if (totalLen >= 25) {
            blocks.push({
              element: el,
              tagName: tag.toLowerCase(),
              textNodes,
              inShadowRoot: insideShadow || el.getRootNode() instanceof ShadowRoot,
            });
            continue;
          }
        }
        visit(el, insideShadow);
      }
    }
  };

  visit(root, inShadowRoot);
  return blocks;
}
