import { PageMetrics, Stroke } from "../types";
import { Bounds, boundsIntersect, drawStroke, strokeBounds } from "./render";

export const TILE_HEIGHT = 512;
const MAX_TILE_PIXELS = 2_400_000;

type Tile = {
  index: number;
  top: number;
  height: number;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  scale: number;
};

export class TileLayer {
  private tiles = new Map<number, Tile>();
  private metrics: PageMetrics = { width: 0, height: 0 };
  private zoom = 1;
  private bboxCache = new WeakMap<Stroke, Bounds>();
  private indexedStrokes: Stroke[] | null = null;
  private strokeTiles = new Map<number, Set<Stroke>>();

  constructor(
    private readonly container: HTMLElement,
    private readonly getStrokes: () => Stroke[]
  ) {}

  get pixelRatio(): number {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const z = Math.min(Math.max(this.zoom, 0.5), 2.5);
    const base = dpr * Math.min(z, 2);
    const width = Math.max(1, this.metrics.width);
    const height = Math.min(TILE_HEIGHT, Math.max(1, this.metrics.height));
    const area = width * height * base * base;
    if (area <= MAX_TILE_PIXELS) return base;
    return Math.max(1, Math.sqrt(MAX_TILE_PIXELS / (width * height)));
  }

  setMetrics(metrics: PageMetrics): void {
    this.metrics = metrics;
    this.rebuild();
  }

  setZoom(zoom: number): void {
    if (Math.abs(this.zoom - zoom) < 0.001) return;
    this.zoom = zoom;
    this.rebuild();
  }

  private boundsOf(stroke: Stroke): Bounds {
    let bounds = this.bboxCache.get(stroke);
    if (!bounds) {
      bounds = strokeBounds(stroke);
      this.bboxCache.set(stroke, bounds);
    }
    return bounds;
  }

  private indexStroke(stroke: Stroke): void {
    const bounds = this.boundsOf(stroke);
    const first = Math.max(0, Math.floor(bounds.top / TILE_HEIGHT));
    const last = Math.max(first, Math.floor(bounds.bottom / TILE_HEIGHT));
    for (let i = first; i <= last; i++) {
      let bucket = this.strokeTiles.get(i);
      if (!bucket) {
        bucket = new Set();
        this.strokeTiles.set(i, bucket);
      }
      bucket.add(stroke);
    }
  }

  private syncIndex(): void {
    const strokes = this.getStrokes();
    if (strokes === this.indexedStrokes) return;
    this.strokeTiles.clear();
    this.indexedStrokes = strokes;
    for (const stroke of strokes) this.indexStroke(stroke);
  }

  query(bounds: Bounds): Set<Stroke> {
    this.syncIndex();
    const result = new Set<Stroke>();
    const first = Math.max(0, Math.floor(bounds.top / TILE_HEIGHT));
    const last = Math.max(first, Math.floor(bounds.bottom / TILE_HEIGHT));
    for (let i = first; i <= last; i++) {
      for (const stroke of this.strokeTiles.get(i) ?? []) {
        if (boundsIntersect(this.boundsOf(stroke), bounds)) result.add(stroke);
      }
    }
    return result;
  }

  private createTile(index: number): Tile | null {
    const top = index * TILE_HEIGHT;
    if (top >= this.metrics.height) return null;
    const height = Math.min(TILE_HEIGHT, this.metrics.height - top);
    if (height <= 0) return null;

    const scale = this.pixelRatio;
    const canvas = document.createElement("canvas");
    canvas.className = "mia-tile";
    canvas.style.position = "absolute";
    canvas.style.left = "0px";
    canvas.style.top = `${top}px`;
    canvas.style.width = `${this.metrics.width}px`;
    canvas.style.height = `${height}px`;
    canvas.style.pointerEvents = "none";
    canvas.width = Math.max(1, Math.round(this.metrics.width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.translate(0, -top);

    const tile: Tile = { index, top, height, canvas, ctx, scale };
    this.container.appendChild(canvas);
    this.paintTile(tile);
    return tile;
  }

  private paintTile(tile: Tile): void {
    this.syncIndex();
    const ctx = tile.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, tile.canvas.width, tile.canvas.height);
    ctx.restore();

    const range: Bounds = {
      left: 0,
      top: tile.top,
      right: this.metrics.width,
      bottom: tile.top + tile.height
    };

    for (const stroke of this.strokeTiles.get(tile.index) ?? []) {
      if (boundsIntersect(this.boundsOf(stroke), range)) {
        drawStroke(ctx, stroke);
      }
    }
  }

  /** viewTop / viewHeight are layout px (already divided by zoom). */
  sync(viewTop: number, viewHeight: number): void {
    const first = Math.max(0, Math.floor((viewTop - TILE_HEIGHT) / TILE_HEIGHT));
    const last = Math.floor((viewTop + viewHeight + TILE_HEIGHT) / TILE_HEIGHT);
    const keepFirst = first - 1;
    const keepLast = last + 1;

    for (const [index, tile] of Array.from(this.tiles.entries())) {
      if (index < keepFirst || index > keepLast) {
        this.releaseTile(tile);
      }
    }

    for (let i = first; i <= last; i++) {
      if (!this.tiles.has(i)) {
        const tile = this.createTile(i);
        if (tile) this.tiles.set(i, tile);
      }
    }
  }

  private releaseTile(tile: Tile): void {
    this.tiles.delete(tile.index);
    tile.canvas.width = 1;
    tile.canvas.height = 1;
    tile.canvas.remove();
  }

  addStroke(stroke: Stroke): void {
    this.syncIndex();
    this.indexStroke(stroke);
    const bounds = this.boundsOf(stroke);
    for (const tile of this.tiles.values()) {
      const range: Bounds = {
        left: 0,
        top: tile.top,
        right: this.metrics.width,
        bottom: tile.top + tile.height
      };
      if (boundsIntersect(bounds, range)) {
        drawStroke(tile.ctx, stroke);
      }
    }
  }

  redrawRange(top: number, bottom: number): void {
    for (const tile of this.tiles.values()) {
      if (tile.top < bottom && tile.top + tile.height > top) {
        this.paintTile(tile);
      }
    }
  }

  redrawAll(): void {
    for (const tile of this.tiles.values()) {
      this.paintTile(tile);
    }
  }

  invalidateGeometry(): void {
    this.bboxCache = new WeakMap();
    this.indexedStrokes = null;
  }

  rebuild(): void {
    for (const tile of Array.from(this.tiles.values())) {
      this.releaseTile(tile);
    }
    this.tiles.clear();
  }

  destroy(): void {
    this.rebuild();
    this.strokeTiles.clear();
    this.indexedStrokes = null;
  }
}
