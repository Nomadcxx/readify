import type { ReadingBlockMeta, SkipRules, SpeechChunk } from '../../shared/types';
import { buildSpeechChunks, splitIntoSentences } from './segmenter';
import { collectReadableBlocks, shouldSkipElement } from './shadow-walker';
import { buildSpokenTextMap, type SpokenTextMap } from './skip-rules';

export interface LiveReadingBlock extends ReadingBlockMeta {
  element: Element;
  textMap: SpokenTextMap;
  inShadowRoot: boolean;
}

export interface ExtractedDocument {
  blocks: LiveReadingBlock[];
  blocksById: Map<string, LiveReadingBlock>;
  chunks: SpeechChunk[];
  totalChars: number;
  rootElement: Element;
}

function scoreContainer(el: Element, skipRules: SkipRules): number {
  if (shouldSkipElement(el, skipRules)) return -1;
  const paragraphs = el.querySelectorAll('p, h1, h2, h3, li, blockquote');
  let score = 0;
  for (const p of paragraphs) {
    if (shouldSkipElement(p, skipRules)) continue;
    const len = (p.textContent ?? '').trim().length;
    if (len < 20) continue;
    score += len;
    if (p.tagName === 'P') score += 30;
  }

  const totalLen = Math.max(1, (el.textContent ?? '').trim().length);
  let linkLen = 0;
  for (const a of el.querySelectorAll('a')) {
    linkLen += (a.textContent ?? '').trim().length;
  }
  const linkDensity = linkLen / totalLen;
  if (linkDensity > 0.55) {
    score *= 0.25;
  }

  const tag = el.tagName.toUpperCase();
  if (tag === 'ARTICLE') score *= 1.35;
  else if (tag === 'MAIN' || el.getAttribute('role') === 'main') score *= 1.25;

  return score;
}

export function findMainContentRoot(doc: Document, skipRules: SkipRules): Element {
  const candidates = new Set<Element>();
  for (const sel of [
    'article',
    'main',
    '[role="main"]',
    '.post-content',
    '.article-content',
    '.entry-content',
    '.markdown-body',
  ]) {
    for (const el of doc.querySelectorAll(sel)) {
      candidates.add(el);
    }
  }

  let bestEl: Element | null = null;
  let bestScore = 0;

  for (const cand of candidates) {
    const sc = scoreContainer(cand, skipRules);
    if (sc > bestScore) {
      bestScore = sc;
      bestEl = cand;
    }
  }

  if (bestEl && bestScore >= 200) {
    return bestEl;
  }
  return doc.body || doc.documentElement;
}

export function extractPageDocumentFromRoot(
  doc: Document,
  rootElement: Element,
  skipRules: SkipRules
): ExtractedDocument {
  const collected = collectReadableBlocks(rootElement, skipRules);
  const locale = doc.documentElement?.lang || undefined;
  const blocks: LiveReadingBlock[] = [];
  const blocksById = new Map<string, LiveReadingBlock>();

  for (let i = 0; i < collected.length; i++) {
    const item = collected[i];
    const textMap = buildSpokenTextMap(item.textNodes, skipRules);
    if (!textMap.spokenText || textMap.spokenText.length < 2) continue;
    const sentences = splitIntoSentences(textMap.spokenText, locale);
    if (sentences.length === 0) continue;

    const id = `blk-${i}`;
    const block: LiveReadingBlock = {
      id,
      element: item.element,
      tagName: item.tagName,
      spokenText: textMap.spokenText,
      sentences,
      textMap,
      inShadowRoot: item.inShadowRoot,
    };
    blocks.push(block);
    blocksById.set(id, block);
  }

  const chunks = buildSpeechChunks(blocks, { locale });
  const totalChars = chunks.reduce((sum, c) => sum + c.text.length, 0);

  return {
    blocks,
    blocksById,
    chunks,
    totalChars,
    rootElement,
  };
}

export function extractPageDocument(
  doc: Document,
  skipRules: SkipRules
): ExtractedDocument {
  const rootElement = findMainContentRoot(doc, skipRules);
  const primary = extractPageDocumentFromRoot(doc, rootElement, skipRules);

  if (primary.totalChars < 80 && rootElement !== doc.body && doc.body) {
    return extractPageDocumentFromRoot(doc, doc.body, skipRules);
  }

  return primary;
}

export function extractSelectionDocument(
  selection: Selection,
  _skipRules: SkipRules
): ExtractedDocument | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const rawText = selection.toString().trim();
  if (!rawText) return null;

  const doc = range.commonAncestorContainer.ownerDocument ?? document;
  const rootEl =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : (range.commonAncestorContainer.parentElement ?? doc.body);

  const textNodes: Text[] = [];
  if (range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
    textNodes.push(range.startContainer as Text);
  } else {
    const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) {
      if (range.intersectsNode(current) && (current.nodeValue ?? '').trim().length > 0) {
        textNodes.push(current as Text);
      }
      current = walker.nextNode();
    }
  }

  const locale = doc.documentElement?.lang || undefined;

  const anchors: Array<{ node: Text; offset: number }> = [];
  const chars: string[] = [];
  let prevSpace = true;

  for (const node of textNodes) {
    const val = node.nodeValue ?? '';
    const s = node === range.startContainer ? range.startOffset : 0;
    const e = node === range.endContainer ? range.endOffset : val.length;
    for (let i = s; i < e; i++) {
      const ch = val[i];
      if (/\s/.test(ch)) {
        if (!prevSpace) {
          chars.push(' ');
          anchors.push({ node, offset: i });
          prevSpace = true;
        }
      } else {
        chars.push(ch);
        anchors.push({ node, offset: i });
        prevSpace = false;
      }
    }
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop();
    anchors.pop();
  }

  const spokenText = chars.length > 0 ? chars.join('') : rawText;
  const sentences = splitIntoSentences(spokenText, locale);
  if (sentences.length === 0) return null;

  const block: LiveReadingBlock = {
    id: 'sel-0',
    element: rootEl,
    tagName: 'selection',
    spokenText,
    sentences,
    textMap: { spokenText, anchors },
    inShadowRoot: rootEl.getRootNode() instanceof ShadowRoot,
  };

  const blocks = [block];
  const blocksById = new Map([[block.id, block]]);
  const chunks = buildSpeechChunks(blocks, { locale });

  return {
    blocks,
    blocksById,
    chunks,
    totalChars: chunks.reduce((s, c) => s + c.text.length, 0),
    rootElement: rootEl,
  };
}

export function findChunkIndexForElement(
  doc: ExtractedDocument,
  targetElement: Element
): number {
  const block = doc.blocks.find(
    (b) => b.element === targetElement || b.element.contains(targetElement)
  );
  if (!block) return -1;
  return doc.chunks.findIndex((c) => c.blockId === block.id);
}
