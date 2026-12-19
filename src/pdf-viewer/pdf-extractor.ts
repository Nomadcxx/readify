import type { ExtractedDocument, LiveReadingBlock } from '../content/extractor';
import { buildSpeechChunks, splitIntoSentences } from '../content/extractor/segmenter';
import { buildSpokenTextMap } from '../content/extractor/skip-rules';
import type { SkipRules } from '../shared/types';

export interface RenderedPdfPageLayer {
  pageNumber: number;
  pageContainer: HTMLElement;
  textLayerEl: HTMLElement;
  pageHeightPx: number;
}

interface PositionedSpan {
  span: HTMLElement;
  textNode: Text;
  top: number;
  left: number;
  height: number;
}

/**
 * Extracts reading-order LiveReadingBlocks directly from rendered PDF.js
 * TextLayer DOM spans so word-level speech_marks highlight the exact rendered
 * PDF words in place and clicking any span jumps playback cleanly.
 */
export function extractPdfDocumentFromLayers(
  pages: RenderedPdfPageLayer[],
  skipRules: SkipRules,
  rootElement: Element
): ExtractedDocument {
  const blocks: LiveReadingBlock[] = [];
  const blocksById = new Map<string, LiveReadingBlock>();
  const spanToBlockId = new WeakMap<Element, string>();

  for (const page of pages) {
    const spans = Array.from(
      page.textLayerEl.querySelectorAll<HTMLElement>('span[role="presentation"], span')
    );
    const positioned: PositionedSpan[] = [];

    for (const span of spans) {
      if (span.classList.contains('markedContent') || span.classList.contains('endOfContent')) {
        continue;
      }
      const firstText = Array.from(span.childNodes).find(
        (n): n is Text => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').trim().length > 0
      );
      if (!firstText) continue;

      const rect = span.getBoundingClientRect();
      const layerRect = page.textLayerEl.getBoundingClientRect();
      const top = rect.top - layerRect.top;
      const left = rect.left - layerRect.left;
      const height = Math.max(rect.height, 10);

      // Skip isolated page-number headers/footers near extreme top/bottom 5% when enabled
      if (skipRules.skipHeadersFooters && page.pageHeightPx > 200) {
        const txt = (firstText.nodeValue ?? '').trim();
        const isExtremeEdge =
          top < page.pageHeightPx * 0.045 || top > page.pageHeightPx * 0.94;
        if (isExtremeEdge && /^(?:page\s*)?\d{1,4}$/i.test(txt)) {
          continue;
        }
      }

      positioned.push({ span, textNode: firstText, top, left, height });
    }

    if (positioned.length === 0) continue;

    // Group spans into paragraphs based on vertical line breaks
    const groups: PositionedSpan[][] = [];
    let currentGroup: PositionedSpan[] = [positioned[0]];

    for (let i = 1; i < positioned.length; i++) {
      const prev = positioned[i - 1];
      const curr = positioned[i];
      const lineGap = curr.top - (prev.top + prev.height);
      const paragraphBreak = lineGap > Math.max(prev.height * 0.85, 11);

      if (paragraphBreak) {
        groups.push(currentGroup);
        currentGroup = [curr];
      } else {
        currentGroup.push(curr);
      }
    }
    if (currentGroup.length > 0) groups.push(currentGroup);

    // Convert each paragraph group into a LiveReadingBlock with exact Text anchors
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const group = groups[gIdx];
      // Insert virtual spaces between adjacent PDF text spans that lack trailing whitespace
      const textNodesWithSpaces: Text[] = [];
      for (let i = 0; i < group.length; i++) {
        const item = group[i];
        textNodesWithSpaces.push(item.textNode);
        if (i + 1 < group.length) {
          const curVal = item.textNode.nodeValue ?? '';
          const nextVal = group[i + 1].textNode.nodeValue ?? '';
          if (curVal.length > 0 && !/\s$/.test(curVal) && !/^\s/.test(nextVal)) {
            // Attach a tiny synthetic space node inside the textMap? Instead, buildSpokenTextMap
            // requires live DOM Text nodes, so we preserve exact spacing via a dedicated helper below.
          }
        }
      }

      const textMap = buildPdfSpokenTextMap(group, skipRules);
      if (!textMap.spokenText || textMap.spokenText.length < 2) continue;

      const sentences = splitIntoSentences(textMap.spokenText);
      if (sentences.length === 0) continue;

      const id = `pdf-p${page.pageNumber}-b${gIdx}`;
      const block: LiveReadingBlock = {
        id,
        element: group[0].span,
        tagName: 'pdf-block',
        spokenText: textMap.spokenText,
        sentences,
        textMap,
        inShadowRoot: false,
        pageNumber: page.pageNumber,
      };
      blocks.push(block);
      blocksById.set(id, block);

      for (const item of group) {
        item.span.dataset.saiBlockId = id;
        spanToBlockId.set(item.span, id);
      }
    }
  }

  const chunks = buildSpeechChunks(blocks);
  const totalChars = chunks.reduce((acc, c) => acc + c.text.length, 0);

  return {
    blocks,
    blocksById,
    chunks,
    totalChars,
    rootElement,
  };
}

/**
 * PDF.js spans often terminate lines without trailing spaces.
 * Builds a SpokenTextMap that inserts word-separating spaces between spans
 * while mapping every spoken character to its exact live PDF Text node.
 */
function buildPdfSpokenTextMap(group: PositionedSpan[], skipRules: SkipRules) {
  // Fast path: if every span already ends with whitespace or single span, use standard builder
  if (group.length === 1) {
    return buildSpokenTextMap([group[0].textNode], skipRules);
  }

  const spokenChars: string[] = [];
  const anchors: Array<{ node: Text; offset: number }> = [];

  for (let s = 0; s < group.length; s++) {
    const node = group[s].textNode;
    const val = node.nodeValue ?? '';
    const subMap = buildSpokenTextMap([node], skipRules);
    if (!subMap.spokenText) continue;

    if (spokenChars.length > 0) {
      const prevChar = spokenChars[spokenChars.length - 1];
      const nextChar = subMap.spokenText[0];
      // Handle soft hyphen line breaks ("algo-" + "rithm" -> "algorithm")
      if (prevChar === '-' && /[a-z]/.test(nextChar) && !val.startsWith(' ')) {
        spokenChars.pop();
        anchors.pop();
      } else if (prevChar !== ' ' && nextChar !== ' ') {
        // Insert a space anchored to the last char of the preceding span
        spokenChars.push(' ');
        anchors.push(anchors[anchors.length - 1]);
      }
    }

    for (let i = 0; i < subMap.spokenText.length; i++) {
      spokenChars.push(subMap.spokenText[i]);
      anchors.push(subMap.anchors[i]);
    }
  }

  return {
    spokenText: spokenChars.join(''),
    anchors,
  };
}
