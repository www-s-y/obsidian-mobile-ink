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
      height: rect.height / zoom,
      text
    });
  }

  return result;
}

export function anchorForPoint(blocks: MdBlock[], x: number, y: number): MdAnchor | null {
  let best: MdBlock | null = null;
  let bestArea = Infinity;
  let nearest: MdBlock | null = null;
  let nearestDistance = Infinity;

  for (const block of blocks) {
    const margin = 6;
    const insideX = x >= block.left - margin && x <= block.left + block.width + margin;
    const insideY = y >= block.top - margin && y <= block.top + block.height + margin;

    if (insideX && insideY) {
      const area = block.width * block.height;
      if (area < bestArea) {
        best = block;
        bestArea = area;
      }
      continue;
    }

    const dx = x < block.left ? block.left - x : x > block.left + block.width ? x - (block.left + block.width) : 0;
    const dy = y < block.top ? block.top - y : y > block.top + block.height ? y - (block.top + block.height) : 0;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < nearestDistance) {
      nearest = block;
      nearestDistance = distance;
    }
  }

  if (!best && nearest && nearestDistance <= 32) {
    best = nearest;
  }

  if (!best) return null;
  return {
    fp: best.fp,
    path: best.path,
    dx: x - best.left,
    dy: y - best.top,
    quote: best.text.slice(0, 32),
    tag: best.tag
  };
}

export function resolveAnchor(anchor: MdAnchor, blocks: MdBlock[]): { x: number; y: number } | null {
  const tag = anchor.tag || anchor.fp.split("|")[0] || "";
  const key = pathKey(anchor.path);
  const candidates = blocks.filter((block) => block.fp === anchor.fp);
  let block: MdBlock | null = null;

  if (candidates.length === 1) {
    block = candidates[0];
  } else if (candidates.length > 1) {
    block = candidates.find((item) => pathKey(item.path) === key) ?? null;
  }

  if (!block) {
    const quote = (anchor.quote || "").trim();
    if (quote.length >= 4) {
      const prefix = quote.slice(0, 24);
      const similar = blocks.filter(
        (item) => (!tag || item.tag === tag) && item.text.startsWith(prefix)
      );
      if (similar.length === 1) {
        block = similar[0];
      } else if (similar.length > 1) {
        block = similar.find((item) => pathKey(item.path) === key) ?? null;
      }
    } else {
      block = blocks.find((item) => pathKey(item.path) === key && (!tag || item.tag === tag)) ?? null;
    }
  }

  if (!block) return null;
  return { x: block.left + anchor.dx, y: block.top + anchor.dy };
}
