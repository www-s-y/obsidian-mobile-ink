const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { load } = require("./load.cjs");

test("translation chunks respect UTF-8 bytes and preserve Chinese, emoji and punctuation", () => {
  const { splitText } = load("src/lookup/api.ts");
  for (const text of ["译".repeat(220), "中文🙂A sentence。 ".repeat(160), "x".repeat(1001), "", "👩🏽‍💻".repeat(80)]) {
    const chunks = splitText(text);
    assert.equal(chunks.join(""), text);
    for (const chunk of chunks) {
      assert.ok(Buffer.byteLength(chunk, "utf8") <= 480);
      assert.equal(chunk.includes("\ufffd"), false);
    }
  }
});

test("both providers failing publishes a final error instead of leaving the card loading", async () => {
  const { lookupWordStreaming } = load("src/lookup/card.ts", { fetch: async () => { throw Error("offline"); } });
  const updates = [];
  const result = await lookupWordStreaming("test", (value) => updates.push(value));
  assert.ok(updates.length >= 1);
  assert.ok(updates.at(-1).dictError);
  assert.ok(updates.at(-1).translationError);
  assert.equal(result.entry, null);
  assert.equal(result.translation, null);
});

test("concurrent identical translations share a request and one subscriber may cancel independently", async () => {
  let count = 0;
  let release;
  let underlyingSignal;
  const { translateText } = load("src/lookup/api.ts", { fetch: (_url, { signal }) => {
    count++; underlyingSignal = signal;
    return new Promise((resolve) => { release = () => resolve(new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: "测试" } }))); });
  } });
  const controller = new AbortController();
  const first = translateText("test", "en", "zh-CN", controller.signal);
  const firstError = assert.rejects(first, { name: "AbortError" });
  const second = translateText("test", "en", "zh-CN");
  await nextTurn();
  controller.abort();
  await firstError;
  assert.equal(underlyingSignal.aborted, false);
  release();
  assert.equal(await second, "测试");
  assert.equal(count, 1);
  assert.equal(await translateText("test", "en", "zh-CN"), "测试");
  assert.equal(count, 1);
});

test("closing the last subscriber aborts the underlying request", async () => {
  let underlyingSignal;
  const { translateText } = load("src/lookup/api.ts", { fetch: (_url, { signal }) => {
    underlyingSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  } });
  const controller = new AbortController();
  const request = translateText("test", "en", "zh-CN", controller.signal);
  const rejected = assert.rejects(request, { name: "AbortError" });
  await nextTurn();
  controller.abort();
  await rejected;
  assert.equal(underlyingSignal.aborted, true);
});

test("cache evicts least recently used entries and expires stale ones", () => {
  let now = 0;
  const { LookupCache } = load("src/lookup/cache.ts", { Date: { now: () => now } });
  const cache = new LookupCache(2, 10);
  cache.set("a", 1); cache.set("b", 2); cache.get("a"); cache.set("c", 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a").value, 1);
  now = 11;
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("c"), undefined);
});
