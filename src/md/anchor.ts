import { MdAnchor, MdBlock, MdTextAnchor } from "../types";
import { elementPath, hash32, normalizeSpace, pathKey } from "../util";
import { wordAtPoint } from "../lookup/word";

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
    tag: best.tag,
    text: textAnchorForPoint(best, x, y)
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

  if (anchor.text) {
    const match = resolveText(anchor.text, blocks, anchor, block);
    if (!match) return null;
    const rect = rectAtOffset(match.block.el, match.offset);
    if (!rect) return null;
    const box = match.block.el.getBoundingClientRect();
    const zoom = box.width / match.block.width;
    return {
      x: match.block.left + (rect.left - box.left) / zoom + anchor.text.dx,
      y: match.block.top + (rect.top - box.top) / zoom + anchor.text.dy
    };
  }
  if (!block) return null;
  return { x: block.left + anchor.dx, y: block.top + anchor.dy };
}

function rectAtOffset(el: HTMLElement, offset: number): DOMRect | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const length = node.textContent?.length ?? 0;
    if (offset < length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const rect = range.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 ? rect : null;
    }
    offset -= length;
  }
  return null;
}

function textAnchorForPoint(block: MdBlock, x: number, y: number): MdTextAnchor | undefined {
  if (!/^(p|h[1-6]|li)$/.test(block.tag) || block.el.closest("pre,table")) return;
  const box = block.el.getBoundingClientRect();
  const zoom = box.width / block.width;
  const hit = wordAtPoint(block.el, box.left + (x - block.left) * zoom, box.top + (y - block.top) * zoom);
  if (!hit?.node || hit.start === undefined) return;
  const walker = document.createTreeWalker(block.el, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  let offset = 0;
  while ((node = walker.nextNode()) && node !== hit.node) offset += node.textContent?.length ?? 0;
  if (!node) return;
  offset += hit.start;
  const rect = rectAtOffset(block.el, offset);
  if (!rect) return;
  const raw = block.el.textContent ?? "";
  return {
    exact: hit.text,
    prefix: raw.slice(Math.max(0, offset - 24), offset),
    suffix: raw.slice(offset + hit.text.length, offset + hit.text.length + 24),
    offset,
    dx: x - block.left - (rect.left - box.left) / zoom,
    dy: y - block.top - (rect.top - box.top) / zoom
  };
}

function resolveText(text: MdTextAnchor, blocks: MdBlock[], anchor: MdAnchor, block: MdBlock | null):
  { block: MdBlock; offset: number } | null {
  if (block?.fp === anchor.fp && (block.el.textContent ?? "").slice(text.offset, text.offset + text.exact.length) === text.exact) {
    return { block, offset: text.offset };
  }
  const matches: Array<{ block: MdBlock; offset: number; score: number }> = [];
  for (const candidate of blocks) {
    if (candidate.tag !== anchor.tag) continue;
    const raw = candidate.el.textContent ?? "";
    let start = 0;
    let offset: number;
    while ((offset = raw.indexOf(text.exact, start)) >= 0) {
      const prefix = raw.slice(Math.max(0, offset - text.prefix.length), offset);
      const suffix = raw.slice(offset + text.exact.length, offset + text.exact.length + text.suffix.length);
      const score = Number(Boolean(text.prefix) && prefix === text.prefix) +
        Number(Boolean(text.suffix) && suffix === text.suffix);
      matches.push({ block: candidate, offset, score });
      start = offset + text.exact.length;
    }
  }
  matches.sort((a, b) => b.score - a.score);
  if (matches.length === 0 || (matches.length > 1 && matches[0].score === matches[1].score)) return null;
  if (matches[0].score === 0 && text.exact.length < 4) return null;
  return matches[0];
}
