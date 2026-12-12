#!/usr/bin/env node
// Gate for app/src/shared/terrain.ts: heights read in headless Chromium (createImageBitmap and
// OffscreenCanvas, as in the WebView) must match the pipeline's dwebp sampler to a centimetre.
//
//   node apps/caltrails/app/src/shared/test/check-terrain.mjs [--terrain <pack>] [--playwright <dir>] [--port 4602]
//
// Serves the terrain pack with range requests and terrain.ts with its types stripped, then
// samples summits, the owner's track (if pulled) and one line through both.
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const terrainPath = opt("--terrain", join(APP, "pipeline/out/norcal/norcal-terrain.pmtiles"));
const playwrightDir = opt("--playwright", process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
const port = Number(opt("--port", "4602"));
const trackPath = join(APP, "native/tracks/20261128-120158.jsonl");
if (!existsSync(terrainPath)) {
  console.log(`FAIL  no terrain pack at ${terrainPath}`);
  process.exit(1);
}

const points = [
  { name: "Mount Whitney", lat: 36.5785, lon: -118.2923 },
  { name: "Half Dome", lat: 37.7459, lon: -119.5332 },
  { name: "Mount Tamalpais East Peak", lat: 37.9288, lon: -122.5778 },
  { name: "Mount Diablo", lat: 37.8817, lon: -121.9142 },
  { name: "Lassen Peak", lat: 40.4882, lon: -121.5049 },
  { name: "Yosemite Valley floor", lat: 37.7456, lon: -119.5936 },
  { name: "tile corner, Tam", lat: 37.9, lon: -122.6 },
];
if (existsSync(trackPath)) {
  const lines = readFileSync(trackPath, "utf8").trim().split("\n");
  for (let i = 0; i < lines.length; i += Math.floor(lines.length / 20)) {
    const f = JSON.parse(lines[i]);
    points.push({ name: `track fix ${i}`, lat: f.lat, lon: f.lon });
  }
}
const line = [
  [-119.5936, 37.7456],
  [-119.5332, 37.7459],
  [-118.2923, 36.5785],
];

const { Terrain } = await import(join(APP, "pipeline/lib/terrain.mjs"));
const node = new Terrain(terrainPath, 12);
await node.loadAll(new Set(points.map((p) => node.tileOf(p.lon, p.lat))));
const want = points.map((p) => node.sampleLoaded(p.lon, p.lat));

const terrainJs = stripTypeScriptTypes(readFileSync(join(HERE, "../terrain.ts"), "utf8"));
const pmtilesJs = readFileSync(join(APP, "node_modules/pmtiles/dist/pmtiles.js"), "utf8");
const page = `<!doctype html><meta charset="utf-8"><script src="/pmtiles.js"></script>
<script type="module">
import { TerrainSampler } from "/terrain.js";
const pts = ${JSON.stringify(points)};
const t0 = performance.now();
const s = new TerrainSampler(new pmtiles.PMTiles(location.origin + "/terrain.pmtiles"));
const got = [];
for (const p of pts) got.push(await s.sample(p.lat, p.lon));
const t1 = performance.now();
const prof = await s.sampleLine(${JSON.stringify(line)}, 10);
const t2 = performance.now();
window.result = { got, ms: t1 - t0, profile: { n: prof.length, last: prof[prof.length - 1], nulls: prof.filter((p) => p.e == null).length, monotonic: prof.every((p, i) => !i || p.d > prof[i - 1].d), max: Math.max(...prof.map((p) => p.e ?? -1e9)) }, lineMs: t2 - t1 };
</script>`;

const size = statSync(terrainPath).size;
const server = createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  if (req.url === "/terrain.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(terrainJs);
  if (req.url === "/pmtiles.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(pmtilesJs);
  if (req.url === "/terrain.pmtiles") {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(m ? 206 : 200, {
      "content-type": "application/octet-stream",
      "accept-ranges": "bytes",
      "content-length": end - start + 1,
      ...(m ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    });
    return createReadStream(terrainPath, { start, end }).pipe(res);
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(port, "127.0.0.1", r));

const { chromium } = await import(join(playwrightDir, "index.mjs"));
const browser = await chromium.launch();
let failed = 0;
try {
  const tab = await browser.newPage();
  const errors = [];
  tab.on("pageerror", (e) => errors.push(e.message));
  await tab.goto(`http://127.0.0.1:${port}/`);
  await tab.waitForFunction(() => window.result || false, null, { timeout: 60_000 });
  const r = await tab.evaluate(() => window.result);
  let worst = 0;
  points.forEach((p, i) => {
    const diff = Math.abs((r.got[i] ?? NaN) - want[i]);
    worst = Math.max(worst, Number.isFinite(diff) ? diff : Infinity);
    if (i < 7) console.log(`${p.name.padEnd(26)} browser ${r.got[i]?.toFixed(2).padStart(8)} m   pipeline ${want[i].toFixed(2).padStart(8)} m`);
  });
  const ok = worst <= 0.01 && !errors.length;
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${points.length} points, largest difference ${worst.toFixed(4)} m (limit 0.01)${errors.length ? `; page errors: ${errors.join("; ")}` : ""}`);
  console.log(`note  ${points.length} samples in ${r.ms.toFixed(0)} ms from a cold cache, headless Chromium on the Mac`);
  const p = r.profile;
  const lineOk = p.monotonic && p.nulls === 0 && p.n > 1000 && Math.abs(p.max - want[0]) < 30;
  if (!lineOk) failed++;
  console.log(`${lineOk ? "pass" : "FAIL"}  sampleLine: ${p.n} points every 10 m over ${(p.last.d / 1000).toFixed(1)} km in ${r.lineMs.toFixed(0)} ms, ${p.nulls} without height, highest ${p.max.toFixed(1)} m`);
} finally {
  await browser.close();
  server.close();
  await node.close();
}
console.log(failed ? `${failed} FAILED` : "all checks pass");
process.exit(failed ? 1 : 0);
