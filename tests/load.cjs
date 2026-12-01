const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { buildSync } = require("esbuild");

class TFile {
  constructor(filePath) {
    this.path = filePath;
    this.basename = filePath.split("/").pop().replace(/\.[^.]+$/, "");
    this.extension = filePath.split(".").pop();
  }
}

const obsidian = {
  TFile, FileView: class {}, Modal: class {}, Notice: class {},
  normalizePath: (value) => value.replace(/\\/g, "/").replace(/\/+/g, "/")
};

function load(source, globals = {}) {
  const code = buildSync({
    entryPoints: [path.join(__dirname, "..", source)], bundle: true,
    write: false, platform: "node", format: "cjs", external: ["obsidian"]
  }).outputFiles[0].text;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports, require: (id) => id === "obsidian" ? obsidian : require(id),
    console: { ...console, error() {} }, setTimeout, clearTimeout,
    TextEncoder, AbortController, DOMException, Response, fetch, ...globals
  });
  return module.exports;
}

module.exports = { load, TFile };
