import { MdAnchor, MdBlock } from "../types";
import { elementPath, hash32, normalizeSpace, pathKey } from "../util";

const BLOCK_SELECTOR = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "blockquote",
  "pre",
  "table",
  ".callout",
  ".math",
  ".mermaid",
  ".markdown-embed"
].join(",");

export function buildBlocks(bgEl: HTMLElement, pageEl: HTMLElement, zoom: number): MdBlock[] {
  const pageRect = pageEl.getBoundingClientRect();
  const result: MdBlock[] = [];
  const elements = Array.from(bgEl.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));

  for (const el of elements) {
    if (!bgEl.contains(el)) continue;
    if (el.closest(".mia-ignore")) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) continue;

    const tag = el.tagName.toLowerCase();
    const text = normalizeSpace(el.textContent || "").slice(0, 180);
    result.push({
      el,
      tag,
      fp: `${tag}|${hash32(text)}`,
      path: elementPath(el, bgEl),
      left: (rect.left - pageRect.left) / zoom,
      top: (rect.top - pageRect.top) / zoom,
      width: rect.width / zoom,
      height: rect.height / zoom
    });
  }

  return result;
}

export function anchorForPoint(blocks: MdBlock[], x: number, y: number): MdAnchor | null {
  let best: MdBlock | null = null;
  let bestArea = Infinity;

  for (const block of blocks) {
    const margin = 6;
    if (
      x >= block.left - margin &&
      x <= block.left + block.width + margin &&
      y >= block.top - margin &&
      y <= block.top + block.height + margin
    ) {
      const area = block.width * block.height;
      if (area < bestArea) {
        best = block;
        bestArea = area;
      }
    }
  }

  if (!best) return null;
  return {
    fp: best.fp,
    path: best.path,
    dx: x - best.left,
    dy: y - best.top
  };
}

function pathDistance(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  let distance = 0;
  for (let i = 0; i < length; i++) {
    const av = a[i] ?? -1;
    const bv = b[i] ?? -1;
    distance += Math.abs(av - bv) * Math.pow(10, length - i);
  }
  return distance;
}

export function resolveAnchor(anchor: MdAnchor, blocks: MdBlock[]): { x: number; y: number } | null {
  const candidates = blocks.filter((block) => block.fp === anchor.fp);
  let block: MdBlock | null = null;

  if (candidates.length === 1) {
    block = candidates[0];
  } else if (candidates.length > 1) {
    const key = pathKey(anchor.path);
    block = candidates.find((item) => pathKey(item.path) === key) ?? candidates[0];
  }

  if (!block) {
    block = blocks.find((item) => pathKey(item.path) === pathKey(anchor.path)) ?? null;
  }

  if (!block) return null;
  return { x: block.left + anchor.dx, y: block.top + anchor.dy };
}

export { pathDistance };
