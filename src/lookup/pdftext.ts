import { expandWordInText } from "./word";

export type PdfTextItem = {
  str: string;
  /** page-local css px: left edge of the text run */
  x: number;
  /** page-local css px: baseline of the text run */
  y: number;
  width: number;
  height: number;
};

export type PdfHit = {
  text: string;
  /** page-local css px box of the hit */
  x: number;
  y: number;
  width: number;
  height: number;
};

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const MAX_PHRASE = 220;

/** Extract positioned text runs for a pdf.js page. Returns [] when the page has no text layer. */
export async function buildPdfTextItems(page: any, scale: number): Promise<PdfTextItem[]> {
  let content: any;
  try {
    content = await page.getTextContent();
  } catch {
    return [];
  }

  const items: any[] = Array.isArray(content?.items) ? content.items : [];
  if (items.length === 0) return [];

  const viewport = page.getViewport({ scale });
  const result: PdfTextItem[] = [];

  for (const raw of items) {
    const str = typeof raw?.str === "string" ? raw.str : "";
    if (!str.trim()) continue;
    if (!Array.isArray(raw.transform)) continue;

    const point = viewport.convertToViewportPoint(raw.transform[4], raw.transform[5]);
    const height = Math.abs(Number(raw.height) * scale) || 12;
    const width = Math.abs(Number(raw.width) * scale) || height * str.length * 0.55;

    result.push({
      str,
      x: point[0],
      y: point[1],
      width: Math.max(1, width),
      height
    });
  }

  return result;
}

function itemTop(item: PdfTextItem): number {
  return item.y - item.height * 0.88;
}

function itemBottom(item: PdfTextItem): number {
  return item.y + item.height * 0.3;
}

/** Word inside a text layer at a page-local point. */
export function wordInPdfItems(
  items: PdfTextItem[],
  x: number,
  y: number,
  radius = 16
): PdfHit | null {
  let best: PdfTextItem | null = null;
  let bestDistance = Infinity;

  for (const item of items) {
    const top = itemTop(item);
    const bottom = itemBottom(item);
    if (y < top - radius || y > bottom + radius) continue;

    let dx = 0;
    if (x < item.x) dx = item.x - x;
    else if (x > item.x + item.width) dx = x - (item.x + item.width);
    const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
    const distance = Math.hypot(dx, dy);

    if (distance < bestDistance) {
      bestDistance = distance;
      best = item;
    }
  }

  if (!best || bestDistance > radius) return null;
  return wordInItem(best, x, y);
}

function wordInItem(item: PdfTextItem, x: number, y: number): PdfHit | null {
  const str = item.str;
  if (!str) return null;

  const ratio = Math.max(0, Math.min(0.999, (x - item.x) / Math.max(1, item.width)));
  let index = Math.round(ratio * str.length);
  index = Math.max(0, Math.min(str.length - 1, index));

  const span = expandWordInText(str, index);
  if (!span) return null;

  const text = str.slice(span.start, span.end).trim();
  if (!text) return null;

  const perChar = item.width / Math.max(1, str.length);
  return {
    text,
    x: item.x + span.start * perChar,
    y: itemTop(item),
    width: Math.max(4, (span.end - span.start) * perChar),
    height: item.height * 1.18
  };
}

/** Phrase covered by a pen stroke box in the PDF text layer. */
export function textInPdfBox(
  items: PdfTextItem[],
  x1: number,
  y1: number,
  x2: number,
  y2: number
): PdfHit | null {
  const rawTop = Math.min(y1, y2);
  const rawBottom = Math.max(y1, y2);
  const rawLeft = Math.min(x1, x2);
  const rawRight = Math.max(x1, x2);

  const left = rawLeft - 6;
  const right = rawRight + 6;
  const top = rawTop - 12;
  const bottom = rawBottom + 20;
  const strokeCenter = (rawTop + rawBottom) / 2;

  const candidates = items.filter((item) => {
    const itop = itemTop(item);
    const ibottom = itemBottom(item);
    return ibottom >= top && itop <= bottom && item.x + item.width >= left && item.x <= right;
  });
  if (candidates.length === 0) return null;

  const thin = rawBottom - rawTop < 22 && rawRight - rawLeft > (rawBottom - rawTop) * 1.6;
  let selected = candidates;

  if (thin) {
    // a thin horizontal stroke is most likely an underline: take the line just above it
    let anchor = -Infinity;
    for (const item of candidates) {
      const ibottom = itemBottom(item);
      if (item.y <= rawTop + 4 && ibottom > anchor) {
        anchor = ibottom;
      }
    }

    if (anchor > -Infinity) {
      selected = candidates.filter(
        (item) => Math.abs(itemBottom(item) - anchor) <= Math.max(6, item.height * 0.5)
      );
    } else {
      let nearest = Infinity;
      for (const item of candidates) {
        nearest = Math.min(nearest, Math.abs((itemTop(item) + itemBottom(item)) / 2 - strokeCenter));
      }
      const tolerance = Math.max(10, (candidates[0].height || 12) * 1.1);
      selected = candidates.filter(
        (item) =>
          Math.abs((itemTop(item) + itemBottom(item)) / 2 - strokeCenter) <= nearest + tolerance
      );
    }
  }

  const hits = selected.sort((a, b) => (Math.abs(a.y - b.y) > 3 ? a.y - b.y : a.x - b.x));
  if (hits.length === 0) return null;

  let text = "";
  for (const item of hits) {
    const piece = item.str;
    if (!text) {
      text = piece;
      continue;
    }
    const prev = text[text.length - 1];
    const next = piece[0];
    text += CJK.test(prev) || CJK.test(next) ? piece : ` ${piece}`;
  }

  text = normalize(text);
  if (!text) return null;
  if (text.length > MAX_PHRASE) text = text.slice(0, MAX_PHRASE).trim();

  const first = hits[0];
  const last = hits[hits.length - 1];
  const boxLeft = Math.min(first.x, last.x, left);
  const boxRight = Math.max(first.x + first.width, last.x + last.width, right);

  return {
    text,
    x: Math.max(first.x, left),
    y: Math.min(itemTop(first), top),
    width: Math.max(8, boxRight - Math.max(first.x, left)),
    height: Math.max(first.height, bottom - Math.min(itemTop(first), top))
  };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
