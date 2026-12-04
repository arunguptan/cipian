import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const rootArgIndex = args.indexOf("--dir");
const portArgIndex = args.indexOf("--port");
const defaultRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const root = rootArgIndex >= 0 && args[rootArgIndex + 1]
  ? path.resolve(args[rootArgIndex + 1])
  : defaultRoot;
const port = Number(
  portArgIndex >= 0 ? args[portArgIndex + 1] : args[0] || process.env.PORT || 4173
);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".tsv": "text/tab-separated-values; charset=utf-8",
};

http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const requested = path.resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`);
  if (!requested.startsWith(root + path.sep) && requested !== path.join(root, "index.html")) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.readFile(requested, (error, content) => {
    if (error) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "Content-Type": mime[path.extname(requested)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    response.end(content);
  });
}).listen(port, "0.0.0.0", () => {
  console.log(`词篇本地预览：http://localhost:${port}`);
});
