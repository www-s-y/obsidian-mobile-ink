export type TextHit = {
  /** the word or phrase that was hit */
  text: string;
  /** client rect for DOM hits, page-local rect for PDF hits */
  rect: DOMRect | null;
};

const LATIN = /[0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff'’_-]/;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const EDGE = /[0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

const MAX_PHRASE = 220;

type Segment = { index: number; segment: string; isWordLike?: boolean };
type SegmenterLike = { segment: (input: string) => Iterable<Segment> };

let segmenter: SegmenterLike | null = null;
let segmenterReady = false;

function getSegmenter(): SegmenterLike | null {
  if (segmenterReady) return segmenter;
  segmenterReady = true;
  try {
    const intl = Intl as unknown as {
      Segmenter?: new (locale?: string, options?: { granularity: string }) => SegmenterLike;
    };
    if (typeof intl.Segmenter === "function") {
      segmenter = new intl.Segmenter("zh-Hans", { granularity: "word" });
    }
  } catch {
    segmenter = null;
  }
  return segmenter;
}

function trimEdges(text: string, start: number, end: number): { start: number; end: number } | null {
  while (start < end && !EDGE.test(text[start])) start++;
  while (end > start && !EDGE.test(text[end - 1])) end--;
  if (end <= start) return null;
  return { start, end };
}

/** Join hyphenated compounds, e.g. tapping "of" in "state-of-the-art". */
function joinHyphenated(text: string, span: { start: number; end: number }): { start: number; end: number } {
  const letter = /[A-Za-z]/;
  let { start, end } = span;

  while (start >= 2 && text[start - 1] === "-" && letter.test(text[start - 2])) {
    start -= 2;
    while (start > 0 && letter.test(text[start - 1])) start--;
  }
  while (end + 1 < text.length && text[end] === "-" && letter.test(text[end + 1])) {
    end += 2;
    while (end < text.length && letter.test(text[end])) end++;
  }

  return { start, end };
}

/** Expand a caret offset in `text` to the word that contains it. */
export function expandWordInText(text: string, offset: number): { start: number; end: number } | null {
  if (!text) return null;
  let at = Math.max(0, Math.min(offset, text.length - 1));
  if (!LATIN.test(text[at]) && !CJK.test(text[at])) {
    // caret sits right after the word (common when tapping the trailing edge)
    if (at > 0 && (LATIN.test(text[at - 1]) || CJK.test(text[at - 1]))) at -= 1;
    else return null;
  }

  const seg = getSegmenter();
  if (seg) {
    let found: { start: number; end: number } | null = null;
    for (const part of seg.segment(text)) {
      const start = part.index;
      const end = start + part.segment.length;
      if (at < start) break;
      if (at < end) {
        if (part.isWordLike !== false) found = trimEdges(text, start, end);
        break;
      }
    }
    if (found) return joinHyphenated(text, found);
  }

  let start = at;
  let end = at + 1;
  if (CJK.test(text[at])) {
    while (end < text.length && CJK.test(text[end]) && end - at < 2) end++;
    while (start > 0 && CJK.test(text[start - 1]) && at - start < 2) start--;
  } else {
    while (start > 0 && LATIN.test(text[start - 1])) start--;
    while (end < text.length && LATIN.test(text[end])) end++;
  }
  const trimmed = trimEdges(text, start, end);
  return trimmed ? joinHyphenated(text, trimmed) : null;
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as unknown as {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };

  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  return null;
}

/**
 * Caret lookup with a small search radius: pen gestures often end a few pixels
 * outside the glyph box (line gaps, padding, jitter).
 */
function caretNear(
  root: HTMLElement,
  x: number,
  y: number,
  radius = 18
): { node: Node; offset: number } | null {
  const steps = [0, -4, 4, -10, 10, -18, 18, -26, 26, -34, 34].filter(
    (step) => Math.abs(step) <= radius
  );
  const offsets: Array<[number, number]> = [[0, 0]];
  for (const step of steps) {
    if (step === 0) continue;
    offsets.push([0, step], [step, 0], [step, step]);
  }

  for (const [dx, dy] of offsets) {
    const caret = caretAt(x + dx, y + dy);
    if (caret && caret.node.nodeType === Node.TEXT_NODE && root.contains(caret.node)) {
      return caret;
    }
  }
  return null;
}

/** The word under a client-space point inside `root`. */
export function wordAtPoint(root: HTMLElement, x: number, y: number): TextHit | null {
  try {
    const caret = caretNear(root, x, y);
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;

    const node = caret.node as Text;
    const span = expandWordInText(node.data, caret.offset);
    if (!span) return null;

    const range = document.createRange();
    range.setStart(node, span.start);
    range.setEnd(node, span.end);
    const raw = node.data.slice(span.start, span.end);
    const text = raw.trim();
    if (!text) return null;

    return { text, rect: range.getBoundingClientRect() };
  } catch {
    return null;
  }
}

/** Text between two client-space points, used when the pen drags over a phrase. */
export function textBetweenPoints(
  root: HTMLElement,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): TextHit | null {
  try {
    return textBetweenPointsUnsafe(root, x1, y1, x2, y2);
  } catch {
    return null;
  }
}

function textBetweenPointsUnsafe(
  root: HTMLElement,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): TextHit | null {
  const a = caretNear(root, x1, y1, 30);
  const b = caretNear(root, x2, y2, 30);
  if (!a || !b) return null;
  if (a.node.nodeType !== Node.TEXT_NODE || b.node.nodeType !== Node.TEXT_NODE) return null;

  const first = document.createRange();
  first.setStart(a.node, a.offset);
  first.collapse(true);
  const second = document.createRange();
  second.setStart(b.node, b.offset);
  second.collapse(true);

  const reversed = first.compareBoundaryPoints(Range.START_TO_START, second) > 0;
  const from = reversed ? b : a;
  const to = reversed ? a : b;

  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);

  let text = range.toString().replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (text.length > MAX_PHRASE) {
    const cut = text.slice(0, MAX_PHRASE);
    const breakAt = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("，"), cut.lastIndexOf("。"));
    text = (breakAt > MAX_PHRASE - 60 ? cut.slice(0, breakAt) : cut).trim();
  }

  return { text, rect: range.getBoundingClientRect() };
}

/** Collapse whitespace and clamp a phrase that came from a pen drag. */
export function normalizePhrase(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_PHRASE) return clean;
  return clean.slice(0, MAX_PHRASE);
}

export const __test = { LATIN, CJK, MAX_PHRASE };
