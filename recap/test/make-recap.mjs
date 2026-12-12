#!/usr/bin/env node
// Makes test recap folders r/<id>/ on disk with the app's real share module, from replayed
// curated hikes, never the owner's own tracks: fixes synthesized along c-goga-gerbode-valley-loop-trail
// from the pack's geometry file at a walking pace, 2 s apart, accuracy 5 m. Stats, tiles, photos
// and og.png all come from buildRecap running in headless Chromium, so og.png is the in-page
// renderer's. Photos are app/test/fixtures/photo.jpg. Four fixtures:
//
//   main     the loop with stops of 2, 6 and 10 minutes, one photo the owner named, one left
//            "Photo 2", and a waypoint left "Waypoint 1"
//   photos40 the loop with 40 photos and a waypoint
//   noelev   the loop with no barometer and no terrain: no elevation at all
//   long     the loop walked twice, 16 km, past the flyover's 90 s cap
//
//   node recap/test/make-recap.mjs <playwright module> <out dir> [packs dir]
//
// Writes <out>/r/<id>/... per fixture and <out>/recap.json: the main fixture's { id, dir, files,
// bytes, kinds, tiles } at the top, every fixture's { id, dir } under `fixtures`.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../.."); // apps/caltrails
const [playwrightPath, outArg, packsArg] = process.argv.slice(2);
if (!playwrightPath || !outArg) {
  console.error("usage: node recap/test/make-recap.mjs <playwright module> <out dir> [packs dir]");
  process.exit(2);
}
const OUT = resolve(outArg);
const PACKS = resolve(packsArg ?? join(APP, "pipeline/out/norcal"));
const HIKE = "c-goga-gerbode-valley-loop-trail";
const PORT = 4621;

// ---- the replayed hike ---------------------------------------------------------------------------

function decode(s) {
  const out = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let b;
    do {
      b = s.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < s.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}

const R = 6371008.8;
const RAD = Math.PI / 180;
const hav = (a, b) => {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

function geometryLine() {
  const lines = readFileSync(join(PACKS, "norcal-geometry.jsonl"), "utf8").split("\n");
  const rec = lines.map((l) => (l.includes(`"${HIKE}"`) ? JSON.parse(l) : null)).find((r) => r?.id === HIKE);
  if (!rec) throw new Error(`${HIKE} is not in the pack's geometry file`);
  return rec.lines.flatMap((l) => decode(l));
}

function searchRecord() {
  const search = JSON.parse(readFileSync(join(PACKS, "norcal-search.json"), "utf8"));
  return search.hikes.find((h) => h.id === HIKE);
}

/** Fixes every 2 s at 1.35 m/s along the line, a little sideways wander, and two rests. */
function replay(line, rests) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + hav(line[i - 1], line[i]));
  const total = cum[cum.length - 1];
  let seg = 1;
  const at = (d) => {
    while (seg < cum.length - 1 && cum[seg] < d) seg++;
    const i = seg;
    const f = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
    const a = line[i - 1];
    const b = line[i];
    const brg = Math.atan2((b[0] - a[0]) * Math.cos(a[1] * RAD), b[1] - a[1]);
    return { lon: a[0] + (b[0] - a[0]) * f, lat: a[1] + (b[1] - a[1]) * f, brg };
  };
  // Saturday 28 November 2026, 09:12 in San Francisco (UTC-8).
  const t0 = Date.UTC(2026, 10, 28, 17, 12, 0);
  const stops = rests.map((r) => ({ at: r.share * total, s: r.s }));
  const fixes = [];
  let t = t0;
  let d = 0;
  let k = 0;
  const push = (p, wobble) => {
    // Up to 1.5 m off the line, smooth, so the stats see a person and not a ruler.
    const side = Math.sin(k / 9) * 1.2 + Math.sin(k / 3.7) * 0.3 + wobble;
    const dx = Math.cos(p.brg) * side;
    const dy = -Math.sin(p.brg) * side;
    fixes.push({ t, lat: +(p.lat + dy / (R * RAD)).toFixed(7), lon: +(p.lon + dx / (R * RAD * Math.cos(p.lat * RAD))).toFixed(7), acc: 5, spd: 1.35, brg: +(((p.brg / RAD) + 360) % 360).toFixed(1) });
    k++;
    t += 2000;
  };
  while (d <= total) {
    push(at(d), 0);
    const rest = stops.find((r) => d < r.at && d + 2.7 >= r.at);
    if (rest) for (let s = 0; s < rest.s; s += 2) push(at(d), Math.sin(s) * 0.4);
    d += 2.7;
  }
  return { fixes, total, t0, stopped: t };
}

const fixAt = (fixes, share) => fixes[Math.round(share * (fixes.length - 1))];
const mark = (kind, f, name) => ({ kind, t: f.t, lat: f.lat, lon: f.lon, acc: 5, alt: null, name, ...(kind === "photo" ? { file: "/fixture-photo.jpg" } : {}) });

// ---- run ---------------------------------------------------------------------------------------

const loop = geometryLine();
const search = searchRecord();
const match = { id: HIKE, name: search?.name ?? "Gerbode Valley Loop Trail", park: search?.park ?? null };

function fixture(name, { line, rests, title, marks, noTerrain = false }) {
  const { fixes, total, t0, stopped } = replay(line, rests);
  return {
    name,
    total,
    fx: {
      title,
      match,
      noTerrain,
      summary: { hikeId: "20261128-091200", source: "recorded", title, notes: null, trimStart: null, trimEnd: null, startedAt: t0, stoppedAt: stopped, fixes: fixes.length, bytes: 0, recording: false, activity: "hike" },
      fixes,
      marks: marks(fixes),
    },
  };
}

const FIXTURES = [
  fixture("main", {
    line: loop,
    rests: [
      { share: 0.3, s: 120 },
      { share: 0.55, s: 360 },
      { share: 0.8, s: 600 },
    ],
    title: "Gerbode Valley Loop",
    marks: (f) => [mark("photo", fixAt(f, 0.27), "Hawk Hill view"), mark("waypoint", fixAt(f, 0.5), "Waypoint 1"), mark("photo", fixAt(f, 0.72), "Photo 2")],
  }),
  fixture("photos40", {
    line: loop,
    rests: [{ share: 0.5, s: 180 }],
    title: "Gerbode Valley Loop, forty photos",
    marks: (f) => [...Array.from({ length: 40 }, (_, i) => mark("photo", fixAt(f, 0.02 + (0.96 * i) / 39), `Photo ${i + 1}`)), mark("waypoint", fixAt(f, 0.5), "Waypoint 1")],
  }),
  fixture("noelev", {
    line: loop,
    rests: [{ share: 0.5, s: 180 }],
    title: "Gerbode Valley Loop, no elevation",
    marks: (f) => [mark("photo", fixAt(f, 0.4), "Photo 1"), mark("waypoint", fixAt(f, 0.6), "Lunch spot")],
    noTerrain: true,
  }),
  fixture("long", {
    line: [...loop, ...loop.slice(1)],
    rests: [{ share: 0.5, s: 300 }],
    title: "Gerbode Valley Loop, twice round",
    marks: (f) => [mark("photo", fixAt(f, 0.25), "Photo 1"), mark("photo", fixAt(f, 0.75), "Photo 2")],
  }),
];

// The harness: the real share module bundled by Vite, the app's public folder for fonts and map assets.
const harnessOut = join(OUT, "harness");
rmSync(harnessOut, { recursive: true, force: true });
const { build } = await import(join(APP, "node_modules/vite/dist/node/index.js"));
await build({
  configFile: false,
  logLevel: "warn",
  root: join(HERE, "harness"),
  base: "/",
  publicDir: join(APP, "app/public"),
  build: { outDir: harnessOut, emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 4000 },
});
copyFileSync(join(APP, "app/test/fixtures/photo.jpg"), join(harnessOut, "fixture-photo.jpg"));

const server = spawn(process.execPath, [join(APP, "app/test/serve.mjs"), harnessOut, String(PORT), PACKS], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 700));

const { chromium } = await import(resolve(playwrightPath));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const logs = [];
page.on("console", (m) => logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.harnessReady === true);
rmSync(join(OUT, "r"), { recursive: true, force: true });

const mb = (n) => (n / 1048576).toFixed(2);
const made = {};
let main = null;
for (const f of FIXTURES) {
  const result = await page.evaluate((fx) => window.makeRecap(fx), f.fx);
  const dir = join(OUT, "r", result.id);
  let bytes = 0;
  const kinds = { base: { files: 0, bytes: 0 }, terrain: { files: 0, bytes: 0 }, photos: { files: 0, bytes: 0 }, other: { files: 0, bytes: 0 } };
  for (const [path, b64] of result.files) {
    const buf = Buffer.from(b64, "base64");
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buf);
    bytes += buf.length;
    const kind = path.startsWith("base/") ? "base" : path.startsWith("terrain/") ? "terrain" : path.startsWith("photos/") ? "photos" : "other";
    kinds[kind].files++;
    kinds[kind].bytes += buf.length;
  }
  const hike = JSON.parse(readFileSync(join(dir, "hike.json"), "utf8"));
  made[f.name] = { id: result.id, dir };
  const line = { id: result.id, dir, files: result.files.length, bytes, kinds, ms: result.ms, steps: result.steps, replay: { fixes: f.fx.fixes.length, lineM: Math.round(f.total) }, stats: result.stats, tiles: hike.tiles, trackPoints: hike.track.length, ogBytes: kinds.other.bytes };
  if (f.name === "main") main = line;
  console.log(`${f.name} ${result.id}: ${result.files.length} files, ${mb(bytes)} MB, built in ${(result.ms / 1000).toFixed(1)} s; ${hike.tiles.area} ${kinds.base.files} base + ${kinds.terrain.files} terrain tiles, ${kinds.photos.files} photos`);
  console.log(`  replay ${f.fx.fixes.length} fixes along ${Math.round(f.total)} m; ${result.stats.distanceM.toFixed(0)} m, ${Math.round(result.stats.movingS)} s moving of ${Math.round(hike.stats.totalS)} s, climb ${result.stats.climbM.toFixed(0)} m (${result.stats.source}); track ${hike.track.length} points`);
}
await browser.close();
server.kill();
writeFileSync(join(OUT, "recap.json"), JSON.stringify({ ...main, fixtures: made }, null, 2));
const errors = logs.filter((l) => /PAGEERROR|SB_OG_MAP_ERROR/.test(l));
if (errors.length) console.log(`page errors:\n  ${errors.slice(0, 10).join("\n  ")}`);
console.log(`folders under ${join(OUT, "r")}`);
