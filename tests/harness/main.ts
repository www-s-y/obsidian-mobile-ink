import { fixture, TFile } from "./mock-obsidian";
import { InkView } from "../../src/view";
import { InkStorage } from "../../src/storage";
import { Vocabulary } from "../../src/lookup/vocabulary";
import { DEFAULT_SETTINGS } from "../../src/settings";
import { anchorForPoint, buildBlocks, resolveAnchor } from "../../src/md/anchor";

const report = (name: string, passed: boolean, detail = "") => {
  const row = document.createElement("li"); row.dataset.pass = String(passed);
  row.textContent = `${passed ? "PASS" : "FAIL"} ${name} ${detail}`;
  document.querySelector("#results")!.append(row);
};

const app: any = {
  vault: {
    cachedRead: async () => fixture.markdown,
    adapter: {
      exists: async (path: string) => fixture.files.has(path),
      mkdir: async (path: string) => { fixture.files.set(path, ""); },
      read: async (path: string) => fixture.files.get(path),
      write: async (path: string, text: string) => {
        if (fixture.failWrites) throw Error("Simulated write failure");
        fixture.files.set(path, text);
      },
      rename: async (from: string, to: string) => {
        fixture.files.set(to, fixture.files.get(from)!); fixture.files.delete(from);
      },
      remove: async (path: string) => { fixture.files.delete(path); }
    },
    getAbstractFileByPath: (path: string) => fixture.files.has(path) ? new TFile(path) : null,
    create: async (path: string, text: string) => { fixture.files.set(path, text); return new TFile(path); },
    process: async (file: TFile, change: (text: string) => string) => {
      fixture.files.set(file.path, change(fixture.files.get(file.path) ?? ""));
    }
  },
  fileManager: { generateMarkdownLink: (file: TFile) => `[[${file.path}]]` }
};

window.fetch = async (_input, options) => {
  if (fixture.offline) throw Error("Simulated network failure");
  if (options?.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  const url = String(_input);
  const data = url.includes("dictionaryapi") ? [{
    word: "important", phonetic: "/ɪmˈpɔːtənt/", meanings: [{ partOfSpeech: "adjective", definitions: [
      { definition: "Having great significance or value.", example: "An important idea." },
      { definition: "Likely to have a profound effect on success." }
    ] }]
  }] : { responseStatus: 200, responseData: { translatedText: "重要的；有重大意义的。" } };
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
};

const storage = new InkStorage(app, "Ink Annotations");
const plugin: any = { settings: { ...DEFAULT_SETTINGS, hasShownHint: true }, storage,
  vocabulary: new Vocabulary(app), saveSettings: async () => {} };
const leaf: any = { app, containerEl: document.querySelector("#view"), setViewState: async () => {} };
const view: any = new InkView(leaf, plugin);
const file: any = new TFile("English Reading.md");

async function open() {
  await view.onOpen();
  await view.onLoadFile(file);
  (document.querySelector("#ready") as HTMLElement).textContent = "Ready";
}

document.querySelector("#fail-write")!.addEventListener("click", () => {
  fixture.failWrites = !fixture.failWrites;
  document.querySelector("#fail-write")!.textContent = fixture.failWrites ? "恢复写入" : "模拟写入失败";
});
document.querySelector("#offline")!.addEventListener("click", () => {
  fixture.offline = !fixture.offline;
  document.querySelector("#offline")!.textContent = fixture.offline ? "恢复网络" : "模拟断网";
});
document.querySelector("#reload")!.addEventListener("click", () => void view.onLoadFile(file));
document.querySelector("#vocabulary")!.addEventListener("click", () => {
  document.querySelector("#vocabulary-text")!.textContent = fixture.files.get("Ink Vocabulary.md") ?? "尚未收藏";
});
document.querySelector("#dock")!.addEventListener("change", (event) => {
  plugin.settings.toolbarPosition = (event.target as HTMLSelectElement).value;
  view.applySettings();
});
document.querySelector("#anchor-test")!.addEventListener("click", async () => {
  const paragraph = view.bgEl.querySelectorAll("p")[0];
  const strong = paragraph.querySelector("strong");
  const rect = strong.getBoundingClientRect();
  const pageRect = view.pageEl.getBoundingClientRect();
  const x = (rect.left + rect.width / 2 - pageRect.left) / view.zoom;
  const y = (rect.top + rect.height / 2 - pageRect.top) / view.zoom;
  const anchor = anchorForPoint(view.blocks, x, y);
  report("new ink acquires a text anchor across inline Markdown", anchor?.text?.exact === "important", JSON.stringify(anchor?.text));
  const oldPosition = resolveAnchor(anchor!, view.blocks);
  paragraph.insertBefore(document.createTextNode("A newly inserted sentence changes the start of this paragraph. "), paragraph.firstChild);
  view.blocks = buildBlocks(view.bgEl, view.pageEl, view.zoom);
  const position = resolveAnchor(anchor!, view.blocks);
  const newRect = strong.getBoundingClientRect();
  const expectedX = x + (newRect.left - rect.left) / view.zoom;
  const expectedY = y + (newRect.top - rect.top) / view.zoom;
  report("ink follows unchanged words after editing the paragraph opening", Boolean(position && Math.abs(position.x - expectedX) < 1 && Math.abs(position.y - expectedY) < 1), JSON.stringify({ position, expectedX, expectedY, oldPosition }));
  strong.textContent = "removed";
  view.blocks = buildBlocks(view.bgEl, view.pageEl, view.zoom);
  report("deleted anchor text is reported as unresolved", resolveAnchor(anchor!, view.blocks) === null);
  await view.onLoadFile(file);
});

document.querySelector("#index-test")!.addEventListener("click", () => {
  const strokes = Array.from({ length: 5000 }, (_, index) => ({
    id: `s${index}`, tool: "pen", color: "#2563eb", width: 2.5, page: 0,
    pts: [{ x: 60, y: index * 25 + 60, p: 0.5, t: 0 }, { x: 180, y: index * 25 + 70, p: 0.7, t: 10 }]
  }));
  view.engine.load(strokes);
  const start = performance.now();
  const hits = view.tiles.query({ left: 30, right: 200, top: 50, bottom: 100 });
  report("5,000-stroke index selects nearby ink", hits.size === 2, `${hits.size} candidates, ${(performance.now() - start).toFixed(2)}ms`);
  view.engine.load([]);
});

document.querySelector("#layout-test")!.addEventListener("click", async () => {
  await view.onLoadFile(file);
  const strong = view.bgEl.querySelector("strong");
  const rect = strong.getBoundingClientRect();
  const page = view.pageEl.getBoundingClientRect();
  const point = { x: (rect.left + 10 - page.left) / view.zoom, y: (rect.top + 8 - page.top) / view.zoom, p: 0.5, t: 0 };
  const anchor = anchorForPoint(view.blocks, point.x, point.y);
  const stroke = { id: "layout-fixture", tool: "pen", color: "#2f6fed", width: 3, page: 0,
    pts: [{ ...point }], anchor };
  view.engine.load([stroke]);
  const lateContent = document.createElement("div");
  lateContent.style.height = "180px";
  view.bgEl.prepend(lateContent);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const next = strong.getBoundingClientRect();
  const expected = point.y + (next.top - rect.top) / view.zoom;
  report("ink follows text after asynchronously loaded content changes layout", Math.abs(stroke.pts[0].y - expected) < 1,
    JSON.stringify({ actual: stroke.pts[0].y, expected }));
  lateContent.remove();
  await new Promise((resolve) => setTimeout(resolve, 100));
  report("removing dynamic content restores anchored ink", Math.abs(stroke.pts[0].y - point.y) < 1);
});

open().catch((error) => report("open Markdown view", false, String(error)));
