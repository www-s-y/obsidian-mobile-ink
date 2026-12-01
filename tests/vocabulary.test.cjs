const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load, TFile } = require("./load.cjs");

test("vocabulary preserves source notes, serializes appends and deduplicates repeated context", async () => {
  const { Vocabulary } = load("src/lookup/vocabulary.ts");
  const source = new TFile("English.md");
  const files = new Map([[source.path, "Original note, unchanged."]]);
  const app = {
    vault: {
      getAbstractFileByPath: (path) => files.has(path) ? new TFile(path) : null,
      create: async (path, text) => { files.set(path, text); return new TFile(path); },
      process: async (file, change) => { files.set(file.path, change(files.get(file.path))); }
    },
    fileManager: { generateMarkdownLink: (file) => `[[${file.path}]]` }
  };
  const vocabulary = new Vocabulary(app);
  const result = { query: "important", kind: "word", translation: "重要的", entry: null };
  await Promise.all([vocabulary.add(result, source, "An important idea."), vocabulary.add(result, source, "An important idea."),
    vocabulary.add({ ...result, query: "context" }, source, "Read the context.")]);
  const output = files.get("Ink Vocabulary.md");
  assert.equal((output.match(/^## important$/gm) ?? []).length, 1);
  assert.ok(output.includes("## context"));
  assert.ok(output.includes("> An important idea."));
  assert.ok(output.includes("[[English.md]]"));
  assert.equal(files.get(source.path), "Original note, unchanged.");
  await assert.rejects(vocabulary.add(result, new TFile("Ink Vocabulary.md"), ""));
});
