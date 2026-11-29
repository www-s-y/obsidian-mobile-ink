import { Point, Stroke } from "../types";

export type Bounds = { left: number; top: number; right: number; bottom: number };

function pressureWidth(base: number, pressure: number): number {
  const p = Number.isFinite(pressure) ? Math.min(1, Math.max(0, pressure)) : 0.5;
  return base * (0.55 + 0.75 * p);
}

export function strokeBounds(stroke: Stroke): Bounds {
  const pad = stroke.width * 1.5 + 2;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (const pt of stroke.pts) {
    if (pt.x < left) left = pt.x;
    if (pt.x > right) right = pt.x;
    if (pt.y < top) top = pt.y;
    if (pt.y > bottom) bottom = pt.y;
  }

  if (!Number.isFinite(left)) {
    return { left: 0, top: 0, right: 0, bottom: 0 };
  }

  return { left: left - pad, top: top - pad, right: right + pad, bottom: bottom + pad };
}

export function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const pts = stroke.pts;
  if (pts.length === 0) return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.tool === "highlighter") {
    ctx.globalAlpha = 0.32;
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;

    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, pressureWidth(stroke.width, pts[0].p) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const w = (pressureWidth(stroke.width, a.p) + pressureWidth(stroke.width, b.p)) / 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineWidth = w;
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Draw only the newest part of a pen stroke onto an existing canvas.
 * Used for live input so we don't clear a 4-megapixel canvas at 120 Hz.
 */
export function drawStrokeTail(ctx: CanvasRenderingContext2D, stroke: Stroke, drawnCount: number): void {
  const pts = stroke.pts;
  if (pts.length === 0 || stroke.tool !== "pen") return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  if (pts.length === 1) {
    if (drawnCount === 0) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, pressureWidth(stroke.width, pts[0].p) / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  const start = drawnCount <= 1 ? 0 : drawnCount - 1;
  for (let i = start; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const w = (pressureWidth(stroke.width, a.p) + pressureWidth(stroke.width, b.p)) / 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineWidth = w;
    ctx.stroke();
  }

  ctx.restore();
}

function distanceToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len = vx * vx + vy * vy;
  if (len === 0) return wx * wx + wy * wy;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / len));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

export function hitStroke(stroke: Stroke, x: number, y: number, radius: number): boolean {
  const threshold = radius + stroke.width / 2;
  const t2 = threshold * threshold;
  const pts = stroke.pts;

  if (pts.length === 1) {
    const dx = x - pts[0].x;
    const dy = y - pts[0].y;
    return dx * dx + dy * dy <= t2;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    if (distanceToSegmentSq(x, y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <= t2) {
      return true;
    }
  }
  return false;
}

export function pointFromPointer(event: PointerEvent, rect: DOMRect, zoom: number): Point {
  return {
    x: (event.clientX - rect.left) / zoom,
    y: (event.clientY - rect.top) / zoom,
    p: event.pointerType === "pen" ? event.pressure : 0.5,
    t: 0
  };
}
