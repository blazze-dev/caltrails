// Static server for headless checks of the web layer, with byte ranges.
//
//   node app/test/serve.mjs <web root> [port] [packs dir]
//
// Serves the web root at /, the app's node_modules at /node_modules/, and a region pack folder
// at /packs/ (default pipeline/out/norcal), so the page can run outside Capacitor.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const root = resolve(process.argv[2] ?? join(APP, "app", "dist"));
const port = Number(process.argv[3] ?? 4601);
const packs = resolve(process.argv[4] ?? join(APP, "pipeline", "out", "norcal"));

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".pbf": "application/x-protobuf",
  ".wasm": "application/wasm",
};

function resolvePath(url) {
  const path = decodeURIComponent(new URL(url, "http://x").pathname);
  const pick = (base, rest) => {
    // Inside the folder itself, never a sibling whose name only starts the same way.
    const full = normalize(join(base, rest));
    return full === base || full.startsWith(base.endsWith(sep) ? base : base + sep) ? full : null;
  };
  if (path.startsWith("/packs/")) return pick(packs, path.slice(7));
  if (path.startsWith("/node_modules/")) return pick(join(APP, "node_modules"), path.slice(14));
  return pick(root, path === "/" ? "index.html" : path.slice(1));
}

createServer((req, res) => {
  const file = resolvePath(req.url ?? "/");
  if (!file || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404).end("not found");
    return;
  }
  const size = statSync(file).size;
  const headers = {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "content-length": size });
  createReadStream(file).pipe(res);
})
  .on("error", (err) => {
    // A port still held by an earlier run would serve the wrong files: refuse instead.
    console.error(`serve.mjs: ${err.message}`);
    process.exit(98);
  })
  .listen(port, "127.0.0.1", () => console.log(`serving ${root} on http://127.0.0.1:${port}/ (packs from ${packs})`));
