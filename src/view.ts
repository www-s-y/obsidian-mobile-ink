import {
  FileView,
  MarkdownRenderer,
  Menu,
  Notice,
  TFile,
  WorkspaceLeaf,
  loadPdfJs,
  setIcon
} from "obsidian";
import type MobileInkPlugin from "./main";
import { InkEngine } from "./ink/engine";
import { TileLayer } from "./ink/tiles";
import { anchorForPoint, buildBlocks, resolveAnchor } from "./md/anchor";
import { LookupModal } from "./lookup/modal";
import { closeLookupPopup, noticeEmptySelection, showLookupPopup } from "./lookup/popup";
import { buildPdfTextItems, PdfTextItem, textInPdfBox, wordInPdfItems } from "./lookup/pdftext";
import {
  collectWordsInPolygon,
  normalizePhrase,
  textBetweenPoints,
  wordAtExactPoint,
  wordAtPoint
} from "./lookup/word";
import { deserializeStrokes, serializeStrokes } from "./storage";
import { InkFile, MdBlock, PageMetrics, Stroke, Tool, ToolState } from "./types";
import { clamp, nextFrame, waitForImages } from "./util";

export const VIEW_TYPE_INK = "mobile-ink-view";

type PdfPage = {
  num: number;
  top: number;
  width: number;
  height: number;
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  page: any;
  baseScale: number;
  rendered: boolean;
  rendering: boolean;
  renderToken: number;
  task: any;
  textItems: PdfTextItem[] | null;
};

const COLORS = ["#111111", "#f5f5f5", "#2f6fed", "#e2453c", "#e0a400", "#2e9e5b", "#8b5cf6", "#ffd54a"];
const COLOR_NAMES: Record<string, string> = {
  "#111111": "黑色",
  "#f5f5f5": "白色",
  "#2f6fed": "蓝色",
  "#e2453c": "红色",
  "#e0a400": "橙黄",
  "#2e9e5b": "绿色",
  "#8b5cf6": "紫色",
  "#ffd54a": "荧光黄"
};
const PAGE_GAP = 16;

export class InkView extends FileView {
  private plugin: MobileInkPlugin;

  private rootEl!: HTMLElement;
  private scrollEl!: HTMLElement;
  private pageEl!: HTMLElement;
  private bgEl!: HTMLElement;
  private tilesEl!: HTMLElement;
  private liveCanvas!: HTMLCanvasElement;
  private toolbarEl!: HTMLElement;
  private statusEl: HTMLElement | null = null;
  private lookupMode = false;
  private lookupBadge: HTMLElement | null = null;
  private lookupMarkEl: HTMLElement | null = null;
  private lookupLabelEl: HTMLElement | null = null;
  private builtLookupEnabled = true;
  private lastSelection = "";
  private lookupStart: {
    id: number;
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    time: number;
    type: string;
    scrollTop: number;
    seq: number;
  } | null = null;
  private lassoEl: SVGSVGElement | null = null;
  private lassoLine: SVGPolylineElement | null = null;
  private lassoPoints: Array<{ x: number; y: number }> = [];
  private lookupPenAt = 0;
  private lookupSeq = 0;

  private tiles: TileLayer | null = null;
  private engine: InkEngine | null = null;

  private toolState: ToolState;
  private zoom = 1;
  private pageWidth = 760;
  private metrics: PageMetrics = { width: 760, height: 800 };
  private blocks: MdBlock[] = [];
  private orphans = 0;

  private isPdf = false;
  private lastKind: "md" | "pdf" | null = null;
  private pdfDoc: any = null;
  private pdfPages: PdfPage[] = [];
  private pdfScrollRaf = 0;
  private renderFailed = false;

  private currentFile: TFile | null = null;
  private loadToken = 0;
  private saveTimer: number | null = null;
  private savePending = false;
  private saveFailed = false;
  private savePromise: Promise<void> | null = null;
  private saveStateEl: HTMLButtonElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeTimer: number | null = null;
  private fitScale = 1;
  private mdLayout: InkFile["mdLayout"];
  private markdownObserver: ResizeObserver | null = null;
  private layoutFrame = 0;

  constructor(leaf: WorkspaceLeaf, plugin: MobileInkPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.navigation = true;
    this.toolState = {
      tool: "pen",
      color: COLORS[0],
      width: plugin.settings.defaultPenWidth,
      highlighterColor: "#ffd54a",
      highlighterWidth: plugin.settings.highlighterWidth,
      eraserRadius: plugin.settings.eraserRadius,
      allowFinger: plugin.settings.allowFingerDrawing
    };
  }

  getViewType(): string {
    return VIEW_TYPE_INK;
  }

  getDisplayText(): string {
    const file = this.currentFile ?? this.file;
    return file ? `Ink: ${file.basename}` : "Ink";
  }

  getIcon(): string {
    return "pencil";
  }

  canAcceptExtension(extension: string): boolean {
    return extension === "md" || extension === "pdf";
  }

  applySettings(): void {
    this.toolState.allowFinger = this.plugin.settings.allowFingerDrawing;
    this.toolState.eraserRadius = this.plugin.settings.eraserRadius;
    this.toolState.highlighterWidth = this.plugin.settings.highlighterWidth;

    if (!this.plugin.settings.enableLookup && this.lookupMode) {
      this.setLookupMode(false);
    }

    if (this.toolbarEl && this.builtLookupEnabled !== this.plugin.settings.enableLookup) {
      this.buildToolbar();
    }
    this.updateToolbar();
  }

  onOpen(): Promise<void> {
    this.register(this.plugin.storage.subscribe((path) => {
      if (this.engine && this.currentFile && path === this.plugin.storage.pathFor(this.currentFile)) {
        this.updateSaveIndicator();
      }
    }));
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.engine?.commitActive();
        void this.saveNow();
      }
    });
    this.registerDomEvent(window, "pagehide", () => {
      this.engine?.commitActive();
      void this.saveNow();
    });
    this.registerDomEvent(window, "resize", this.queueResize);
    this.register(() => {
      this.resizeObserver?.disconnect();
      if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    });
    this.registerDomEvent(document, "selectionchange", () => {
      const text = this.getSelectedText();
      if (text) this.lastSelection = text;
    });
    return Promise.resolve();
  }

  async onLoadFile(file: TFile): Promise<void> {
    const previous = this.currentFile === file && this.engine ? {
      top: this.scrollEl.scrollTop / this.zoom,
      left: this.scrollEl.scrollLeft / this.zoom,
      zoomFactor: this.zoom / this.fitScale
    } : null;
    await super.onLoadFile(file);
    this.loadToken++;
    const token = this.loadToken;
    this.engine?.commitActive();
    this.engine?.setInputEnabled(false);
    await this.flushSave(this.currentFile);
    if (token !== this.loadToken) return;
    this.currentFile = file;
    this.destroyEngine();
    this.disposePdf();
    this.blocks = [];
    this.orphans = 0;
    this.zoom = 1;
    this.saveFailed = false;
    this.renderFailed = false;
    this.lookupMode = false;
    this.lookupBadge = null;
    this.lookupStart = null;
    this.clearLasso(0);
    this.lastSelection = "";
    closeLookupPopup();
    window.getSelection()?.removeAllRanges();

    this.contentEl.empty();
    this.contentEl.addClass("mia-view");
    this.buildShell();
    await nextFrame();
    if (token !== this.loadToken) return;

    this.isPdf = file.extension === "pdf";
    const kind = this.isPdf ? "pdf" : "md";
    if (this.lastKind !== kind) {
      this.toolState.color = this.isPdf
        ? "#111111"
        : document.body.classList.contains("theme-dark")
          ? "#f5f5f5"
          : "#111111";
      this.lastKind = kind;
    }
    let saved: InkFile | null;
    try {
      saved = await this.plugin.storage.load(file);
    } catch (error) {
      if (token !== this.loadToken) return;
      this.showStatus(`标注读取失败，已暂停书写以保护原数据。${String(error)}`);
      this.saveStateEl?.setText("标注未载入");
      if (this.saveStateEl) this.saveStateEl.disabled = true;
      this.statusEl?.createEl("button", { text: "重试读取" })
        .addEventListener("click", () => void this.onLoadFile(file));
      this.statusEl?.createEl("button", { text: "回到原笔记" })
        .addEventListener("click", () => this.exitView());
      return;
    }
    if (token !== this.loadToken) return;
    this.pageWidth = !this.isPdf && saved ? saved.pageWidth : this.measureWidth();
    this.mdLayout = this.isPdf ? undefined : saved?.mdLayout;
    this.pageEl.style.width = `${this.pageWidth}px`;

    try {
      if (this.isPdf) {
        await this.renderPdf(file, token);
      } else {
        await this.renderMarkdown(file, token);
      }
    } catch (error) {
      console.error("[mobile-ink] render failed", error);
      this.showStatus(`无法打开该文件：${String(error)}`);
      return;
    }
    if (token !== this.loadToken) return;
    if (this.renderFailed) return;

    this.tiles = new TileLayer(this.tilesEl, () => this.engine?.strokes ?? []);
    this.tiles.setMetrics(this.metrics);

    this.engine = new InkEngine({
      scrollEl: this.scrollEl,
      pageEl: this.pageEl,
      liveCanvas: this.liveCanvas,
      tiles: this.tiles,
      toolState: this.toolState,
      onChange: () => this.scheduleSave(),
      decorateStroke: (stroke) => this.decorateStroke(stroke)
    });
    this.engine.setMetrics(this.metrics);
    this.engine.setZoom(1);

    const strokes = this.restoreStrokes(saved);
    this.engine.load(strokes);
    this.fitScale = this.measureFit();
    this.applyZoom(this.fitScale * (previous?.zoomFactor ?? 1));
    if (previous) {
      this.scrollEl.scrollTop = previous.top * this.zoom;
      this.scrollEl.scrollLeft = previous.left * this.zoom;
    }
    this.tiles.sync(this.scrollEl.scrollTop / this.zoom, this.scrollEl.clientHeight / this.zoom);

    this.buildToolbar();
    this.updateToolbar();
    this.updateSaveIndicator();
    if (!this.isPdf) {
      this.markdownObserver = new ResizeObserver(() => {
        if (this.layoutFrame) return;
        this.layoutFrame = window.requestAnimationFrame(() => {
          this.layoutFrame = 0;
          this.refreshMarkdownLayout();
        });
      });
      this.markdownObserver.observe(this.bgEl);
    }
    window.requestAnimationFrame(() => this.engine?.refreshSize());

    if (!this.plugin.settings.hasShownHint) {
      this.plugin.settings.hasShownHint = true;
      void this.plugin.saveSettings();
      new Notice("用 Apple Pencil 写字，手指上下滚动。底部按钮已标注功能；点「退出」回到原生视图。", 7000);
    }

    if (this.orphans > 0) {
      new Notice(`有 ${this.orphans} 处笔迹未找到原锚点，可能停留在旧位置。`);
    }
  }

  async onUnloadFile(file: TFile): Promise<void> {
    this.loadToken++;
    this.engine?.commitActive();
    this.engine?.setInputEnabled(false);
    await this.flushSave(this.currentFile);
    this.currentFile = null;
    this.destroyEngine();
    this.disposePdf();
    this.lookupMode = false;
    this.lookupBadge = null;
    this.lookupStart = null;
    this.clearLasso(0);
    this.lastSelection = "";
    closeLookupPopup();
    window.getSelection()?.removeAllRanges();
    this.contentEl.removeClass("mia-view");
    await super.onUnloadFile(file);
  }

  onunload(): void {
    this.loadToken++;
    this.lookupMode = false;
    this.lookupBadge?.remove();
    this.lookupBadge = null;
    this.lookupStart = null;
    this.clearLasso(0);
    closeLookupPopup();
    window.getSelection()?.removeAllRanges();
    this.engine?.commitActive();
    void this.saveNow();
    this.destroyEngine();
    this.disposePdf();
    this.contentEl.removeClass("mia-view");
  }

  private buildShell(): void {
    // Obsidian's sidebar swipe handler walks up from the touch target and bails
    // out when it finds this attribute, so a resting palm cannot pull the
    // sidebars open while writing.
    this.contentEl.setAttribute("data-ignore-swipe", "true");

    this.rootEl = this.contentEl.createDiv({ cls: "mia-root" });
    this.rootEl.setAttribute("data-ignore-swipe", "true");
    this.scrollEl = this.rootEl.createDiv({ cls: "mia-scroll" });
    this.scrollEl.tabIndex = -1;
    this.pageEl = this.scrollEl.createDiv({ cls: "mia-page" });
    this.bgEl = this.pageEl.createDiv({ cls: "mia-bg" });
    this.tilesEl = this.pageEl.createDiv({ cls: "mia-tiles" });
    this.liveCanvas = this.scrollEl.createEl("canvas", { cls: "mia-live" });
    this.toolbarEl = this.rootEl.createDiv({ cls: "mia-toolbar" });
    this.saveStateEl = this.rootEl.createEl("button", {
      cls: "mia-save-state",
      attr: { type: "button", "aria-live": "polite" },
      text: "已保存"
    });
    this.saveStateEl.addEventListener("click", () => {
      void this.flushSave().catch((error) => console.error("[mobile-ink] retry failed", error));
    });
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(this.queueResize);
    this.resizeObserver.observe(this.scrollEl);

    this.scrollEl.addEventListener("scroll", () => {
      if (this.isPdf) this.queuePdfSync();
    }, { passive: true });

    this.pageEl.addEventListener("pointerdown", this.onLookupPointerDown, true);
    this.pageEl.addEventListener("pointermove", this.onLookupPointerMove, true);
    this.pageEl.addEventListener("pointerup", this.onLookupPointerUp, true);
    this.pageEl.addEventListener("pointercancel", this.onLookupPointerCancel, true);
    this.scrollEl.addEventListener("touchstart", this.onLookupTouchStart, {
      capture: true,
      passive: false
    });
    this.pageEl.addEventListener(
      "click",
      (event) => {
        if (!this.lookupMode) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("a")) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true
    );
  }

  private measureWidth(): number {
    if (!this.scrollEl) return this.pageWidth || 760;
    const available = this.scrollEl.clientWidth;
    if (available < 200) return this.pageWidth || 760;
    return Math.max(320, Math.min(760, available - 24));
  }

  private measureFit(): number {
    return Math.min(1, Math.max(0.1, (this.scrollEl.clientWidth - 24) / this.pageWidth));
  }

  private queueResize = (): void => {
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = null;
      if (!this.engine) return;
      this.engine.commitActive();
      if (!this.isPdf) {
        const fit = this.measureFit();
        const next = this.zoom * fit / this.fitScale;
        this.fitScale = fit;
        this.applyZoom(next);
      } else {
        this.queuePdfSync();
      }
      this.engine.refreshSize();
      this.updateScrollPadding();
    }, 120);
  };

  private showStatus(text: string): void {
    if (this.statusEl) this.statusEl.remove();
    this.statusEl = this.rootEl.createDiv({ cls: "mia-status", text });
  }

  private async renderMarkdown(file: TFile, token: number): Promise<void> {
    const bgEl = this.bgEl;
    const pageEl = this.pageEl;
    bgEl.addClass("markdown-preview-view", "markdown-rendered");
    if (!this.mdLayout) {
      const style = window.getComputedStyle(bgEl);
      this.mdLayout = {
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        paddingX: parseFloat(style.paddingLeft),
        paddingTop: parseFloat(style.paddingTop)
      };
    }
    bgEl.style.fontSize = this.mdLayout.fontSize;
    bgEl.style.lineHeight = this.mdLayout.lineHeight;
    bgEl.style.paddingLeft = `${this.mdLayout.paddingX}px`;
    bgEl.style.paddingRight = `${this.mdLayout.paddingX}px`;
    bgEl.style.paddingTop = `${this.mdLayout.paddingTop}px`;
    const markdown = await this.app.vault.cachedRead(file);
    await MarkdownRenderer.render(this.app, markdown, bgEl, file.path, this);
    if (token !== this.loadToken) return;

    const blockTaskToggle = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input[type="checkbox"]')) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    bgEl.addEventListener("pointerdown", blockTaskToggle, true);
    bgEl.addEventListener("click", blockTaskToggle, true);

    await nextFrame();
    await nextFrame();
    await waitForImages(bgEl);
    try {
      await document.fonts.ready;
    } catch {
      /* ignore */
    }
    await nextFrame();
    if (token !== this.loadToken) return;

    const height = Math.max(640, Math.ceil(bgEl.scrollHeight));
    pageEl.style.height = `${height}px`;
    this.metrics = { width: this.pageWidth, height };
    this.blocks = buildBlocks(bgEl, pageEl, this.zoom);
  }

  private async renderPdf(file: TFile, token: number): Promise<void> {
    const bgEl = this.bgEl;
    const pageEl = this.pageEl;
    bgEl.addClass("mia-pdf-bg");
    this.showStatus("正在解析 PDF…");
    let pdfjs: any;
    try {
      pdfjs = await loadPdfJs();
    } catch (error) {
      if (token === this.loadToken) {
        this.renderFailed = true;
        this.showStatus("当前 Obsidian 版本无法加载 PDF 引擎，请升级到 1.8 以上。");
      }
      console.error("[mobile-ink] loadPdfJs failed", error);
      return;
    }
    if (token !== this.loadToken) return;

    const data = new Uint8Array(await this.app.vault.readBinary(file));
    if (token !== this.loadToken) return;
    const doc = await pdfjs.getDocument({
      data,
      isEvalSupported: false,
      cMapUrl: "/lib/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/lib/pdfjs/standard_fonts/"
    }).promise;
    if (token !== this.loadToken) {
      void doc.destroy();
      return;
    }

    const pages: PdfPage[] = [];
    let top = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      if (token !== this.loadToken) {
        void doc.destroy();
        return;
      }
      const page = await doc.getPage(i);
      if (token !== this.loadToken) {
        void doc.destroy();
        return;
      }
      const base = page.getViewport({ scale: 1 });
      const scale = this.pageWidth / Math.max(1, base.width);
      const viewport = page.getViewport({ scale });
      const height = Math.ceil(viewport.height);

      const el = bgEl.createDiv({ cls: "mia-pdf-page" });
      el.style.top = `${top}px`;
      el.style.width = `${this.pageWidth}px`;
      el.style.height = `${height}px`;
      const canvas = el.createEl("canvas", { cls: "mia-pdf-canvas" });
      canvas.style.width = `${this.pageWidth}px`;
      canvas.style.height = `${height}px`;

      pages.push({
        num: i,
        top,
        width: this.pageWidth,
        height,
        el,
        canvas,
        page,
        baseScale: scale,
        rendered: false,
        rendering: false,
        renderToken: 0,
        task: null,
        textItems: null
      });

      top += height + PAGE_GAP;
      if (i % 10 === 0) await nextFrame();
    }

    if (token !== this.loadToken) {
      void doc.destroy();
      return;
    }

    const totalHeight = Math.max(640, top);
    this.pdfDoc = doc;
    this.pdfPages = pages;
    pageEl.style.height = `${totalHeight}px`;
    this.metrics = {
      width: this.pageWidth,
      height: totalHeight,
      pageTops: pages.map((p) => p.top),
      pageHeights: pages.map((p) => p.height)
    };

    if (this.statusEl) {
      this.statusEl.remove();
      this.statusEl = null;
    }

    this.syncPdfPages();
  }

  private refreshMarkdownLayout(): void {
    if (!this.engine || this.isPdf) return;
    const blocks = buildBlocks(this.bgEl, this.pageEl, this.zoom);
    const height = Math.max(640, Math.ceil(this.bgEl.scrollHeight));
    const changed = Math.abs(height - this.metrics.height) > 1 || blocks.length !== this.blocks.length ||
      blocks.some((block, index) => {
        const previous = this.blocks[index];
        return !previous || block.fp !== previous.fp || Math.abs(block.top - previous.top) > 0.5 ||
          Math.abs(block.left - previous.left) > 0.5 || Math.abs(block.height - previous.height) > 0.5;
      });
    if (!changed) return;
    this.engine.commitActive();
    this.blocks = blocks;
    let moved = false;
    let orphans = 0;
    for (const stroke of this.engine.strokes) {
      if (!stroke.anchor || !stroke.pts.length) continue;
      const position = resolveAnchor(stroke.anchor, blocks);
      if (!position) { orphans++; continue; }
      const dx = position.x - stroke.pts[0].x;
      const dy = position.y - stroke.pts[0].y;
      if (Math.abs(dx) <= 0.25 && Math.abs(dy) <= 0.25) continue;
      for (const point of stroke.pts) { point.x += dx; point.y += dy; }
      moved = true;
    }
    if (orphans > 0 && orphans !== this.orphans) new Notice(`有 ${orphans} 处笔迹未找到原锚点，已保留旧位置。`);
    this.orphans = orphans;
    this.pageEl.style.height = `${height}px`;
    this.metrics = { width: this.pageWidth, height };
    this.engine.setMetrics(this.metrics);
    this.tiles?.setMetrics(this.metrics);
    this.tiles?.invalidateGeometry();
    this.tiles?.sync(this.scrollEl.scrollTop / this.zoom, this.scrollEl.clientHeight / this.zoom);
    if (moved) this.scheduleSave();
  }

  private queuePdfSync(): void {
    if (this.pdfScrollRaf) return;
    this.pdfScrollRaf = window.requestAnimationFrame(() => {
      this.pdfScrollRaf = 0;
      this.syncPdfPages();
      this.updatePdfLabel();
    });
  }

  private syncPdfPages(): void {
    if (!this.isPdf || this.pdfPages.length === 0) return;
    const top = this.scrollEl.scrollTop / this.zoom - 320;
    const bottom = top + this.scrollEl.clientHeight / this.zoom + 640;
    const visible: PdfPage[] = [];

    for (const page of this.pdfPages) {
      if (page.top < bottom && page.top + page.height > top) {
        visible.push(page);
        void this.renderPdfPage(page);
      }
    }

    for (const page of this.pdfPages) {
      if (page.rendered && !visible.includes(page)) {
        this.releasePdfPage(page);
      }
    }
  }

  private async renderPdfPage(item: PdfPage): Promise<void> {
    if (item.rendered || item.rendering) return;
    if (!item.textItems) void this.pdfTextFor(item);
    item.rendering = true;
    const token = ++item.renderToken;
    let dpr = Math.min((window.devicePixelRatio || 1) * Math.min(this.zoom, 2), 2.5);
    const maxDimension = 4096;
    if (item.height * dpr > maxDimension) dpr = maxDimension / item.height;
    const pixelBudget = 8_000_000;
    const area = item.width * item.height * dpr * dpr;
    if (area > pixelBudget) dpr = Math.sqrt(pixelBudget / (item.width * item.height));
    dpr = Math.max(0.75, dpr);
    const viewport = item.page.getViewport({ scale: item.baseScale * dpr });
    item.canvas.width = Math.max(1, Math.round(viewport.width));
    item.canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = item.canvas.getContext("2d");
    if (!ctx) {
      item.rendering = false;
      return;
    }

    let task: any = null;
    try {
      task = item.page.render({ canvasContext: ctx, viewport, intent: "display" });
      item.task = task;
      await task.promise;
      if (token !== item.renderToken || item.canvas.width <= 1) return;
      item.rendered = true;
      item.el.addClass("is-rendered");
    } catch (error) {
      if (token === item.renderToken) {
        console.error("[mobile-ink] pdf page render failed", item.num, error);
      }
    } finally {
      if (item.task === task) {
        item.task = null;
        item.rendering = false;
      }
    }
  }

  private releasePdfPage(item: PdfPage): void {
    item.renderToken++;
    item.rendering = false;
    if (item.task) {
      try {
        item.task.cancel();
      } catch {
        /* ignore */
      }
      item.task = null;
    }
    item.canvas.width = 1;
    item.canvas.height = 1;
    item.rendered = false;
    item.el.removeClass("is-rendered");
  }

  private resetPdfRenders(): void {
    for (const page of this.pdfPages) this.releasePdfPage(page);
    this.syncPdfPages();
  }

  private disposePdf(): void {
    if (this.pdfScrollRaf) {
      window.cancelAnimationFrame(this.pdfScrollRaf);
      this.pdfScrollRaf = 0;
    }
    for (const page of this.pdfPages) this.releasePdfPage(page);
    this.pdfPages = [];
    if (this.pdfDoc) {
      const doc = this.pdfDoc;
      this.pdfDoc = null;
      try {
        void doc.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  private decorateStroke(stroke: Stroke): void {
    if (stroke.pts.length === 0) return;
    if (this.isPdf) {
      stroke.page = this.pageAtY(stroke.pts[0].y);
      return;
    }
    stroke.anchor = anchorForPoint(this.blocks, stroke.pts[0].x, stroke.pts[0].y);
  }

  private pageAtY(y: number): number {
    for (let i = 0; i < this.pdfPages.length; i++) {
      const page = this.pdfPages[i];
      if (y >= page.top && y <= page.top + page.height) return page.num;
    }
    let best = 1;
    let bestDistance = Infinity;
    for (const page of this.pdfPages) {
      const center = page.top + page.height / 2;
      const distance = Math.abs(center - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = page.num;
      }
    }
    return best;
  }

  private restoreStrokes(saved: InkFile | null): Stroke[] {
    if (!saved) return [];
    let strokes = deserializeStrokes(saved.strokes);
    if (this.isPdf) {
      strokes = strokes.filter((stroke) => stroke.page <= 0 || stroke.page <= this.pdfPages.length);
    }
    const sx = this.pageWidth / (saved.pageWidth || this.pageWidth);
    const oldTops = saved.pageTops ?? [];
    const oldHeights = saved.pageHeights ?? [];

    for (const stroke of strokes) {
      if (this.isPdf && stroke.page > 0) {
        const oldTop = oldTops[stroke.page - 1] ?? 0;
        const oldHeight = oldHeights[stroke.page - 1] ?? this.metrics.pageHeights?.[stroke.page - 1] ?? 1;
        const newTop = this.metrics.pageTops?.[stroke.page - 1] ?? 0;
        const newHeight = this.metrics.pageHeights?.[stroke.page - 1] ?? oldHeight;
        const sy = newHeight / Math.max(1, oldHeight);
        for (const pt of stroke.pts) {
          pt.x *= sx;
          pt.y = newTop + (pt.y - oldTop) * sy;
        }
        continue;
      }

      for (const pt of stroke.pts) {
        pt.x *= sx;
        pt.y *= sx;
      }
      if (stroke.anchor) {
        stroke.anchor.dx *= sx;
        stroke.anchor.dy *= sx;
      }
    }

    if (!this.isPdf) {
      for (const stroke of strokes) {
        if (!stroke.anchor || stroke.pts.length === 0) continue;
        const position = resolveAnchor(stroke.anchor, this.blocks);
        if (!position) {
          this.orphans++;
          continue;
        }
        const dx = position.x - stroke.pts[0].x;
        const dy = position.y - stroke.pts[0].y;
        if (dx !== 0 || dy !== 0) {
          for (const pt of stroke.pts) {
            pt.x += dx;
            pt.y += dy;
          }
        }
      }
    }

    return strokes;
  }

  private scheduleSave(): void {
    this.savePending = true;
    this.updateSaveIndicator();
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, 700);
  }

  private async flushSave(target: TFile | null = this.currentFile): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    while (this.savePromise) {
      await this.savePromise;
    }
    await this.saveNow(target);
    if (target) {
      try {
        await this.plugin.storage.retry(target);
      } catch (error) {
        console.error("[mobile-ink] pending annotation retained for retry", error);
      }
    }
  }

  private async saveNow(target: TFile | null = this.currentFile): Promise<void> {
    if (!this.engine || !target) return;
    if (!this.savePending && this.saveTimer === null) return;
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;

    const doc: InkFile = {
      version: 1,
      kind: this.isPdf ? "pdf" : "markdown",
      source: target.path,
      pageWidth: this.pageWidth,
      pageHeight: this.metrics.height,
      pageTops: this.metrics.pageTops,
      pageHeights: this.metrics.pageHeights,
      updatedAt: Date.now(),
      mdLayout: this.mdLayout,
      strokes: serializeStrokes(this.engine.strokes)
    };

    this.savePending = false;
    const run = (async () => {
      try {
        await this.plugin.storage.save(target, doc);
        this.saveFailed = false;
      } catch (error) {
        console.error("[mobile-ink] save failed", error);
        if (!this.saveFailed) {
          this.saveFailed = true;
          new Notice("标注暂未保存，已保留待写入副本并自动重试。也可点右上角手动重试。", 7000);
        }
      }
    })();

    this.savePromise = run;
    try {
      await run;
    } finally {
      if (this.savePromise === run) this.savePromise = null;
      this.updateSaveIndicator();
    }
  }

  private updateSaveIndicator(): void {
    if (!this.saveStateEl || !this.currentFile) return;
    const state = this.savePending ? "pending" : this.plugin.storage.state(this.currentFile);
    const labels = { pending: "待保存", saving: "保存中…", error: "保存失败 · 重试", saved: "已保存" };
    this.saveStateEl.setText(labels[state]);
    this.saveStateEl.dataset.state = state;
    this.saveStateEl.setAttribute("aria-label", `${labels[state]}，点击保存或重试`);
    if (state === "saved") this.saveFailed = false;
  }

  private destroyEngine(): void {
    this.markdownObserver?.disconnect();
    this.markdownObserver = null;
    if (this.layoutFrame) window.cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    if (this.engine) {
      this.engine.destroy();
      this.engine = null;
    }
    if (this.tiles) {
      this.tiles.destroy();
      this.tiles = null;
    }
  }

  private applyZoom(next: number): void {
    const value = clamp(next, Math.min(0.5, this.fitScale), 3);
    if (Math.abs(value - this.zoom) < 0.001) return;
    this.engine?.commitActive();
    const top = this.scrollEl.scrollTop / this.zoom;
    const center = this.scrollEl.getBoundingClientRect().left + this.scrollEl.clientWidth / 2;
    const anchorX = (center - this.pageEl.getBoundingClientRect().left) / this.zoom;
    this.zoom = value;
    this.pageEl.style.setProperty("zoom", String(value));
    this.scrollEl.scrollTop = top * value;
    this.scrollEl.scrollLeft += this.pageEl.getBoundingClientRect().left + anchorX * value - center;
    if (this.isPdf) this.resetPdfRenders();
    this.tiles?.setZoom(value);
    this.engine?.setZoom(value);
    this.tiles?.sync(this.scrollEl.scrollTop / value, this.scrollEl.clientHeight / value);
    this.updateToolbar();
  }

  private buildToolbar(): void {
    this.closeColorPopover();
    this.toolbarEl.empty();
    this.colorLabelEl = null;
    this.colorDotEl = null;
    this.colorPopoverEl = null;
    this.fabDotEl = null;
    this.fabIconEl = null;
    this.widthRange = null;
    this.widthLabel = null;
    this.zoomLabel = null;
    this.pageLabel = null;

    const row = this.toolbarEl.createDiv({ cls: "mia-row mia-row-main" });
    const toolGroup = row.createDiv({ cls: "mia-group" });

    const addTool = (tool: Tool, icon: string, label: string, short: string) => {
      const btn = this.iconButton(
        toolGroup,
        icon,
        label,
        () => {
          if (this.lookupMode) this.setLookupMode(false);
          this.toolState.tool = tool;
          if (tool !== "highlighter" && this.toolState.width > 24) this.toolState.width = 24;
          this.closeColorPopover();
          this.updateToolbar();
          this.engine?.scheduleLive();
        },
        short
      );
      btn.dataset.tool = tool;
    };

    addTool("pen", "pencil", "画笔", "画笔");
    addTool("highlighter", "highlighter", "荧光笔", "荧光笔");
    addTool("eraser", "eraser", "橡皮（整笔擦除）", "橡皮");

    const colorBtn = row.createEl("button", {
      cls: "mia-btn mia-color-btn",
      attr: { type: "button", "aria-label": "选择颜色和粗细", title: "颜色与粗细" }
    });
    this.colorDotEl = colorBtn.createSpan({ cls: "mia-color-dot" });
    this.colorLabelEl = colorBtn.createSpan({ cls: "mia-btn-label", text: "颜色" });
    colorBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleColorPopover();
    });

    this.lookupLabelEl = null;
    if (this.plugin.settings.enableLookup) {
      const lookupGroup = row.createDiv({ cls: "mia-group" });
      const lookupBtn = this.iconButton(
        lookupGroup,
        "text-select",
        "选词：点单词直接查，圈住一段查整段",
        () => this.toggleLookupMode(),
        "选词"
      );
      lookupBtn.dataset.select = "1";
      this.lookupLabelEl = lookupBtn.querySelector<HTMLElement>(".mia-btn-label");
      this.iconButton(
        lookupGroup,
        "book-open",
        "查词 / 翻译（手动输入或粘贴）",
        () => this.openLookup(),
        "查词"
      );
    }
    this.builtLookupEnabled = this.plugin.settings.enableLookup;

    const historyGroup = row.createDiv({ cls: "mia-group" });
    this.iconButton(historyGroup, "undo-2", "撤销", () => {
      this.engine?.undo();
      this.updateToolbar();
    }, "撤销");
    this.iconButton(historyGroup, "redo-2", "重做", () => {
      this.engine?.redo();
      this.updateToolbar();
    }, "重做");

    const tail = row.createDiv({ cls: "mia-group mia-tail" });
    this.iconButton(tail, "more-horizontal", "更多操作", () => this.openMoreMenu(), "更多");
    this.iconButton(tail, "chevron-down", "收起工具栏", () => this.setToolbarCollapsed(true), "收起");

    const fab = this.toolbarEl.createEl("button", {
      cls: "mia-fab",
      attr: { type: "button", "aria-label": "展开工具栏", title: "展开工具栏" }
    });
    this.fabIconEl = fab.createSpan({ cls: "mia-fab-icon" });
    this.fabDotEl = fab.createSpan({ cls: "mia-fab-dot" });
    fab.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.setToolbarCollapsed(false);
    });

    this.buildColorPopover();
    this.toolbarEl.toggleClass("is-collapsed", Boolean(this.plugin.settings.toolbarCollapsed));
    this.updateToolbar();

    window.requestAnimationFrame(() => this.updateScrollPadding());
  }

  private buildColorPopover(): void {
    const pop = this.toolbarEl.createDiv({ cls: "mia-popover" });
    this.colorPopoverEl = pop;
    pop.addEventListener("pointerdown", (event) => event.stopPropagation());

    pop.createDiv({ cls: "mia-popover-title", text: "颜色与粗细" });

    const grid = pop.createDiv({ cls: "mia-color-grid" });
    for (const color of COLORS) {
      const name = COLOR_NAMES[color] ?? color;
      const btn = grid.createEl("button", {
        cls: "mia-color",
        attr: { type: "button", "aria-label": `颜色 ${name}`, title: name }
      });
      btn.style.setProperty("--swatch", color);
      btn.style.backgroundColor = color;
      btn.style.backgroundImage = "none";
      btn.dataset.color = color;
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.applyColor(color);
      });
    }

    const widthRow = pop.createDiv({ cls: "mia-popover-row" });
    widthRow.createSpan({ cls: "mia-group-label", text: "粗细" });
    const range = widthRow.createEl("input", {
      attr: { type: "range", min: "1", max: "48", step: "0.5", "aria-label": "笔宽" }
    });
    const valueLabel = widthRow.createSpan({ cls: "mia-width-value" });
    range.addEventListener("input", () => {
      const value = Number(range.value);
      if (this.lookupMode) this.setLookupMode(false);
      if (this.toolState.tool === "highlighter") {
        this.toolState.highlighterWidth = value;
      } else {
        this.toolState.width = value;
        this.toolState.tool = "pen";
      }
      valueLabel.setText(String(value));
      this.updateToolbar();
    });
    this.widthRange = range;
    this.widthLabel = valueLabel;
  }

  private applyColor(color: string): void {
    if (this.lookupMode) this.setLookupMode(false);
    if (this.toolState.tool === "highlighter") {
      this.toolState.highlighterColor = color;
    } else {
      this.toolState.color = color;
      if (this.toolState.tool === "eraser") this.toolState.tool = "pen";
    }
    this.updateToolbar();
  }

  private toggleColorPopover(): void {
    if (this.colorPopoverEl?.hasClass("is-open")) {
      this.closeColorPopover();
      return;
    }
    this.openColorPopover();
  }

  private openColorPopover(): void {
    const pop = this.colorPopoverEl;
    if (!pop) return;
    this.closeColorPopover();
    pop.addClass("is-open");

    const onDocPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && (pop.contains(target) || target.closest(".mia-color-btn"))) return;
      this.closeColorPopover();
    };
    window.setTimeout(() => {
      document.addEventListener("pointerdown", onDocPointerDown, true);
    }, 0);
    this.colorOutsideHandler = onDocPointerDown;
  }

  private closeColorPopover(): void {
    this.colorPopoverEl?.removeClass("is-open");
    if (this.colorOutsideHandler) {
      document.removeEventListener("pointerdown", this.colorOutsideHandler, true);
      this.colorOutsideHandler = null;
    }
  }

  private setToolbarCollapsed(collapsed: boolean): void {
    if (collapsed) this.closeColorPopover();
    this.toolbarEl.toggleClass("is-collapsed", collapsed);
    this.plugin.settings.toolbarCollapsed = collapsed;
    void this.plugin.saveSettings();
    window.requestAnimationFrame(() => this.updateScrollPadding());
  }

  private openMoreMenu(): void {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle("立即保存 / 重试").setIcon("save")
      .onClick(() => void this.flushSave()));

    menu.addItem((item) =>
      item.setTitle("清空全部标注").setIcon("trash-2").onClick(() => {
        this.engine?.clear();
        this.updateToolbar();
      })
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle(`放大（${Math.round(this.zoom * 100)}%）`).setIcon("zoom-in").onClick(() => {
        this.applyZoom(this.zoom + 0.2);
      })
    );
    menu.addItem((item) =>
      item.setTitle("缩小").setIcon("zoom-out").onClick(() => this.applyZoom(this.zoom - 0.2))
    );
    menu.addItem((item) => item.setTitle("适合窗口宽度").setIcon("maximize")
      .onClick(() => this.applyZoom(this.fitScale)));
    if (this.isPdf) {
      menu.addItem((item) => item.setTitle("上一页").setIcon("chevron-up").onClick(() => this.goToPage(-1)));
      menu.addItem((item) => item.setTitle("下一页").setIcon("chevron-down").onClick(() => this.goToPage(1)));
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("按锚点重新加载").setIcon("refresh-cw").onClick(() => {
        const file = this.currentFile ?? this.file;
        if (file) void this.onLoadFile(file);
      })
    );
    menu.addItem((item) =>
      item.setTitle("退出手写标注").setIcon("x").onClick(() => this.exitView())
    );

    const rect = this.toolbarEl.getBoundingClientRect();
    menu.showAtPosition({ x: rect.right, y: rect.top - 8 });
  }

  private updateScrollPadding(): void {
    if (!this.scrollEl || !this.toolbarEl) return;
    const height = this.toolbarEl.getBoundingClientRect().height;
    if (height > 0) {
      this.scrollEl.style.paddingBottom = `${Math.ceil(height + 32)}px`;
    }
  }

  private openLookup(): void {
    const current = this.getSelectedText();
    const selection = current || this.lastSelection;
    this.lastSelection = "";
    const hint = this.isPdf
      ? "PDF 也可以直接用笔点词：点「选词」后点单词即可。扫描版没有文本层，请粘贴。"
      : "";
    new LookupModal(this.app, selection, hint).open();
  }

  private getSelectedText(): string {
    if (!this.bgEl) return "";
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return "";
    const anchor = selection.anchorNode;
    if (!anchor || !this.bgEl.contains(anchor)) return "";
    return selection.toString().trim();
  }

  private toggleLookupMode(): void {
    this.setLookupMode(!this.lookupMode);
  }

  private setLookupMode(enabled: boolean): void {
    this.lookupMode = enabled;
    this.lookupStart = null;
    this.bgEl?.toggleClass("mia-lookup-mode", enabled);
    this.engine?.setInputEnabled(!enabled);

    if (!enabled) {
      this.clearLookupMark();
      this.clearLasso(0);
      closeLookupPopup();
      window.getSelection()?.removeAllRanges();
    }

    this.updateLookupBadge();
    this.updateToolbar();

    if (enabled) {
      new Notice("选词模式：点单词直接查；用笔圈住一段文字，松手翻译整段。再点「完成」回到书写。", 5000);
    }
  }

  private updateLookupBadge(): void {
    this.lookupBadge?.remove();
    this.lookupBadge = null;
    if (this.lookupMode) {
      this.lookupBadge = this.rootEl.createDiv({
        cls: "mia-select-badge",
        text: "选词中 · 点单词直接查，圈住一段直接翻译"
      });
    }
  }

  private onLookupTouchStart = (event: TouchEvent): void => {
    if (!this.lookupMode) return;
    if (this.lookupStart && Date.now() - this.lookupStart.time > 3000) {
      this.lookupStart = null;
      this.pageEl.classList.remove("is-pen-active");
    }
    const penActive = this.lookupStart?.type === "pen";
    const penRecent = Date.now() - this.lookupPenAt < 900;
    // Palm touches must not scroll the page while the Pencil is selecting.
    if ((penActive || penRecent) && event.cancelable) {
      event.preventDefault();
    }
  };

  private onLookupPointerDown = (event: PointerEvent): void => {
    if (!this.lookupMode) return;
    if (this.lookupStart) {
      const current = this.lookupStart;
      const stale = Date.now() - current.time > 3000;
      const penReplacesTouch = event.pointerType === "pen" && current.type !== "pen";
      if (!stale && !penReplacesTouch) return;
      this.lookupStart = null;
    }
    if (event.pointerType === "mouse" && event.button !== 0) return;

    if (event.pointerType === "pen") {
      this.lookupPenAt = Date.now();
      this.pageEl.classList.add("is-pen-active");
    } else if (event.pointerType === "touch" && Date.now() - this.lookupPenAt < 900) {
      // the palm landed right after the pen; ignore it completely
      return;
    }

    this.lookupSeq += 1;
    this.lookupStart = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      time: Date.now(),
      type: event.pointerType,
      scrollTop: this.scrollEl.scrollTop,
      seq: this.lookupSeq
    };
    this.clearLasso(0);

    if (event.pointerType !== "touch") {
      // Same as the writing engine: this is what keeps the Pencil from panning
      // the page mid-gesture, which otherwise cancels the lasso halfway through.
      event.preventDefault();
      try {
        this.pageEl.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    }
  };

  private onLookupPointerMove = (event: PointerEvent): void => {
    const start = this.lookupStart;
    if (!start || event.pointerId !== start.id) return;
    start.lastX = event.clientX;
    start.lastY = event.clientY;

    if (event.pointerType === "touch") {
      // Fingers keep native scrolling; only a gesture the browser has not
      // claimed yet is treated as a selection.
      if (Math.abs(this.scrollEl.scrollTop - start.scrollTop) > 2) {
        this.clearLasso(0);
        return;
      }
    } else {
      event.preventDefault();
    }

    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
    this.ensureLasso();
    if (this.lassoPoints.length === 0) {
      this.addLassoPoint(start.x, start.y);
    }
    this.addLassoPoint(event.clientX, event.clientY);
  };

  private onLookupPointerUp = (event: PointerEvent): void => {
    const start = this.lookupStart;
    if (!start || event.pointerId !== start.id) return;
    this.lookupStart = null;
    this.releaseLookupCapture(event.pointerId);
    if (start.type === "pen") this.markPenReleased();

    if (!this.lookupMode) {
      this.clearLasso(0);
      return;
    }

    if (start.type === "touch" && Math.abs(this.scrollEl.scrollTop - start.scrollTop) > 2) {
      // the finger scrolled the page, so this was not a selection
      this.clearLasso(0);
      return;
    }

    const polygon = this.lassoPoints.slice();
    this.clearLasso(700);

    const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    const quick = Date.now() - start.time < 260;
    const pathLength = this.polygonLength(polygon);
    if (distance > 4000) return;

    // A fast little scribble is still a tap, but a circle must never become one.
    if ((distance <= 12 || (quick && distance <= 26)) && pathLength < 40) {
      void this.lookupAtPoint(event.clientX, event.clientY, start.seq);
      return;
    }

    const bounds = this.polygonBounds(polygon);
    if (!bounds) {
      void this.lookupInRange(start.x, start.y, event.clientX, event.clientY, start.seq);
      return;
    }

    const closed =
      polygon.length >= 5 &&
      pathLength > 70 &&
      Math.hypot(
        polygon[0].x - polygon[polygon.length - 1].x,
        polygon[0].y - polygon[polygon.length - 1].y
      ) <
        Math.max(30, pathLength * 0.32);

    if ((closed || bounds.height >= 22) && polygon.length >= 4) {
      void this.lookupLasso(polygon, start.seq);
      return;
    }

    void this.lookupInRange(start.x, start.y, event.clientX, event.clientY, start.seq);
  };

  private onLookupPointerCancel = (event: PointerEvent): void => {
    const start = this.lookupStart;
    if (!start || event.pointerId !== start.id) return;
    this.lookupStart = null;
    this.releaseLookupCapture(event.pointerId);
    if (start.type === "pen") this.markPenReleased();
    // A cancelled gesture usually means the page scrolled under the pen, so the
    // captured coordinates are no longer trustworthy: drop it instead of guessing.
    this.clearLasso(0);
  };

  private markPenReleased(): void {
    window.setTimeout(() => {
      if (!this.lookupStart) this.pageEl.classList.remove("is-pen-active");
    }, 700);
  }

  private polygonLength(points: Array<{ x: number; y: number }>): number {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return total;
  }

  private releaseLookupCapture(pointerId: number): void {
    try {
      if (this.pageEl.hasPointerCapture(pointerId)) {
        this.pageEl.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore */
    }
  }

  private polygonBounds(
    points: Array<{ x: number; y: number }>
  ): { left: number; top: number; width: number; height: number } | null {
    if (points.length === 0) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const point of points) {
      left = Math.min(left, point.x);
      top = Math.min(top, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    }
    return { left, top, width: right - left, height: bottom - top };
  }

  private ensureLasso(): void {
    if (this.lassoEl || !this.pageEl) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
    svg.classList.add("mia-lasso");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline") as SVGPolylineElement;
    line.setAttribute("points", "");
    svg.appendChild(line);
    this.pageEl.appendChild(svg);
    this.lassoEl = svg;
    this.lassoLine = line;
    this.lassoPoints = [];
  }

  private addLassoPoint(clientX: number, clientY: number): void {
    if (!this.lassoLine) return;
    const last = this.lassoPoints[this.lassoPoints.length - 1];
    if (last && Math.hypot(clientX - last.x, clientY - last.y) < 2) return;
    this.lassoPoints.push({ x: clientX, y: clientY });

    const rect = this.pageEl.getBoundingClientRect();
    const points: string[] = [];
    for (const point of this.lassoPoints) {
      const x = (point.x - rect.left) / this.zoom;
      const y = (point.y - rect.top) / this.zoom;
      points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    this.lassoLine.setAttribute("points", points.join(" "));
  }

  private clearLasso(delay: number): void {
    const el = this.lassoEl;
    this.lassoEl = null;
    this.lassoLine = null;
    this.lassoPoints = [];
    if (!el) return;
    if (delay > 0) {
      el.classList.add("is-fading");
      window.setTimeout(() => el.remove(), delay);
    } else {
      el.remove();
    }
  }

  private pdfWordAtClient(
    target: PdfPage,
    items: PdfTextItem[],
    clientX: number,
    clientY: number
  ): { text: string; rect: DOMRect } | null {
    const pageRect = this.pageEl.getBoundingClientRect();
    const x = (clientX - pageRect.left) / this.zoom;
    const y = (clientY - pageRect.top) / this.zoom - target.top;
    const word = wordInPdfItems(items, x, y, 8);
    if (!word) return null;

    return {
      text: word.text,
      rect: new DOMRect(
        pageRect.left + word.x * this.zoom,
        pageRect.top + (target.top + word.y) * this.zoom,
        word.width * this.zoom,
        word.height * this.zoom
      )
    };
  }

  private async lookupLasso(polygon: Array<{ x: number; y: number }>, seq: number): Promise<void> {
    if (this.isPdf) {
      const pageRect = this.pageEl.getBoundingClientRect();
      const bounds = this.polygonBounds(polygon);
      if (!bounds) {
        noticeEmptySelection();
        return;
      }

      const centerY = (bounds.top + bounds.height / 2 - pageRect.top) / this.zoom;
      const target = this.pdfPages.find(
        (item) => centerY >= item.top && centerY <= item.top + item.height
      );
      if (!target) {
        noticeEmptySelection();
        return;
      }

      const items = await this.pdfTextFor(target);
      if (seq !== this.lookupSeq) return;
      if (items.length === 0) {
        new Notice("这一页没有文本层（可能是扫描版），请用「查词」粘贴文字。", 5000);
        return;
      }

      const result = collectWordsInPolygon(
        (x, y) => this.pdfWordAtClient(target, items, x, y),
        polygon
      );
      if (!result) {
        noticeEmptySelection();
        return;
      }
      this.showLookupHit(result.text, result.rect, { translateOnly: true, mark: false });
      return;
    }

    const result = collectWordsInPolygon(
      (x, y) => wordAtExactPoint(this.bgEl, x, y),
      polygon
    );
    if (!result) {
      noticeEmptySelection();
      return;
    }
    this.showLookupHit(result.text, result.rect, { translateOnly: true, mark: false });
  }

  private async lookupAtPoint(clientX: number, clientY: number, seq: number): Promise<void> {
    if (this.isPdf) {
      const hit = await this.hitPdf(clientX, clientY);
      if (seq !== this.lookupSeq) return;
      if (!hit) return;
      this.showLookupHit(hit.text, hit.rect);
      return;
    }

    const hit = wordAtPoint(this.bgEl, clientX, clientY);
    if (!hit) return;
    this.showLookupHit(hit.text, hit.rect);
  }

  private async lookupInRange(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    seq: number
  ): Promise<void> {
    if (this.isPdf) {
      const hit = await this.hitPdf(x1, y1, x2, y2);
      if (seq !== this.lookupSeq) return;
      if (!hit) {
        noticeEmptySelection();
        return;
      }
      this.showLookupHit(hit.text, hit.rect);
      return;
    }

    const hit = textBetweenPoints(this.bgEl, x1, y1, x2, y2);
    if (hit) {
      this.showLookupHit(hit.text, hit.rect);
      return;
    }
    void this.lookupAtPoint(x1, y1, seq);
  }

  private showLookupHit(
    text: string,
    rect: DOMRect | null,
    options: { translateOnly?: boolean; mark?: boolean } = {}
  ): void {
    const value = normalizePhrase(text);
    if (!value) {
      noticeEmptySelection();
      return;
    }

    if (options.mark !== false && rect && rect.width > 0) this.markLookupRect(rect);

    const anchor = rect
      ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
      : {
          left: window.innerWidth / 2 - 40,
          top: window.innerHeight * 0.35,
          right: window.innerWidth / 2 + 40,
          bottom: window.innerHeight * 0.35 + 30
        };

    const source = this.currentFile;
    const contextBlock = rect && !this.isPdf ? this.blocks.filter((block) => {
      const box = block.el.getBoundingClientRect();
      return box.top <= rect.top + rect.height / 2 && box.bottom >= rect.top + rect.height / 2;
    }).sort((a, b) => a.height * a.width - b.height * b.width)[0] : null;
    const rawContext = contextBlock?.el.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const queryOffset = rawContext.toLowerCase().indexOf(value.toLowerCase());
    const contextStart = Math.max(0, queryOffset - 180);
    const context = rawContext.slice(contextStart, contextStart + 500);
    showLookupPopup({
      text: value,
      anchor,
      translateOnly: options.translateOnly,
      onDetail: (query) => new LookupModal(this.app, query).open(),
      onCollect: source ? (result) => this.plugin.vocabulary.add(result, source, context) : undefined,
      onClose: () => {
        if (this.plugin.settings.returnToPenAfterLookup && this.lookupMode && this.currentFile === source) {
          this.setLookupMode(false);
        }
      }
    });
  }

  private markLookupRect(rect: DOMRect): void {
    this.clearLookupMark();
    if (!this.pageEl) return;

    const pageRect = this.pageEl.getBoundingClientRect();
    const mark = this.pageEl.createDiv({ cls: "mia-lookup-mark" });
    mark.style.left = `${(rect.left - pageRect.left) / this.zoom - 2}px`;
    mark.style.top = `${(rect.top - pageRect.top) / this.zoom - 2}px`;
    mark.style.width = `${rect.width / this.zoom + 4}px`;
    mark.style.height = `${rect.height / this.zoom + 4}px`;
    this.lookupMarkEl = mark;

    window.setTimeout(() => {
      if (this.lookupMarkEl === mark) this.clearLookupMark();
    }, 2200);
  }

  private clearLookupMark(): void {
    this.lookupMarkEl?.remove();
    this.lookupMarkEl = null;
  }

  private async pdfTextFor(page: PdfPage): Promise<PdfTextItem[]> {
    if (page.textItems) return page.textItems;
    const items = await buildPdfTextItems(page.page, page.baseScale);
    page.textItems = items;
    return items;
  }

  private async hitPdf(
    clientX: number,
    clientY: number,
    endX?: number,
    endY?: number
  ): Promise<{ text: string; rect: DOMRect } | null> {
    const pageRect = this.pageEl.getBoundingClientRect();
    const localX = (clientX - pageRect.left) / this.zoom;
    const localY = (clientY - pageRect.top) / this.zoom;

    const target = this.pdfPages.find(
      (item) => localY >= item.top && localY <= item.top + item.height
    );
    if (!target) return null;

    const items = await this.pdfTextFor(target);
    if (items.length === 0) {
      new Notice("这一页没有文本层（可能是扫描版），请用「查词」粘贴文字。", 5000);
      return null;
    }

    const innerY = localY - target.top;
    const toClient = (x: number, y: number, width: number, height: number): DOMRect =>
      new DOMRect(
        pageRect.left + x * this.zoom,
        pageRect.top + (target.top + y) * this.zoom,
        width * this.zoom,
        height * this.zoom
      );

    if (endX !== undefined && endY !== undefined) {
      const endLocalX = (endX - pageRect.left) / this.zoom;
      const endLocalY = (endY - pageRect.top) / this.zoom - target.top;
      const phrase = textInPdfBox(items, localX, innerY, endLocalX, endLocalY);
      if (phrase) {
        return {
          text: phrase.text,
          rect: toClient(phrase.x, phrase.y, phrase.width, phrase.height)
        };
      }
    }

    const word = wordInPdfItems(items, localX, innerY, 6);
    if (!word) return null;
    return {
      text: word.text,
      rect: toClient(word.x, word.y, word.width, word.height)
    };
  }

  private widthRange: HTMLInputElement | null = null;
  private widthLabel: HTMLElement | null = null;
  private colorLabelEl: HTMLElement | null = null;
  private colorDotEl: HTMLElement | null = null;
  private colorPopoverEl: HTMLElement | null = null;
  private fabDotEl: HTMLElement | null = null;
  private fabIconEl: HTMLElement | null = null;
  private colorOutsideHandler: ((event: PointerEvent) => void) | null = null;
  private zoomLabel: HTMLElement | null = null;
  private pageLabel: HTMLElement | null = null;

  private iconButton(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void,
    shortLabel: string = label
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: "mia-btn",
      attr: { type: "button", "aria-label": label, title: label }
    });
    const iconEl = btn.createSpan({ cls: "mia-btn-icon" });
    let iconRendered = false;
    if (typeof setIcon === "function") {
      try {
        setIcon(iconEl, icon);
        iconRendered = Boolean(iconEl.querySelector("svg"));
      } catch (error) {
        console.error("[mobile-ink] failed to render icon", icon, error);
      }
    }
    if (!iconRendered) {
      iconEl.setText(shortLabel.slice(0, 1));
    }
    btn.createSpan({ cls: "mia-btn-label", text: shortLabel });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  private updateToolbar(): void {
    if (!this.toolbarEl) return;
    this.toolbarEl.dataset.position = this.plugin.settings.toolbarPosition;

    this.toolbarEl.querySelectorAll<HTMLElement>("[data-tool]").forEach((el) => {
      el.toggleClass("is-active", el.dataset.tool === this.toolState.tool);
    });

    this.toolbarEl.querySelectorAll<HTMLElement>("[data-color]").forEach((el) => {
      const active =
        this.toolState.tool === "highlighter"
          ? el.dataset.color === this.toolState.highlighterColor
          : el.dataset.color === this.toolState.color;
      el.toggleClass("is-active", active);
      el.setAttribute("aria-pressed", active ? "true" : "false");
    });

    if (this.colorLabelEl) {
      this.colorLabelEl.setText(this.toolState.tool === "highlighter" ? "高亮色" : "颜色");
    }

    const inkColor =
      this.toolState.tool === "highlighter"
        ? this.toolState.highlighterColor
        : this.toolState.color;
    if (this.colorDotEl) this.colorDotEl.style.backgroundColor = inkColor;
    if (this.fabDotEl) this.fabDotEl.style.backgroundColor = inkColor;
    if (this.fabIconEl) {
      const icon =
        this.toolState.tool === "highlighter"
          ? "highlighter"
          : this.toolState.tool === "eraser"
            ? "eraser"
            : "pencil";
      setIcon(this.fabIconEl, icon);
    }

    this.toolbarEl.querySelectorAll<HTMLElement>("[data-select]").forEach((el) => {
      el.toggleClass("is-active", this.lookupMode);
    });
    if (this.lookupLabelEl) {
      this.lookupLabelEl.setText(this.lookupMode ? "完成" : "选词");
    }

    const width =
      this.toolState.tool === "highlighter" ? this.toolState.highlighterWidth : this.toolState.width;
    if (this.widthRange) {
      this.widthRange.value = String(width);
      this.widthRange.max = this.toolState.tool === "highlighter" ? "48" : "24";
    }
    if (this.widthLabel) this.widthLabel.setText(String(width));
    if (this.zoomLabel) this.zoomLabel.setText(`${Math.round(this.zoom * 100)}%`);
    this.updatePdfLabel();
  }

  private updatePdfLabel(): void {
    if (!this.pageLabel || this.pdfPages.length === 0) return;
    const y = this.scrollEl.scrollTop / this.zoom + 10;
    let current = 1;
    for (const page of this.pdfPages) {
      if (page.top <= y) current = page.num;
    }
    this.pageLabel.setText(`${current} / ${this.pdfPages.length}`);
  }

  private goToPage(delta: number): void {
    if (!this.isPdf || this.pdfPages.length === 0) return;
    const y = this.scrollEl.scrollTop / this.zoom + 10;
    let index = 0;
    for (let i = 0; i < this.pdfPages.length; i++) {
      if (this.pdfPages[i].top <= y) index = i;
    }
    const next = clamp(index + delta, 0, this.pdfPages.length - 1);
    this.scrollEl.scrollTo({ top: this.pdfPages[next].top * this.zoom, behavior: "smooth" });
  }

  private exitView(): void {
    const file = this.currentFile ?? this.file;
    if (!file) return;
    void (async () => {
      await this.flushSave(file);
      const type = file.extension === "pdf" ? "pdf" : "markdown";
      await this.leaf.setViewState({ type, active: true, state: { file: file.path } });
    })();
  }
}
