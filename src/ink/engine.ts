import { PageMetrics, Point, Stroke, ToolState } from "../types";
import { drawStroke, drawStrokeTail, hitStroke, strokeBounds } from "./render";
import { TileLayer } from "./tiles";

type EngineOptions = {
  scrollEl: HTMLElement;
  pageEl: HTMLElement;
  liveCanvas: HTMLCanvasElement;
  tiles: TileLayer;
  toolState: ToolState;
  onChange: () => void;
  decorateStroke?: (stroke: Stroke) => void;
};

const MAX_HISTORY = 50;
const TOUCH_SUPPRESS_MS = 1500;
const TOUCH_SCROLL_BLOCK_MS = 600;

export class InkEngine {
  strokes: Stroke[] = [];

  private undoStack: Stroke[][] = [];
  private redoStack: Stroke[][] = [];
  private active: Stroke | null = null;
  private activePointerId = -1;
  private strokeStartedAt = 0;
  private lastPenAt = 0;
  private erasing = false;
  private erasePushedHistory = false;
  private lastEraseAt = 0;
  private liveRaf = 0;
  private scrollRaf = 0;
  private liveCount = 0;
  private liveReset = true;
  private liveHasContent = false;
  private zoom = 1;
  private metrics: PageMetrics = { width: 0, height: 0 };
  private inputEnabled = true;
  private destroyed = false;

  constructor(private readonly options: EngineOptions) {
    this.bind();
    this.resizeLive();
    this.updateLiveOffset();
  }

  private get tool(): ToolState {
    return this.options.toolState;
  }

  setZoom(zoom: number): void {
    this.zoom = zoom;
    this.updateLiveOffset();
    this.liveReset = true;
    this.scheduleLive();
  }

  setMetrics(metrics: PageMetrics): void {
    this.metrics = metrics;
    this.liveReset = true;
    this.scheduleLive();
  }

  setInputEnabled(enabled: boolean): void {
    if (this.inputEnabled === enabled) return;
    this.inputEnabled = enabled;
    if (!enabled) {
      this.active = null;
      this.erasing = false;
      this.erasePushedHistory = false;
      this.activePointerId = -1;
      this.liveReset = true;
      this.scheduleLive();
    }
  }

  refreshSize(): void {
    this.resizeLive();
    this.updateLiveOffset();
    this.liveReset = true;
    this.options.tiles.sync(
      this.options.scrollEl.scrollTop / this.zoom,
      this.options.scrollEl.clientHeight / this.zoom
    );
    this.scheduleLive();
  }

  load(strokes: Stroke[]): void {
    this.strokes = strokes;
    this.undoStack = [];
    this.redoStack = [];
    this.options.tiles.redrawAll();
  }

  private bind(): void {
    const el = this.options.scrollEl;
    el.addEventListener("pointerdown", this.onPointerDown, { capture: true });
    el.addEventListener("pointermove", this.onPointerMove, { capture: true });
    el.addEventListener("pointerup", this.onPointerUp, { capture: true });
    el.addEventListener("pointercancel", this.onPointerCancel, { capture: true });
    el.addEventListener("lostpointercapture", this.onLostPointerCapture);
    el.addEventListener("touchstart", this.onTouchStart, { capture: true, passive: false });
    el.addEventListener("scroll", this.onScroll, { passive: true });
    window.addEventListener("resize", this.onResize);
  }

  destroy(): void {
    this.destroyed = true;
    const el = this.options.scrollEl;
    el.removeEventListener("pointerdown", this.onPointerDown, { capture: true });
    el.removeEventListener("pointermove", this.onPointerMove, { capture: true });
    el.removeEventListener("pointerup", this.onPointerUp, { capture: true });
    el.removeEventListener("pointercancel", this.onPointerCancel, { capture: true });
    el.removeEventListener("lostpointercapture", this.onLostPointerCapture);
    el.removeEventListener("touchstart", this.onTouchStart, { capture: true });
    el.removeEventListener("scroll", this.onScroll);
    window.removeEventListener("resize", this.onResize);
    if (this.liveRaf) window.cancelAnimationFrame(this.liveRaf);
    if (this.scrollRaf) window.cancelAnimationFrame(this.scrollRaf);
    this.active = null;
    this.options.liveCanvas.width = 1;
    this.options.liveCanvas.height = 1;
  }

  /**
   * iPad palm rejection: while the Pencil is down (or has just been lifted),
   * stop touch gestures from scrolling the page under the nib.
   */
  private onTouchStart = (event: TouchEvent): void => {
    if (!this.inputEnabled) return;
    if (this.tool.allowFinger) return;
    const penActive = this.activePointerId !== -1;
    const penRecent = Date.now() - this.lastPenAt < TOUCH_SCROLL_BLOCK_MS;
    if ((penActive || penRecent) && event.cancelable) {
      event.preventDefault();
    }
  };

  private onResize = (): void => {
    this.resizeLive();
    this.updateLiveOffset();
    this.liveReset = true;
    this.scheduleLive();
  };

  private resizeLive(): void {
    const canvas = this.options.liveCanvas;
    const width = Math.max(1, this.options.scrollEl.clientWidth);
    const height = Math.max(1, this.options.scrollEl.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    this.liveHasContent = false;
    this.liveCount = 0;
  }

  private updateLiveOffset(): void {
    const canvas = this.options.liveCanvas;
    canvas.style.top = `${this.options.scrollEl.scrollTop}px`;
    canvas.style.left = `${this.options.scrollEl.scrollLeft}px`;
  }

  private onScroll = (): void => {
    this.commitActive();
    this.updateLiveOffset();
    this.liveReset = true;
    this.scheduleLive();
    if (this.scrollRaf) return;
    this.scrollRaf = window.requestAnimationFrame(() => {
      this.scrollRaf = 0;
      const viewportHeight = this.options.scrollEl.clientHeight;
      this.options.tiles.sync(this.options.scrollEl.scrollTop / this.zoom, viewportHeight / this.zoom);
    });
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (this.destroyed) return;
    if (!this.inputEnabled) return;
    if (this.activePointerId !== -1) return;

    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.pointerType === "touch") {
      if (!this.tool.allowFinger) return;
      if (Date.now() - this.lastPenAt < TOUCH_SUPPRESS_MS) return;
    }
    if (event.pointerType === "pen") {
      if (event.pressure === 0 && event.buttons === 0) return;
      this.lastPenAt = Date.now();
    }

    this.options.scrollEl.focus({ preventScroll: true });
    event.preventDefault();
    event.stopPropagation();

    try {
      this.options.scrollEl.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    this.activePointerId = event.pointerId;

    if (this.tool.tool === "eraser") {
      this.erasing = true;
      this.erasePushedHistory = false;
      this.eraseAt(event);
      return;
    }

    const point = this.toPagePoint(event);
    const stroke: Stroke = {
      id: Math.random().toString(36).slice(2, 10),
      tool: this.tool.tool === "highlighter" ? "highlighter" : "pen",
      color: this.tool.tool === "highlighter" ? this.tool.highlighterColor : this.tool.color,
      width: this.tool.tool === "highlighter" ? this.tool.highlighterWidth : this.tool.width,
      page: 0,
      pts: [point],
      anchor: null
    };
    this.active = stroke;
    this.strokeStartedAt = performance.now();
    this.liveReset = true;
    this.liveCount = 0;
    this.scheduleLive();
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.destroyed) return;
    if (event.pointerId !== this.activePointerId) return;
    event.preventDefault();

    if (this.erasing) {
      this.eraseAt(event);
      return;
    }

    if (!this.active) return;

    const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [event];
    let changed = false;
    for (const ev of events.length > 0 ? events : [event]) {
      if (this.appendPoint(ev)) changed = true;
    }
    if (changed) this.scheduleLive();
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointerId) return;
    if (event.pointerType === "pen") this.lastPenAt = Date.now();
    event.preventDefault();

    if (this.erasing) {
      this.erasing = false;
      this.erasePushedHistory = false;
      this.releaseCapture(event.pointerId);
      return;
    }

    if (this.active) this.appendPoint(event);
    this.commitActive();
  };

  /** Commit a partial stroke before backgrounding, resizing or destroying a view. */
  commitActive(): void {
    const stroke = this.active;
    if (!stroke) return;
    this.active = null;
    this.releaseCapture(this.activePointerId);
    this.options.decorateStroke?.(stroke);
    this.pushHistory();
    this.strokes.push(stroke);
    this.options.tiles.addStroke(stroke);
    this.options.onChange();
    this.liveReset = true;
    this.scheduleLive();
  }

  private onPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointerId) return;
    if (event.pointerType === "pen") this.lastPenAt = Date.now();
    this.active = null;
    this.erasing = false;
    this.erasePushedHistory = false;
    this.releaseCapture(event.pointerId);
    this.scheduleLive();
  };

  private onLostPointerCapture = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointerId) return;
    this.active = null;
    this.erasing = false;
    this.erasePushedHistory = false;
    this.activePointerId = -1;
    this.liveReset = true;
    this.scheduleLive();
  };

  private releaseCapture(pointerId: number): void {
    this.activePointerId = -1;
    try {
      this.options.scrollEl.releasePointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  }

  private appendPoint(event: PointerEvent): boolean {
    if (!this.active) return false;
    const point = this.toPagePoint(event);
    const pts = this.active.pts;
    const last = pts[pts.length - 1];
    const dx = point.x - last.x;
    const dy = point.y - last.y;
    if (dx * dx + dy * dy < 0.36) return false;
    if (pts.length > 4000) return false;

    point.t = Math.round(performance.now() - this.strokeStartedAt);
    if (event.pointerType === "pen" && event.pressure === 0) {
      point.p = last.p;
    }
    pts.push(point);
    return true;
  }

  private toPagePoint(event: PointerEvent): Point {
    const rect = this.options.pageEl.getBoundingClientRect();
    const pressure = event.pointerType === "pen" ? event.pressure : 0.5;
    return {
      x: (event.clientX - rect.left) / this.zoom,
      y: (event.clientY - rect.top) / this.zoom,
      p: Number.isFinite(pressure) && pressure > 0 ? pressure : 0.5,
      t: 0
    };
  }

  private eraseAt(event: PointerEvent): void {
    const now = performance.now();
    if (now - this.lastEraseAt < 40) return;
    this.lastEraseAt = now;

    const point = this.toPagePoint(event);
    const radius = this.tool.eraserRadius;
    let changed = false;
    const removed = new Set<Stroke>();
    let minY = Infinity;
    let maxY = -Infinity;

    const candidates = this.options.tiles.query({
      left: point.x - radius, right: point.x + radius,
      top: point.y - radius, bottom: point.y + radius
    });
    for (const stroke of candidates) {
      if (hitStroke(stroke, point.x, point.y, radius)) {
        changed = true;
        removed.add(stroke);
        const bounds = strokeBounds(stroke);
        minY = Math.min(minY, bounds.top);
        maxY = Math.max(maxY, bounds.bottom);
      }
    }

    if (!changed) return;

    if (!this.erasePushedHistory) {
      this.pushHistory();
      this.erasePushedHistory = true;
    }

    this.strokes = this.strokes.filter((stroke) => !removed.has(stroke));
    const pad = radius + 24;
    this.options.tiles.redrawRange(minY - pad, maxY + pad);
    this.options.onChange();
  }

  private pushHistory(): void {
    this.undoStack.push(this.strokes.slice());
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.redoStack.push(this.strokes.slice());
    this.strokes = previous;
    this.options.tiles.redrawAll();
    this.options.onChange();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.strokes.slice());
    this.strokes = next;
    this.options.tiles.redrawAll();
    this.options.onChange();
    return true;
  }

  clear(): void {
    if (this.strokes.length === 0) return;
    this.pushHistory();
    this.strokes = [];
    this.options.tiles.redrawAll();
    this.options.onChange();
  }

  scheduleLive(): void {
    if (this.liveRaf) return;
    this.liveRaf = window.requestAnimationFrame(() => {
      this.liveRaf = 0;
      this.paintLive();
    });
  }

  private clearLive(): void {
    const canvas = this.options.liveCanvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.liveCount = 0;
    this.liveHasContent = false;
  }

  private paintLive(): void {
    const canvas = this.options.liveCanvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (!this.active) {
      if (this.liveHasContent) this.clearLive();
      this.liveReset = false;
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const fullRedraw = this.liveReset || this.active.tool === "highlighter";
    if (fullRedraw) {
      this.clearLive();
      this.liveReset = false;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pageRect = this.options.pageEl.getBoundingClientRect();
    const scrollRect = this.options.scrollEl.getBoundingClientRect();
    ctx.translate(pageRect.left - scrollRect.left, pageRect.top - scrollRect.top);
    ctx.scale(this.zoom, this.zoom);

    if (this.active.tool === "highlighter") {
      drawStroke(ctx, this.active);
    } else {
      drawStrokeTail(ctx, this.active, this.liveCount);
    }
    this.liveCount = this.active.pts.length;
    this.liveHasContent = true;
  }
}
