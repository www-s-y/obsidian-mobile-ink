const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load, TFile } = require("./load.cjs");

const doc = (updatedAt = 1) => ({
  version: 1, source: "Reading.md", kind: "markdown", pageWidth: 760,
  pageHeight: 1800, updatedAt, strokes: [{ i: "stroke", t: "pen", c: "#111", w: 2.5, p: 0, d: [120, 240, 50, 0] }]
});

function memoryVault() {
  const data = new Map();
  let fail = false;
  const adapter = {
    exists: async (path) => data.has(path),
    mkdir: async (path) => { data.set(path, null); },
    read: async (path) => data.get(path),
    write: async (path, text) => { if (fail) throw new Error("disk offline"); data.set(path, text); },
    rename: async (from, to) => { if (fail) throw new Error("disk offline"); data.set(to, data.get(from)); data.delete(from); },
    remove: async (path) => { data.delete(path); }
  };
  return { data, adapter, setFail: (value) => { fail = value; } };
}

test("failed snapshots remain owned by storage and can be retried after the originating view closes", async () => {
  const { InkStorage } = load("src/storage.ts");
  const vault = memoryVault();
  const storage = new InkStorage({ vault: { adapter: vault.adapter } }, "Ink Annotations");
  const file = new TFile("Reading.md");
  try {
    vault.setFail(true);
    await assert.rejects(storage.save(file, doc()), /disk offline/);
    assert.equal(storage.state(file), "error");
    assert.equal((await storage.load(file)).strokes[0].i, "stroke");
    vault.setFail(false);
    await storage.retry(file);
    assert.equal(storage.state(file), "saved");
    assert.equal(JSON.parse(vault.data.get(storage.pathFor(file))).strokes.length, 1);
  } finally { storage.dispose(); }
});

test("damaged and unknown sidecar formats fail closed without modifying files", async () => {
  const { InkStorage } = load("src/storage.ts");
  const vault = memoryVault();
  const storage = new InkStorage({ vault: { adapter: vault.adapter } }, "Ink Annotations");
  const file = new TFile("Reading.md");
  const target = storage.pathFor(file);
  for (const value of ["{broken", JSON.stringify({ ...doc(), version: 9 }), JSON.stringify({ ...doc(), strokes: [{ ...doc().strokes[0], d: [1] }] })]) {
    vault.data.set(target, value);
    await assert.rejects(storage.load(file));
    assert.equal(vault.data.get(target), value);
  }
  storage.dispose();
});

test("a newer staged snapshot is recovered, including when the main file is unreadable", async () => {
  const { InkStorage } = load("src/storage.ts");
  const vault = memoryVault();
  const storage = new InkStorage({ vault: { adapter: vault.adapter } }, "Ink Annotations");
  const file = new TFile("Reading.md");
  const target = storage.pathFor(file);
  vault.data.set(target, JSON.stringify(doc(1)));
  vault.data.set(target + ".tmp", JSON.stringify(doc(2)));
  assert.equal((await storage.load(file)).updatedAt, 2);
  vault.data.set(target, "damaged");
  assert.equal((await storage.load(file)).updatedAt, 2);
  storage.dispose();
});

test("serialized writes coalesce queued revisions and never overlap", async () => {
  const { WriteQueue } = load("src/write-queue.ts");
  const written = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const queue = new WriteQueue(async (value) => { written.push(value); if (value === 1) await gate; });
  const first = queue.submit(1);
  const second = queue.submit(2);
  const third = queue.submit(3);
  release();
  await Promise.all([first, second, third]);
  assert.deepEqual(written, [1, 3]);
  assert.equal(queue.pending, null);
  assert.equal(queue.state, "saved");
  queue.dispose();
});

test("automatic retry writes the latest snapshot rather than an earlier failed revision", async () => {
  let timer;
  const { WriteQueue } = load("src/write-queue.ts", { setTimeout: (callback) => { timer = callback; return 1; }, clearTimeout() {} });
  let failed = true;
  const written = [];
  const queue = new WriteQueue(async (value) => { if (failed) throw Error("offline"); written.push(value); });
  await assert.rejects(queue.submit(1));
  await assert.rejects(queue.submit(2));
  failed = false;
  timer();
  await queue.flush();
  assert.deepEqual(written, [2]);
  queue.dispose();
});

test("renaming a note migrates its sidecar and keeps strokes", async () => {
  const { InkStorage } = load("src/storage.ts");
  const vault = memoryVault();
  const storage = new InkStorage({ vault: { adapter: vault.adapter } }, "Ink Annotations");
  const oldFile = new TFile("Reading.md");
  const newFile = new TFile("English/Reading renamed.md");
  await storage.save(oldFile, doc());
  await storage.rename(newFile, oldFile.path);
  assert.equal((await storage.load(newFile)).strokes[0].i, "stroke");
  assert.equal((await storage.load(newFile)).source, newFile.path);
  assert.equal(vault.data.has(storage.pathFor(oldFile)), false);
  storage.dispose();
});

test("renaming preserves both files when the destination already has annotations", async () => {
  const { InkStorage } = load("src/storage.ts");
  const vault = memoryVault();
  const storage = new InkStorage({ vault: { adapter: vault.adapter } }, "Ink Annotations");
  const oldFile = new TFile("Reading.md");
  const newFile = new TFile("Other.md");
  await storage.save(oldFile, doc(1));
  await storage.save(newFile, { ...doc(2), source: newFile.path });
  await assert.rejects(storage.rename(newFile, oldFile.path), /已有标注/);
  assert.equal(JSON.parse(vault.data.get(storage.pathFor(oldFile))).updatedAt, 1);
  assert.equal(JSON.parse(vault.data.get(storage.pathFor(newFile))).updatedAt, 2);
  storage.dispose();
});

test("new text anchors and legacy block anchors both round-trip without changing the file schema", () => {
  const { serializeStrokes, deserializeStrokes, parseInkFile } = load("src/storage.ts");
  const text = { exact: "important", prefix: "An ", suffix: " idea.", offset: 3, dx: 2, dy: 3 };
  const strokes = [{ id: "one", tool: "pen", color: "#123", width: 2.5, page: 0,
    pts: [{ x: 12, y: 24, p: 0.5, t: 0 }],
    anchor: { fp: "p|test", path: [0], dx: 1, dy: 2, quote: "An important idea.", tag: "p", text } }];
  const encoded = serializeStrokes(strokes);
  const parsed = parseInkFile(JSON.stringify({ ...doc(), strokes: encoded }));
  const restored = deserializeStrokes(parsed.strokes);
  assert.equal(restored[0].anchor.text.exact, "important");
  assert.equal(restored[0].anchor.text.offset, 3);
  delete encoded[0].q;
  assert.equal(deserializeStrokes(encoded)[0].anchor.text, undefined);
  const malformed = { ...doc().strokes[0], a: ["p|x", "0", 0, 0], q: { ...text, exact: "" } };
  assert.throws(() => parseInkFile(JSON.stringify({ ...doc(), strokes: [malformed] })));
});
