const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { buildSync } = require("esbuild");
const root = path.resolve(__dirname, "../..");
const server = http.createServer((request, response) => {
  try {
    if (request.url === "/harness.js") {
      const result = buildSync({ entryPoints: [path.join(__dirname, "main.ts")], bundle: true,
        write: false, format: "iife", platform: "browser", target: "es2018",
        alias: { obsidian: path.join(__dirname, "mock-obsidian.ts") } });
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      response.end(result.outputFiles[0].text);
    } else if (request.url === "/styles.css") {
      response.setHeader("content-type", "text/css; charset=utf-8");
      response.end(fs.readFileSync(path.join(root, "styles.css")));
    } else {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(fs.readFileSync(path.join(__dirname, "index.html")));
    }
  } catch (error) { response.statusCode = 500; response.end(String(error)); }
});
server.listen(0, "127.0.0.1", () => console.log(`HARNESS_URL=http://127.0.0.1:${server.address().port}`));
