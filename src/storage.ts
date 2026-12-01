import { App, normalizePath, TFile } from "obsidian";
import { InkFile, SerializedStroke, Stroke } from "./types";
import { hash32, round } from "./util";
import { WriteQueue, WriteState } from "./write-queue";

export class InkStorage {
  private writers = new Map<string, WriteQueue<InkFile>>();
  private listeners = new Set<(path: string) => void>();
  private moves = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(
    private readonly app: App,
    public folder: string
  ) {}

  pathFor(file: TFile): string {
    return this.pathForSource(file.path);
  }

  private pathForSource(source: string): string {
    const basename = source.slice(source.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
    const safe = basename.replace(/[\\/:*?"<>|#^]/g, "_").slice(0, 48) || "note";
    return normalizePath(`${this.folder}/${safe}-${hash32(source)}.ink.json`);
  }

  async load(file: TFile): Promise<InkFile | null> {
    const path = this.pathFor(file);
    await this.moves.get(path);
    return this.readPath(path);
  }

  private async readPath(path: string): Promise<InkFile | null> {
    const pending = this.writers.get(path)?.pending;
    if (pending) return pending;
    const adapter = this.app.vault.adapter;
    let saved: InkFile | null = null;
    let failure: unknown = null;
    for (const candidate of [path, `${path}.tmp`]) {
      if (!(await adapter.exists(candidate))) continue;
      try {
        const parsed = parseInkFile(await adapter.read(candidate));
        if (!saved || parsed.updatedAt >= saved.updatedAt) saved = parsed;
      } catch (error) {
        failure = error;
        console.error("[mobile-ink] unreadable annotation", candidate, error);
      }
    }
    if (!saved && failure) throw failure;
    return saved;
  }

  rename(file: TFile, oldSource: string): Promise<void> {
    const oldPath = this.pathForSource(oldSource);
    const target = this.pathFor(file);
    const operation = this.moveFile(file, oldPath, target);
    this.moves.set(target, operation);
    return operation.finally(() => {
      if (this.moves.get(target) === operation) this.moves.delete(target);
    });
  }

  private async moveFile(file: TFile, oldPath: string, target: string): Promise<void> {
    const oldWriter = this.writers.get(oldPath);
    if (oldWriter) await oldWriter.flush();
    const doc = await this.readPath(oldPath);
    if (!doc) return;
    const adapter = this.app.vault.adapter;
    if (await this.readPath(target)) throw new Error("新位置已有标注，已保留新旧两份数据，请勿覆盖。");
    await this.save(file, { ...doc, source: file.path });
    oldWriter?.dispose();
    this.writers.delete(oldPath);
    for (const path of [oldPath, `${oldPath}.tmp`]) {
      if (await adapter.exists(path)) await adapter.remove(path);
    }
  }

  save(file: TFile, doc: InkFile): Promise<void> {
    const target = this.pathFor(file);
    let writer = this.writers.get(target);
    if (!writer) {
      writer = new WriteQueue((value) => this.writeFile(target, value), () => {
        for (const listener of this.listeners) listener(target);
      });
      this.writers.set(target, writer);
      if (this.disposed) writer.dispose();
    }
    return writer.submit(doc);
  }

  state(file: TFile): WriteState {
    return this.writers.get(this.pathFor(file))?.state ?? "saved";
  }

  retry(file: TFile): Promise<void> {
    return this.writers.get(this.pathFor(file))?.flush() ?? Promise.resolve();
  }

  subscribe(listener: (path: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    for (const writer of this.writers.values()) writer.dispose();
    this.listeners.clear();
  }

  private async writeFile(target: string, doc: InkFile): Promise<void> {
    const adapter = this.app.vault.adapter;
    const payload = JSON.stringify(doc);
    const tmp = `${target}.tmp`;

    try {
      const folder = target.slice(0, target.lastIndexOf("/"));
      const parts = folder.split("/").filter(Boolean);
      let current = "";
      for (const part of parts) {
        current = current ? `${current}/${part}` : part;
        if (!(await adapter.exists(current))) {
          await adapter.mkdir(current);
        }
      }
      await adapter.write(tmp, payload);
      try {
        await adapter.rename(tmp, target);
      } catch {
        await adapter.write(target, payload);
        try {
          if (await adapter.exists(tmp)) await adapter.remove(tmp);
        } catch {
          /* ignore */
        }
      }
    } catch (error) {
      console.error("[mobile-ink] failed to save annotation", error);
      throw error;
    }
  }
}

/** Reject damaged or future formats before enabling edits over their sidecar. */
export function parseInkFile(raw: string): InkFile {
  const doc = JSON.parse(raw) as InkFile;
  if (!doc || doc.version !== 1 || !["markdown", "pdf"].includes(doc.kind) ||
      typeof doc.source !== "string" || !Number.isFinite(doc.updatedAt) ||
      !Number.isFinite(doc.pageWidth) || doc.pageWidth <= 0 ||
      !Number.isFinite(doc.pageHeight) || doc.pageHeight <= 0 || !Array.isArray(doc.strokes)) {
    throw new Error("标注文件格式无效或版本不受支持，已保护原文件。");
  }
  for (const stroke of doc.strokes) {
    if (!stroke || typeof stroke.i !== "string" || !stroke.i ||
        !["pen", "highlighter"].includes(stroke.t) || typeof stroke.c !== "string" ||
        !Number.isFinite(stroke.w) || stroke.w <= 0 || !Number.isInteger(stroke.p) ||
        !Array.isArray(stroke.d) || stroke.d.length === 0 || stroke.d.length % 4 !== 0 ||
        !stroke.d.every(Number.isFinite) ||
        (stroke.q !== undefined && (!stroke.a || typeof stroke.q.exact !== "string" || !stroke.q.exact ||
          typeof stroke.q.prefix !== "string" || typeof stroke.q.suffix !== "string" ||
          !Number.isInteger(stroke.q.offset) || stroke.q.offset < 0 ||
          !Number.isFinite(stroke.q.dx) || !Number.isFinite(stroke.q.dy))) ||
        (stroke.a !== undefined && (!Array.isArray(stroke.a) || typeof stroke.a[0] !== "string" ||
          typeof stroke.a[1] !== "string" || !Number.isFinite(stroke.a[2]) || !Number.isFinite(stroke.a[3])))) {
      throw new Error("标注笔迹数据损坏，已保护原文件。");
    }
  }
  if (doc.mdLayout && (typeof doc.mdLayout.fontSize !== "string" || typeof doc.mdLayout.lineHeight !== "string" ||
      !Number.isFinite(doc.mdLayout.paddingX) || doc.mdLayout.paddingX < 0 ||
      !Number.isFinite(doc.mdLayout.paddingTop) || doc.mdLayout.paddingTop < 0)) {
    throw new Error("标注版面数据损坏，已保护原文件。");
  }
  return doc;
}

export function serializeStrokes(strokes: Stroke[]): SerializedStroke[] {
  return strokes.map((stroke) => {
    const data: number[] = [];
    let prevT = 0;
    for (const pt of stroke.pts) {
      const t = Math.round(pt.t);
      data.push(Math.round(pt.x * 10), Math.round(pt.y * 10), Math.round(pt.p * 100), t - prevT);
      prevT = t;
    }
    const anchor = stroke.anchor
      ? ([
          stroke.anchor.fp,
          stroke.anchor.path.join("."),
          round(stroke.anchor.dx, 1),
          round(stroke.anchor.dy, 1),
          stroke.anchor.quote ?? "",
          stroke.anchor.tag ?? ""
        ] as [string, string, number, number, string, string])
      : undefined;

    return {
      i: stroke.id,
      t: stroke.tool,
      c: stroke.color,
      w: round(stroke.width, 2),
      p: stroke.page,
      a: anchor,
      q: stroke.anchor?.text,
      d: data
    };
  });
}

export function deserializeStrokes(items: SerializedStroke[]): Stroke[] {
  const strokes: Stroke[] = [];

  for (const item of items) {
    if (!item || !Array.isArray(item.d)) continue;
    const pts = [];
    let t = 0;
    for (let i = 0; i + 3 < item.d.length; i += 4) {
      t += item.d[i + 3];
      pts.push({
        x: item.d[i] / 10,
        y: item.d[i + 1] / 10,
        p: Math.min(1, Math.max(0, item.d[i + 2] / 100)),
        t
      });
    }
    if (pts.length === 0) continue;

    const anchor = item.a
      ? {
          fp: typeof item.a[0] === "string" ? item.a[0] : "",
          path: String(item.a[1])
            .split(".")
            .filter((part) => part !== "")
            .map((part) => Number(part))
            .filter((part) => Number.isFinite(part)),
          dx: Number.isFinite(item.a[2]) ? item.a[2] : 0,
          dy: Number.isFinite(item.a[3]) ? item.a[3] : 0,
          quote: typeof item.a[4] === "string" && item.a[4] ? item.a[4] : undefined,
          tag: typeof item.a[5] === "string" && item.a[5] ? item.a[5] : undefined,
          text: item.q
        }
      : null;

    strokes.push({
      id: typeof item.i === "string" && item.i ? item.i : Math.random().toString(36).slice(2, 10),
      tool: item.t === "highlighter" ? "highlighter" : "pen",
      color: typeof item.c === "string" && item.c ? item.c : "#111111",
      width: Number.isFinite(item.w) ? item.w : 2.5,
      page: Number.isFinite(item.p) ? item.p : 0,
      pts,
      anchor
    });
  }

  return strokes;
}
