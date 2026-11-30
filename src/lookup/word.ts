export type TextHit = {
  /** the word or phrase that was hit */
  text: string;
  /** client rect for DOM hits, page-local rect for PDF hits */
  rect: DOMRect | null;
  /** DOM hits carry the source text node and word offsets */
  node?: Text;
  start?: number;
  end?: number;
};

const LATIN = /[0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff'’_-]/;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const EDGE = /[0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

const MAX_PHRASE = 220;

type Segment = { index: number; segment: string; isWordLike?: boolean };
type SegmenterLike = { segment: (input: string) => Iterable<Segment> };

let segmenter: SegmenterLike | null = null;
let segmenterReady = false;
const segmentCache = new Map<string, Segment[]>();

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

/** Word segmentation is cached per text node; the lasso sampler reuses the same nodes. */
function segmentsFor(text: string): Segment[] {
  const cached = segmentCache.get(text);
  if (cached) return cached;

  const seg = getSegmenter();
  const parts: Segment[] = [];
  if (seg) {
    for (const part of seg.segment(text)) parts.push(part);
  }

  if (segmentCache.size >= 12) segmentCache.clear();
  segmentCache.set(text, parts);
  return parts;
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

  const parts = segmentsFor(text);
  if (parts.length > 0) {
    let found: { start: number; end: number } | null = null;
    for (const part of parts) {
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

function hitFromCaret(
  root: HTMLElement,
  caret: { node: Node; offset: number } | null,
  x: number,
  y: number,
  tolerance: number
): TextHit | null {
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;
  if (!root.contains(caret.node)) return null;

  const node = caret.node as Text;
  const span = expandWordInText(node.data, caret.offset);
  if (!span) return null;

  const range = document.createRange();
  range.setStart(node, span.start);
  range.setEnd(node, span.end);
  const text = node.data.slice(span.start, span.end).trim();
  if (!text) return null;

  const rect = range.getBoundingClientRect();
  // A tap in a margin or line gap must not snap to the nearest word.
  if (
    x < rect.left - tolerance ||
    x > rect.right + tolerance ||
    y < rect.top - tolerance ||
    y > rect.bottom + tolerance
  ) {
    return null;
  }

  return { text, rect, node, start: span.start, end: span.end };
}

/** The word under a client-space point inside `root`. */
export function wordAtPoint(root: HTMLElement, x: number, y: number): TextHit | null {
  try {
    return hitFromCaret(root, caretNear(root, x, y), x, y, 3);
  } catch {
    return null;
  }
}

/** Same as wordAtPoint but without the search radius; used by the lasso sampler. */
export function wordAtExactPoint(root: HTMLElement, x: number, y: number): TextHit | null {
  try {
    return hitFromCaret(root, caretAt(x, y), x, y, 8);
  } catch {
    return null;
  }
}

/** True when the point is close to the caret's own line box. */
function nearCaret(
  caret: { node: Node; offset: number },
  x: number,
  y: number,
  radius: number
): boolean {
  try {
    const range = document.createRange();
    range.setStart(caret.node, caret.offset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    return Math.hypot(dx, dy) <= radius;
  } catch {
    return false;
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
  if (!nearCaret(a, x1, y1, 34) || !nearCaret(b, x2, y2, 34)) return null;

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

export type Pt = { x: number; y: number };

function pointInPolygon(x: number, y: number, polygon: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Sample the words inside a lasso polygon and rebuild them in reading order.
 * `hit` receives client-space coordinates and must return a word plus its rect.
 */
export function collectWordsInPolygon(
  hit: (x: number, y: number) => TextHit | null,
  polygon: Pt[],
  maxSamples = 650
): TextHit | null {
  if (polygon.length < 4) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of polygon) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX) || maxX - minX < 8 || maxY - minY < 8) return null;

  const area = (maxX - minX) * (maxY - minY);
  const step = Math.max(7, Math.ceil(Math.sqrt(area / maxSamples)));

  const seen = new Set<string>();
  const found: Array<{
    text: string;
    rect: DOMRect;
    node?: Text;
    start?: number;
    end?: number;
  }> = [];

  for (let y = minY + step / 2; y <= maxY; y += step) {
    for (let x = minX + step / 2; x <= maxX; x += step) {
      if (!pointInPolygon(x, y, polygon)) continue;
      const item = hit(x, y);
      if (!item || !item.rect) continue;
      // Only take words whose centre is inside the loop, so a circle that
      // grazes the neighbouring word does not drag it in.
      const cx = (item.rect.left + item.rect.right) / 2;
      const cy = (item.rect.top + item.rect.bottom) / 2;
      if (!pointInPolygon(cx, cy, polygon)) continue;
      const key = `${item.text}|${Math.round(item.rect.left)}|${Math.round(item.rect.top)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        text: item.text,
        rect: item.rect,
        node: item.node,
        start: item.start,
        end: item.end
      });
    }
  }

  if (found.length === 0) return null;

  found.sort((a, b) => {
    const lineA = Math.round(a.rect.top / 6);
    const lineB = Math.round(b.rect.top / 6);
    if (lineA !== lineB) return lineA - lineB;
    return a.rect.left - b.rect.left;
  });

  let text = "";
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let lastNode: Text | null = null;
  let lastEnd = 0;

  for (const item of found) {
    if (!text) {
      text = item.text;
    } else if (
      item.node &&
      item.node === lastNode &&
      item.start !== undefined &&
      lastEnd > 0 &&
      item.start >= lastEnd
    ) {
      // Keep the original punctuation and spacing between two circled words.
      text += item.node.data.slice(lastEnd, item.end ?? item.start);
    } else {
      const prev = text[text.length - 1];
      const next = item.text[0];
      const needsSpace = /[0-9A-Za-z]$/.test(prev) && /^[0-9A-Za-z]/.test(next);
      text += needsSpace ? ` ${item.text}` : item.text;
    }

    lastNode = item.node ?? null;
    lastEnd = item.end ?? 0;

    left = Math.min(left, item.rect.left);
    top = Math.min(top, item.rect.top);
    right = Math.max(right, item.rect.right);
    bottom = Math.max(bottom, item.rect.bottom);

    if (text.length >= MAX_PHRASE) break;
  }

  text = text.replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (text.length > MAX_PHRASE) {
    const cut = text.slice(0, MAX_PHRASE);
    const breakAt = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("，"), cut.lastIndexOf("。"));
    text = (breakAt > MAX_PHRASE - 50 ? cut.slice(0, breakAt) : cut).trim();
  }

  return { text, rect: new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top)) };
}

export const __test = { LATIN, CJK, MAX_PHRASE };
