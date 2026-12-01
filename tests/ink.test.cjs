const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load.cjs");

const stroke = (id, y) => ({ id, tool: "pen", color: "#111", width: 3, page: 0,
  pts: [{ x: 40, y, p: 0.5, t: 0 }, { x: 100, y: y + 10, p: 0.7, t: 10 }] });

test("the tile index matches brute-force intersections before and after history array replacement", () => {
  const { TileLayer } = load("src/ink/tiles.ts");
  const { strokeBounds, boundsIntersect } = load("src/ink/render.ts");
  let strokes = Array.from({ length: 5000 }, (_, i) => stroke(`s${i}`, i * 25));
  const tiles = new TileLayer({}, () => strokes);
  for (const top of [0, 500, 508, 1024, 9990]) {
    const box = { left: 10, right: 180, top, bottom: top + 60 };
    const expected = strokes.filter((s) => boundsIntersect(strokeBounds(s), box)).map((s) => s.id);
    assert.deepEqual(Array.from(tiles.query(box), (s) => s.id), expected);
  }
  const added = stroke("new", 505);
  strokes.push(added); tiles.addStroke(added);
  assert.ok(tiles.query({ left: 0, right: 150, top: 500, bottom: 540 }).has(added));
  strokes = strokes.filter((s) => s !== added);
  assert.equal(tiles.query({ left: 0, right: 150, top: 500, bottom: 540 }).has(added), false);
  tiles.destroy();
});

test("background commit keeps a partial pen stroke exactly once and preserves undo/redo", () => {
  const handlers = new Map();
  const el = { clientWidth: 834, clientHeight: 1024, scrollTop: 0, scrollLeft: 0,
    addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener() {},
    focus() {}, setPointerCapture() {}, releasePointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const canvas = { style: {}, width: 0, height: 0 };
  const window = { devicePixelRatio: 2, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, addEventListener() {}, removeEventListener() {} };
  const { InkEngine } = load("src/ink/engine.ts", { window, performance });
  const { TileLayer } = load("src/ink/tiles.ts");
  let engine;
  const tiles = new TileLayer({}, () => engine?.strokes ?? []);
  let changes = 0;
  const toolState = { tool: "pen", color: "#111", width: 2.5, highlighterColor: "#ff0", highlighterWidth: 16, eraserRadius: 18, allowFinger: false };
  engine = new InkEngine({ scrollEl: el, pageEl: el, liveCanvas: canvas, tiles, toolState, onChange: () => changes++ });
  const event = (x, y) => ({ pointerId: 1, pointerType: "pen", button: 0, buttons: 1, pressure: 0.6, clientX: x, clientY: y,
    preventDefault() {}, stopPropagation() {} });
  handlers.get("pointerdown")(event(50, 100));
  handlers.get("pointermove")(event(80, 105));
  engine.commitActive(); engine.commitActive();
  assert.equal(engine.strokes.length, 1);
  assert.equal(engine.strokes[0].pts.length, 2);
  assert.equal(changes, 1);
  assert.equal(engine.undo(), true); assert.equal(engine.strokes.length, 0);
  assert.equal(engine.redo(), true); assert.equal(engine.strokes.length, 1);
  engine.destroy(); tiles.destroy();
  assert.equal(canvas.width * canvas.height, 1);
});
