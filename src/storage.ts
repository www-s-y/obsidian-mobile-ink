import { App, normalizePath, TFile } from "obsidian";
import { InkFile, SerializedStroke, Stroke } from "./types";
import { hash32, round } from "./util";

export class InkStorage {
  constructor(
    private readonly app: App,
    public folder: string
  ) {}

  pathFor(file: TFile): string {
    const safe = file.basename.replace(/[\\/:*?"<>|#^]/g, "_").slice(0, 48) || "note";
    return normalizePath(`${this.folder}/${safe}-${hash32(file.path)}.ink.json`);
  }

  async load(file: TFile): Promise<InkFile | null> {
    const path = this.pathFor(file);
    const adapter = this.app.vault.adapter;
    try {
      if (!(await adapter.exists(path))) return null;
      const raw = await adapter.read(path);
      const parsed = JSON.parse(raw) as InkFile;
      if (!parsed || !Array.isArray(parsed.strokes)) return null;
      return parsed;
    } catch (error) {
      console.error("[mobile-ink] failed to load annotation", error);
      return null;
    }
  }

  async save(file: TFile, doc: InkFile): Promise<void> {
    const adapter = this.app.vault.adapter;
    const target = this.pathFor(file);
    const payload = JSON.stringify(doc);
    const tmp = `${target}.tmp`;

    try {
      const folder = normalizePath(this.folder);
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
          tag: typeof item.a[5] === "string" && item.a[5] ? item.a[5] : undefined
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
