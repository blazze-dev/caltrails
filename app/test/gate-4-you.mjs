#!/usr/bin/env node
// Headless gate for Phase 4 on the You tab (lane M): personal milestones, park stamps and the hike
// summary after Stop and save.
//
//   node apps/caltrails/app/test/gate-4-you.mjs [--out <dir>] [--playwright <dir>] [--port 4614]
//
// 1. The unit checks (app/src/you/test/check-milestones.mjs): milestones, stamps, the stamp lookup
//    on the pack's park file timed over 50 tracks.
// 2. Test tracks only, made here along curated hikes from the pack's own lines (never the owner's
//    tracks, never native/tracks), into the You tab harness with the real pack over HTTP: every new
//    state at 360, 390 and 412 px in every look of looks.mjs (SB_LOOKS, all thirteen by default),
//    audited by audit.mjs, a screen at a time down each page. Every number on screen is checked
//    against milestones.ts and stamps.ts run here in Node on the page's own facts and the tracks.
// 3. The real app with a stand-in recorder and no pack: Start, Stop and save opens the You tab with
//    the hike's summary; a debug replay, an import and a track whose meta says replay never do.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (err) {
    if (!/^\\.\\.?\\//.test(spec) || /\\.[cm]?[jt]s$/.test(spec)) throw err;
    try { return await next(spec + ".ts", ctx); } catch { return next(spec + "/index.ts", ctx); }
  }
}`),
);
process.env.SB_LOOKS ??= "all";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const OUT = resolve(opt("--out", "/tmp/switchback-gate-4-you"));
const PLAYWRIGHT = opt("--playwright", process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
const PORT = Number(opt("--port", "4614"));
const SITE = join(OUT, "site");
const APP_SITE = join(OUT, "app");
const NOPACK = join(OUT, "nopack");
const SHOTS = join(OUT, "shots");
const PACK = join(APP, "pipeline/out/norcal");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
mkdirSync(NOPACK, { recursive: true });

const { LOOKS, applyLook, lookAudit } = await import("./looks.mjs");
const { milestones, SERIES, RECORDS, EVEREST } = await import(join(APP, "app/src/you/milestones.ts"));
const { ParkIndex, collectStamps } = await import(join(APP, "app/src/you/stamps.ts"));
const U = await import(join(APP, "app/src/shared/units.ts"));
const { decode } = await import(join(APP, "app/src/you/test/fixtures.mjs"));
const { Terrain } = await import(join(APP, "pipeline/lib/terrain.mjs"));

let failed = 0;
const checks = [];
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  checks.push({ ok: !!ok, label, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};
const numbers = {};
const plain = (s) => (s ?? "").replace(/ /g, " ").replace(/\s+/g, " ").trim();

// ---- 1. unit checks ----------------------------------------------------------------------------
{
  let out = "";
  let code = 0;
  try {
    out = execFileSync(process.execPath, [join(APP, "app/src/you/test/check-milestones.mjs")], { encoding: "utf8" });
  } catch (err) {
    out = String(err.stdout ?? "");
    code = err.status ?? 1;
  }
  const m = /check-milestones: (\d+) passed, (\d+) failed/.exec(out);
  numbers.unit = { passed: Number(m?.[1] ?? 0), failed: Number(m?.[2] ?? -1), notes: out.split("\n").filter((l) => l.startsWith("note")) };
  for (const n of numbers.unit.notes) console.log(n);
  for (const l of out.split("\n").filter((l) => l.startsWith("FAIL"))) console.log(`      ${l}`);
  check(code === 0 && numbers.unit.failed === 0, "unit checks: milestones, stamps and the lookup on the real park file", `${numbers.unit.passed} passed, ${numbers.unit.failed} failed`);
}

// ---- 2. test tracks ------------------------------------------------------------------------------
const PARKS_FILE = join(PACK, "norcal-parks.json");
if (!existsSync(PARKS_FILE)) {
  check(false, "the pack holds norcal-parks.json", `${PARKS_FILE} is missing`);
  process.exit(1);
}
const parks = ParkIndex.parse(readFileSync(PARKS_FILE, "utf8"));
numbers.parks = { sig: parks.sig, size: parks.size };
const search = JSON.parse(readFileSync(join(PACK, "norcal-search.json"), "utf8"));
const geometry = readFileSync(join(PACK, "norcal-geometry.jsonl"));
const byId = new Map(search.hikes.map((h) => [h.id, h]));
const lineOf = (id) => {
  const h = byId.get(id);
  return JSON.parse(geometry.subarray(h.detail[0], h.detail[0] + h.detail[1]).toString("utf8")).lines.flatMap(decode);
};
const terrain = new Terrain(join(PACK, "norcal-terrain.pmtiles"), 12);

const R = 6371008.8;
const RAD = Math.PI / 180;
const hav = (a, b) => {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};
function rng(seed) {
  let s = seed >>> 0;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  return () => Math.sqrt(-2 * Math.log(u() || 1e-9)) * Math.cos(2 * Math.PI * u());
}

/** A walk along `line` ([lon, lat]) from metre `from` to `to` (and back with `back`), a fix every 5 s at 1.3 m/s, GPS noise of about 2 m, heights from the terrain pack. */
async function walk(line, t0, { from = 0, to = Infinity, back = false, seed = 1 } = {}) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + hav(line[i - 1], line[i]));
  const end = Math.min(to, cum.at(-1));
  const at = (d) => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const f = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
    return [line[i - 1][0] + f * (line[i][0] - line[i - 1][0]), line[i - 1][1] + f * (line[i][1] - line[i - 1][1])];
  };
  const ds = [];
  for (let d = from; d <= end; d += 6.5) ds.push(d);
  if (back) for (let d = end - 6.5; d >= from; d -= 6.5) ds.push(d);
  const pts = ds.map(at);
  await terrain.loadAll(new Set(pts.map(([lon, lat]) => terrain.tileOf(lon, lat))));
  const g = rng(seed);
  let ex = 0;
  let ey = 0;
  return pts.map(([lon, lat], i) => {
    ex = 0.9 * ex + 0.9 * g();
    ey = 0.9 * ey + 0.9 * g();
    const h = terrain.sampleLoaded(lon, lat) ?? 50;
    return { t: t0 + i * 5000, lat: +(lat + ey / 111_320).toFixed(7), lon: +(lon + ex / (111_320 * Math.cos(lat * RAD))).toFixed(7), alt: +(h + 32).toFixed(1), acc: 5, spd: 1.3, brg: null, hPa: null };
  });
}

const track = (hikeId, fixes, extra = {}) => {
  const text = fixes.map((f) => JSON.stringify(f)).join("\n") + "\n";
  return {
    summary: { hikeId, source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, startedAt: fixes[0].t, stoppedAt: fixes.at(-1).t + 4000, fixes: fixes.length, bytes: Buffer.byteLength(text), recording: false, intervalMs: 5000, activity: "hike", ...extra },
    text,
    fixes,
  };
};
const at = (y, mo, d, h = 9, mi = 30) => new Date(y, mo - 1, d, h, mi, 0).getTime();

const GERBODE = "c-goga-gerbode-valley-loop-trail";
// One curated hike per park around the Bay, its own park's, 2 to 15 km.
const perPark = [];
{
  const seen = new Set(["p-golden-gate-national-recreation-area"]);
  perPark.push(byId.get(GERBODE));
  const pool = search.hikes
    .filter((h) => h.kind === "hike" && h.curated && h.parkId && parks.get(h.parkId) && h.km >= 2 && h.km <= 15 && h.centre[0] > -123.2 && h.centre[0] < -121.5 && h.centre[1] > 36.9 && h.centre[1] < 38.4)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const h of pool) {
    if (seen.has(h.parkId) || perPark.length >= 14) continue;
    seen.add(h.parkId);
    perPark.push(h);
  }
}
const lines = new Map(perPark.map((h) => [h.id, lineOf(h.id)]));

/** A 240 m walk out and back inside a park: a grid point with a straight run that stays inside. */
async function insidePark(park, t0, seed) {
  const [w, s, e, n] = park.bbox;
  const inside = (p) => parks.stampsFor([p, p, p]).some((x) => x.id === park.id);
  for (let gy = 1; gy < 30; gy++)
    for (let gx = 1; gx < 30; gx++) {
      const p = [w + ((e - w) * gx) / 30, s + ((n - s) * gy) / 30];
      if (!inside(p)) continue;
      for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) {
        const q = [p[0] + (240 * Math.sin(deg * RAD)) / (111_320 * Math.cos(p[1] * RAD)), p[1] + (240 * Math.cos(deg * RAD)) / 111_320];
        let ok = true;
        for (let k = 1; k <= 24 && ok; k++) ok = inside([p[0] + ((q[0] - p[0]) * k) / 24, p[1] + ((q[1] - p[1]) * k) / 24]);
        if (ok) return walk([p, q], t0, { back: true, seed });
      }
    }
  return null;
}

const scenarios = {};
// one: the Gerbode Valley loop.
scenarios.one = [track("g4-one-gerbode", await walk(lines.get(GERBODE), at(2026, 11, 28), { seed: 3 }), { title: "Gerbode Valley loop" })];
// some: four hikes; the third earns a stamp and records, the fourth (a short repeat) nothing.
{
  const muwo = perPark.find((h) => h.parkId === "p-muir-woods-national-monument") ?? perPark[1];
  const big = perPark.filter((h) => h.id !== GERBODE && h.id !== muwo.id).sort((a, b) => b.climbM - a.climbM)[0];
  scenarios.some = [
    track("g4-some-1", await walk(lines.get(GERBODE), at(2026, 10, 4), { seed: 5 }), { title: "Gerbode Valley with the dog" }),
    track("g4-some-2", await walk(lines.get(muwo.id), at(2026, 10, 18, 8, 5), { seed: 6 })),
    track("g4-some-3", await walk(lines.get(big.id), at(2026, 11, 8, 7, 45), { seed: 7 }), { title: big.name }),
    track("g4-some-4", await walk(lines.get(GERBODE), at(2026, 11, 22, 16, 10), { to: 900, back: true, seed: 8 })),
  ];
}
// many: 60 hikes, a week apart, around fourteen parks.
{
  const list = [];
  for (let i = 0; i < 60; i++) {
    const h = perPark[i % perPark.length];
    const d = new Date(2025, 8, 28 + i * 7, 8 + (i % 9), 15).getTime();
    list.push(track(`g4-many-${String(i + 1).padStart(2, "0")}`, await walk(lines.get(h.id), d, { seed: 100 + i }), i % 4 === 0 ? { title: h.name } : {}));
  }
  scenarios.many = list;
}
// long: the park with the longest name in the park file, after the Gerbode loop.
{
  const sorted = [...search.parks].map((p) => parks.get(p.id)).filter(Boolean).sort((a, b) => b.name.length - a.name.length);
  let made = null;
  let park = null;
  for (const p of sorted.slice(0, 12)) {
    made = await insidePark(p, at(2026, 11, 15, 11), 21);
    if (made) {
      park = p;
      break;
    }
  }
  numbers.longPark = park && { id: park.id, name: park.name, chars: park.name.length, agency: park.agency };
  scenarios.long = [scenarios.one[0], ...(made ? [track("g4-long-1", made, { title: "Along the long-named park" })] : [])].map((t) => ({ ...t }));
}
// noparks: two walks on city streets that no park outline holds.
{
  const found = [];
  for (let gy = 0; gy < 20 && found.length < 2; gy++)
    for (let gx = 0; gx < 20 && found.length < 2; gx++) {
      const p = [-122.285 + gx * 0.004, 37.79 + gy * 0.004];
      const q = [p[0] + 0.012, p[1]];
      const pts = Array.from({ length: 160 }, (_, k) => [p[0] + ((q[0] - p[0]) * k) / 159, p[1]]);
      if (!parks.stampsFor(pts).length) found.push([p, q]);
    }
  scenarios.noparks = await Promise.all(found.map(async (l, i) => track(`g4-noparks-${i + 1}`, await walk(l, at(2026, 11, 20 + i, 12), { back: true, seed: 40 + i }), { title: i ? null : "Errands in Oakland" })));
}
await terrain.close();

// What Node says about each scenario's stamps, from the tracks themselves.
const nodeHits = new Map();
for (const list of Object.values(scenarios)) for (const t of list) if (!nodeHits.has(t.summary.hikeId)) nodeHits.set(t.summary.hikeId, parks.stampsFor(t.fixes.map((f) => [f.lon, f.lat])));
const gerbodeHits = nodeHits.get("g4-one-gerbode");
numbers.gerbode = gerbodeHits.map((p) => `${p.name} (${p.agency})`);
check(gerbodeHits.some((p) => p.id === "p-golden-gate-national-recreation-area"), "Node: the Gerbode Valley track stamps Golden Gate National Recreation Area", numbers.gerbode.join("; "));
check(scenarios.noparks.length === 2 && scenarios.noparks.every((t) => !nodeHits.get(t.summary.hikeId).length), "Node: two city walks that stamp no park");
check(!!numbers.longPark && scenarios.long.length === 2 && nodeHits.get("g4-long-1")?.some((p) => p.id === numbers.longPark.id), "Node: a walk inside the park with the longest name stamps it", numbers.longPark ? `${numbers.longPark.name} (${numbers.longPark.chars} characters)` : "no walk found");

// ---- 3. harness ----------------------------------------------------------------------------------
execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "--config", join(APP, "app/src/you/test/harness/vite.config.mjs")], {
  env: { ...process.env, OUT: SITE },
  stdio: ["ignore", "ignore", "inherit"],
});
mkdirSync(join(SITE, "fixture"), { recursive: true });
for (const [name, list] of Object.entries(scenarios))
  writeFileSync(join(SITE, "fixture", `${name}.json`), JSON.stringify({ tracks: list.map(({ summary, text }) => ({ summary, text })).sort((a, b) => b.summary.startedAt - a.summary.startedAt) }));
writeFileSync(join(SITE, "fixture", "none.json"), JSON.stringify({ tracks: [] }));
numbers.scenarios = Object.fromEntries(Object.entries(scenarios).map(([k, v]) => [k, { tracks: v.length, fixes: v.reduce((a, t) => a + t.fixes.length, 0) }]));
console.log(`note  test tracks: ${Object.entries(numbers.scenarios).map(([k, v]) => `${k} ${v.tracks} (${v.fixes} fixes)`).join(", ")}; parks along them: ${perPark.map((h) => h.park).join(", ")}`);

const server = spawn(process.execPath, [join(APP, "app/test/serve.mjs"), SITE, String(PORT)], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

const { chromium } = await import(join(PLAYWRIGHT, "index.mjs"));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, timezoneId: "America/Los_Angeles" });
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => m.text().startsWith("SB_") && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));

const WIDTHS = [[360, 780], [390, 844], [412, 915]];
const results = [];
const settle = async (p = page) => {
  await p.waitForFunction(() => document.querySelector("#panel-you")?.dataset.ready === "true", null, { timeout: 120_000 });
  await p.evaluate(() => window.__sbYou?.idle());
  await p.waitForFunction(() => {
    const s = document.querySelector(".you-summary");
    return !s || s.hidden || s.dataset.ready === "true";
  }, null, { timeout: 60_000 });
  await p.waitForTimeout(250);
  await p.evaluate(() => window.__sbYouMapsIdle?.());
  await p.waitForTimeout(150);
};
const shoot = async (p, name, look, w) => {
  const a = await lookAudit(p, look);
  const file = `${name}-${look}-${w}.png`;
  await p.screenshot({ path: join(SHOTS, file) });
  results.push({ state: name, scheme: look, width: w, ...a, file });
};
/**
 * Shoots a state at every width and look. `at` lists [suffix, selector] to scroll into view and
 * shoot each; with `down`, the You panel is shot a screen at a time from the top to its end.
 */
async function capture(state, { p = page, prepare, at = null, down = false, looks = LOOKS } = {}) {
  for (const [w, h] of WIDTHS)
    for (const look of looks) {
      await p.setViewportSize({ width: w, height: h });
      await applyLook(p, look);
      await p.waitForTimeout(200);
      if (prepare) await prepare();
      await settle(p);
      if (at) {
        for (const [suffix, sel, block] of at) {
          await p.evaluate(([s, b]) => document.querySelector(s)?.scrollIntoView({ block: b ?? "start" }), [sel, block]);
          await p.waitForTimeout(120);
          await shoot(p, `${state}${suffix}`, look, w);
        }
        continue;
      }
      await p.evaluate(() => document.querySelector("#panel-you").scrollTo(0, 0));
      await p.waitForTimeout(100);
      await shoot(p, state, look, w);
      if (!down) continue;
      for (let step = 1; step < 8; step++) {
        const moved = await p.evaluate(() => {
          const el = document.querySelector("#panel-you");
          const before = el.scrollTop;
          el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, before + Math.floor(el.clientHeight * 0.8));
          return { moved: el.scrollTop > before + 1, end: el.scrollTop >= el.scrollHeight - el.clientHeight - 1 };
        });
        if (!moved.moved) break;
        await p.waitForTimeout(150);
        await shoot(p, moved.end ? `${state}-end` : `${state}-mid${step}`, look, w);
        if (moved.end) break;
      }
      await p.evaluate(() => document.querySelector("#panel-you").scrollTo(0, 0));
    }
}
const go = async (query) => {
  await page.goto(`http://127.0.0.1:${PORT}/${query}`);
  await settle();
};

// ---- Node's view of what the page shows ---------------------------------------------------------
const pageState = () => page.evaluate(() => window.__sbYou.state());
const inputOf = (state) =>
  state.hikes.map((h) => ({ hikeId: h.hikeId, startedAt: h.facts?.startedAt, distanceM: h.facts?.distanceM ?? 0, climbM: h.facts?.climbM ?? 0, highPointM: h.facts?.highPointM ?? null, parks: h.facts?.parks?.hits.map((x) => x.id) ?? [] }));
const thresholdText = (s, n, u) => (s === "distance" ? U.joinParts(U.roundParts(n, "distance", u)) : s === "climb" ? U.joinParts(U.roundParts(n, "elevation", u)) : U.formatNumber(n));
const valueText = (s, v, u) => (v <= 0 ? "0" : s === "distance" ? U.distanceParts(v, u).value : s === "climb" ? U.elevationParts(v, u).value : U.formatNumber(v));
const totalText = (s, v, u) => (s === "distance" ? U.joinParts(U.distanceParts(v, u)) : s === "climb" ? U.joinParts(U.elevationParts(v, u)) : U.formatNumber(v));
const recordText = (k, m, u) => U.joinParts(k === "distance" ? U.distanceParts(m, u) : U.elevationParts(m, u));
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });

/** The Milestones section on screen against milestones.ts on the page's own facts. */
async function checkSection(name, units = "imperial") {
  const st = await pageState();
  const ms = milestones(inputOf(st), units);
  const shown = await page.evaluate(() => ({
    figs: Object.fromEntries([...document.querySelectorAll(".you-ms-fig")].map((e) => [e.dataset.v, e.textContent])),
    chips: Object.fromEntries([...document.querySelectorAll(".you-ms-row")].map((r) => [r.dataset.series, [...r.querySelectorAll(".you-chip")].map((c) => [c.textContent, c.dataset.hike])])),
    meters: Object.fromEntries([...document.querySelectorAll(".you-ms-row")].map((r) => [r.dataset.series, Number(r.querySelector(".meter").getAttribute("aria-valuenow"))])),
    records: [...document.querySelectorAll(".you-record")].map((r) => [r.dataset.kind, r.dataset.hike, r.querySelector(".you-record-value").textContent, r.querySelector(".you-record-when").textContent]),
  }));
  const bad = [];
  for (const s of SERIES) {
    const x = ms.series[s];
    const fig = x.next ? `${valueText(s, x.value, units)} of ${thresholdText(s, x.next.n, units)}` : totalText(s, x.value, units);
    if (plain(shown.figs[s]) !== plain(fig)) bad.push(`${s} figure ${plain(shown.figs[s])} against ${fig}`);
    // One bar per goal: the reached thresholds are not repeated as chips under it (designers review).
    if ((shown.chips[s] ?? []).length) bad.push(`${s} still shows ${shown.chips[s].length} threshold chips`);
    const pct = x.next ? Math.round(Math.max(0, Math.min(1, x.value / x.next.target)) * 100) : 100;
    if (shown.meters[s] !== pct) bad.push(`${s} meter ${shown.meters[s]} against ${pct}`);
  }
  const recs = ms.records.map((r) => [r.kind, r.hikeId, recordText(r.kind, r.valueM, units), DAY.format(r.startedAt)]);
  if (JSON.stringify(shown.records.map((r) => r.map(plain))) !== JSON.stringify(recs.map((r) => r.map(plain)))) bad.push(`records ${JSON.stringify(shown.records)} against ${JSON.stringify(recs)}`);
  const n = SERIES.reduce((a, s) => a + 1 + ms.series[s].earned.length, 0) + recs.length;
  check(!bad.length, `${name}: every milestone figure, reached threshold, meter and record equals milestones.ts in Node (${units})`, bad.length ? bad.slice(0, 3).join(" | ") : `${n} numbers; ${SERIES.map((s) => `${s} ${plain(shown.figs[s])}`).join(", ")}`);
  return { ms, st, shown };
}

/** The stamps page against stamps.ts run on the tracks themselves. */
async function checkStamps(name, list) {
  const expected = collectStamps(list.map((t) => ({ hikeId: t.summary.hikeId, startedAt: t.summary.startedAt, parks: nodeHits.get(t.summary.hikeId) })));
  const st = await pageState();
  const pageIds = Object.fromEntries(st.hikes.map((h) => [h.hikeId, (h.facts?.parks?.hits ?? []).map((x) => x.id).sort().join()]));
  const nodeIds = Object.fromEntries(list.map((t) => [t.summary.hikeId, nodeHits.get(t.summary.hikeId).map((x) => x.id).sort().join()]));
  check(JSON.stringify(pageIds, Object.keys(nodeIds).sort()) === JSON.stringify(nodeIds, Object.keys(nodeIds).sort()), `${name}: each hike stamps the same parks on the page as stamps.ts on the track in Node`, `${list.length} tracks`);
  const shown = await page.evaluate(() =>
    [...document.querySelectorAll(".you-stamp-item")].map((i) => [i.dataset.park, i.querySelector(".you-stamp-name").dataset.fitText, i.querySelector(".you-stamp-first").textContent, i.querySelector(".you-stamp-visits").textContent]),
  );
  const want = expected.map((s) => [s.id, s.name, `First visit ${DAY.format(s.firstVisit)}`, `${s.visits} ${s.visits === 1 ? "visit" : "visits"}`]);
  check(JSON.stringify(shown.map((r) => r.map(plain))) === JSON.stringify(want.map((r) => r.map(plain))), `${name}: the stamps page lists every stamp, first visit and visits as collectStamps does`, `${shown.length} stamps${shown.length ? `, newest ${shown[0][1]}` : ""}`);
  return { expected, shown };
}

/** The summary's earned list against milestones.ts for that hike. */
async function checkSummary(name, hikeId, ms) {
  const e = ms.earned.get(hikeId);
  const shown = await page.evaluate(() => ({
    hike: document.querySelector(".you-sum-stats")?.dataset.hike,
    items: [...document.querySelectorAll(".you-earned-item")].map((i) => [i.dataset.kind, i.dataset.park ?? i.dataset.record ?? `${i.dataset.series}:${i.dataset.n}`, (i.querySelector(".you-earned-value")?.textContent ?? "").trim()]),
    section: !!document.querySelector(".you-earned"),
    share: !!document.querySelector(".you-sum-share"),
  }));
  const want = [
    ...e.stamps.map((id) => ["stamp", id, ""]),
    ...e.records.map((r) => ["record", r.kind, recordText(r.kind, r.valueM, ms.units)]),
    ...e.milestones.map((c) => ["milestone", `${c.series}:${c.n}`, ""]),
  ];
  check(shown.hike === hikeId && JSON.stringify(shown.items.map((r) => r.map(plain))) === JSON.stringify(want.map((r) => r.map(plain))) && shown.section === want.length > 0, `${name}: the summary shows exactly what milestones.ts says ${hikeId} earned`, want.length ? want.map((w) => w.slice(0, 2).join(" ")).join(", ") : "nothing, and no section for it");
  return shown;
}

// ---- 4. the states -------------------------------------------------------------------------------
// Milestones with no hikes: the empty You tab.
await go("?state=empty&fixture=none");
await checkSection("no hikes");
await capture("ms-none");

// Some hikes.
await go("?fixture=some");
const some = await checkSection("some hikes");
await capture("ms-some", { at: [["", ".you-ms"], ["-records", ".you-records", "end"], ["-stamps", ".you-stamps-sec", "end"]] });

// The summary: one that earned something, one that earned nothing.
const earning = scenarios.some.map((t) => t.summary.hikeId).sort((a, b) => {
  const n = (id) => { const x = some.ms.earned.get(id); return x.stamps.length + x.records.length + x.milestones.length; };
  return n(b) - n(a);
})[0];
const nothing = scenarios.some.map((t) => t.summary.hikeId).filter((id) => { const x = some.ms.earned.get(id); return !x.stamps.length && !x.records.length && !x.milestones.length; });
check(nothing.length >= 1, "some hikes: one of them earned nothing", nothing.join());
numbers.summaryEarning = earning;
await page.evaluate((id) => window.__sbYou.summary(id), earning);
await settle();
numbers.sumEarned = await checkSummary("summary, earned", earning, some.ms);
await capture("sum-earned", { down: true });
await page.evaluate((id) => window.__sbYou.summary(id), nothing[0]);
await settle();
numbers.sumNothing = await checkSummary("summary, earned nothing", nothing[0], some.ms);
await capture("sum-nothing", { down: true });
// Lane S's slot: a Share button only once an action is set.
check(!numbers.sumNothing.share, "no Share button until lane S sets an action");
// See details and Done.
await page.click(".you-sum-details");
await page.waitForSelector(".you-stats[data-hike]:not(.you-sum-stats)");
check((await pageState()).view === "hike", "See details opens the hike page");
await page.click(".you-back");
await settle();
await page.evaluate((id) => window.__sbYou.summary(id), earning);
await settle();
await page.click(".you-sum-done");
await settle();
check((await pageState()).view === "list", "Done goes back to the You list");

// Stamps page with stamps from several parks, a reached threshold opening its hike.
await page.click(".you-record");
await page.waitForSelector(".you-stats[data-hike]");
check((await pageState()).view === "hike", "a record opens the hike that set it");
await page.click(".you-back");
await settle();

// One stamp: the Gerbode Valley loop.
await go("?fixture=one");
const one = await checkSection("one hike");
await page.evaluate(() => window.__sbYou.stamps());
await settle();
const oneStamps = await checkStamps("one hike", scenarios.one);
numbers.gerbodePage = oneStamps.shown.map((s) => s[1]);
check(oneStamps.shown.some((s) => s[0] === "p-golden-gate-national-recreation-area"), "on the page, the Gerbode Valley track stamps Golden Gate National Recreation Area", numbers.gerbodePage.join("; "));
await capture("stamps-one", { down: true });
await page.evaluate(() => window.__sbYou.summary("g4-one-gerbode"));
await settle();
await checkSummary("summary, first hike", "g4-one-gerbode", one.ms);

// No pack yet: the summary of the same hike, drawn without maps, terrain or park outlines. A
// first run, so nothing is cached from a visit with the pack.
await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sb.you.facts")).forEach((k) => localStorage.removeItem(k)));
await go("?fixture=one&pack=0");
await page.evaluate(() => window.__sbYou.summary("g4-one-gerbode"));
await settle();
const np = await page.evaluate(() => ({ sketch: !!document.querySelector(".you-sum-map .you-sketch"), canvas: !!document.querySelector(".you-sum-map canvas"), stamps: document.querySelectorAll('.you-earned-item[data-kind="stamp"]').length, parks: window.__sbYou.parks() }));
check(np.sketch && !np.canvas && np.stamps === 0 && np.parks === null, "no pack yet: the summary draws the route without a map and shows no stamp", JSON.stringify(np));
{
  const st = await pageState();
  const ms = milestones(inputOf(st), "imperial");
  await checkSummary("summary, no pack yet", "g4-one-gerbode", ms);
}
await capture("sum-nopack", { down: true });

// A Share action set by lane S puts the button in; null takes it out.
await go("?fixture=one");
await page.evaluate(() => window.__sbYou.summary("g4-one-gerbode"));
await settle();
const shareSet = await page.evaluate(async () => {
  window.__sbShared = [];
  window.__sbYou.share((id) => window.__sbShared.push(id));
  await new Promise((r) => setTimeout(r, 50));
  return !!document.querySelector(".you-sum-share");
}).catch((e) => `no hook: ${e.message}`);
check(shareSet === true, "setShareAction(fn) puts a Share button on the summary", String(shareSet));
if (shareSet === true) {
  await capture("sum-share", { down: true });
  await page.click(".you-sum-share");
  const shared = await page.evaluate(() => window.__sbShared);
  check(JSON.stringify(shared) === '["g4-one-gerbode"]', "Share calls the action with the hike's id", JSON.stringify(shared));
  const gone = await page.evaluate(async () => {
    window.__sbYou.share(null);
    await new Promise((r) => setTimeout(r, 50));
    return !document.querySelector(".you-sum-share");
  });
  check(gone, "setShareAction(null) takes the button away");
}

// Many hikes.
await go("?fixture=many");
const many = await checkSection("many hikes");
numbers.many = Object.fromEntries(SERIES.map((s) => [s, { value: many.ms.series[s].value, reached: many.ms.series[s].earned.map((c) => c.n), next: many.ms.series[s].next?.n ?? null }]));
check(many.ms.series.climb.earned.some((c) => c.n === EVEREST.imperial), "many hikes: the climb series reaches the height of Everest", `${Math.round(many.ms.series.climb.value / U.M_PER_FT).toLocaleString("en-US")} ft`);
await capture("ms-many", { at: [["", ".you-ms"], ["-records", ".you-records", "end"], ["-stamps", ".you-stamps-sec", "end"]] });
// Metric: the same section in kilometres and metres.
await page.evaluate(() => window.__sbYou.settings());
await page.click('.you-seg-option:has(input[value="metric"])');
await page.waitForTimeout(300);
await page.click(".you-settings .you-back");
await settle();
await checkSection("many hikes", "metric");
await capture("ms-many-metric", { at: [["", ".you-ms"]], looks: ["light", "dark"] });
await page.evaluate(() => window.__sbYou.settings());
await page.click('.you-seg-option:has(input[value="imperial"])');
await page.waitForTimeout(300);
await page.click(".you-settings .you-back");
await settle();
// Every stamp.
await page.evaluate(() => window.__sbYou.stamps());
await settle();
await checkStamps("many hikes", scenarios.many);
await capture("stamps-many", { down: true });
await page.click(".you-stamp-row");
await page.waitForTimeout(150);
numbers.stampOpen = await page.evaluate(() => ({ expanded: document.querySelector(".you-stamp-row").getAttribute("aria-expanded"), hikes: document.querySelectorAll(".you-stamp-hikes:not([hidden]) .you-stamp-hike").length }));
check(numbers.stampOpen.expanded === "true" && numbers.stampOpen.hikes >= 4, "a stamp opens to the hikes that stamped it", JSON.stringify(numbers.stampOpen));
await capture("stamps-many-open", { prepare: async () => page.evaluate(() => document.querySelector(".you-stamp-row").scrollIntoView({ block: "start" })), at: [["", ".you-stamp-row", "start"]] });
await page.click(".you-stamp-hike");
await page.waitForSelector(".you-stats[data-hike]");
await settle();
check((await pageState()).view === "hike", "a hike under a stamp opens its page");
await page.click(".you-back");
await settle();
check((await pageState()).view === "stamps", "back from that hike returns to the stamps page");

// A very long park name.
await go("?fixture=long");
await page.evaluate(() => window.__sbYou.stamps());
await settle();
await checkStamps("long park name", scenarios.long);
const longShown = await page.evaluate(() => [...document.querySelectorAll(".you-stamp-name")].map((e) => ({ full: e.dataset.fitText, shown: e.textContent, px: getComputedStyle(e).fontSize })));
numbers.longName = longShown;
await capture("stamps-long", { down: true });

// No stamps at all.
await go("?fixture=noparks");
await page.evaluate(() => window.__sbYou.stamps());
await settle();
await checkStamps("no parks", scenarios.noparks);
check(await page.evaluate(() => !!document.querySelector(".you-stamps-empty")), "stamps page: the empty state when no hike went into a park");
await capture("stamps-empty");
await page.evaluate(() => window.__sbYou.list());
await settle();
await capture("ms-noparks", { at: [["-stamps", ".you-stamps-sec", "end"]] });

await browser.close();
server.kill();

// ---- 5. the real app: Stop and save opens the summary --------------------------------------------
execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "--config", join(APP, "vite.config.ts"), "--outDir", APP_SITE, "--emptyOutDir", "--logLevel", "warn"], { cwd: APP, stdio: ["ignore", "ignore", "inherit"] });
const appServer = spawn(process.execPath, [join(APP, "app/test/serve.mjs"), APP_SITE, String(PORT + 1), NOPACK], { stdio: "ignore" });
process.on("exit", () => appServer.kill());
await new Promise((r) => setTimeout(r, 600));

const standIn = () => {
  const listeners = { fix: [], nav: [] };
  const emit = (name, data) => listeners[name].forEach((fn) => fn(data));
  const fail = (code) => Object.assign(new Error(code), { code });
  const lib = new Map();
  let userData = { data: {}, revision: 0, savedAt: null };
  let rec = null;
  const navState = () => ({ recording: !!rec, hikeId: rec?.hikeId ?? null, route: null, progressM: null, offM: null, offRoute: false, next: null, stats: null, activity: rec?.activity ?? "hike", voice: true, units: "imperial" });
  const line = (f) => JSON.stringify({ t: f.t, lat: f.lat, lon: f.lon, alt: f.alt ?? null, acc: f.acc ?? 5, spd: f.spd ?? 1.3, brg: f.brg ?? null, hPa: f.hPa ?? null }) + "\n";
  const write = (f) => {
    const l = line(f);
    const start = rec.text.length;
    rec.text += l;
    rec.fixes++;
    rec.summary.fixes = rec.fixes;
    rec.summary.bytes = rec.text.length;
    lib.get(rec.hikeId).text = rec.text;
    emit("fix", { ...JSON.parse(l), hikeId: rec.hikeId, fixes: rec.fixes, start, bytes: rec.text.length, nav: null });
  };
  const begin = (o, extra = {}) => {
    if (rec) throw fail("BUSY");
    const summary = { hikeId: o.hikeId, source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, startedAt: o.startedAt ?? Date.now(), stoppedAt: null, fixes: 0, bytes: 0, recording: true, activity: o.activity ?? "hike", route: null, ...extra };
    rec = { hikeId: o.hikeId, text: "", fixes: 0, startedAt: summary.startedAt, activity: summary.activity, summary };
    lib.set(o.hikeId, { summary, text: "", marks: [] });
  };
  window.__stand = {
    feed: (fixes) => fixes.forEach(write),
    addTrack: (summary, fixes) => {
      const text = fixes.map(line).join("");
      lib.set(summary.hikeId, { summary: { source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, recording: false, fixes: fixes.length, bytes: text.length, ...summary }, text, marks: [] });
    },
    library: () => [...lib.values()].map((x) => x.summary),
  };
  window.__sbRecorderStandIn = {
    async start(o) {
      begin(o);
      return { hikeId: o.hikeId, path: "", batteryExempt: true };
    },
    // Like the stand-in in gate-3.mjs, a replay's meta carries no replay field, so only the page knows.
    async replay(o) {
      const fixes = o.fixes ?? [];
      begin({ ...o, startedAt: fixes[0]?.t ?? Date.now() });
      fixes.forEach(write);
      return { hikeId: o.hikeId, fixes: fixes.length, durationS: 0, wrongTurn: null };
    },
    async stop() {
      if (!rec) throw fail("NOT_RECORDING");
      const r = rec;
      r.summary.recording = false;
      r.summary.stoppedAt = Date.now();
      rec = null;
      return { hikeId: r.hikeId, startedAt: r.startedAt, fixes: r.fixes, bytes: r.text.length };
    },
    async status() {
      return { recording: !!rec, hikeId: rec?.hikeId ?? null, startedAt: rec?.startedAt ?? null, fixes: rec?.fixes ?? 0, bytes: rec?.text.length ?? 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 5000, barometer: null, batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset, hikeId }) {
      const text = lib.get(hikeId ?? rec?.hikeId)?.text ?? "";
      const chunk = text.slice(byteOffset);
      return { hikeId, text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    async addListener(name, fn) {
      listeners[name].push(fn);
      return { remove: async () => (listeners[name] = listeners[name].filter((x) => x !== fn)) };
    },
    async setRoute() {
      if (!rec) throw fail("NOT_RECORDING");
      return navState();
    },
    async setActivity({ activity }) {
      if (!rec) throw fail("NOT_RECORDING");
      rec.activity = rec.summary.activity = activity;
      return navState();
    },
    async setNavOptions() {
      return navState();
    },
    async navState() {
      return navState();
    },
    async routeLine() {
      return { route: null };
    },
    async removeWaypoint() {
      return { removed: false };
    },
    async readMarks() {
      return { marks: [] };
    },
    async readEvents() {
      return { events: [] };
    },
    async listTracks() {
      return { tracks: [...lib.values()].map((x) => ({ ...x.summary })).sort((a, b) => b.startedAt - a.startedAt), trash: [] };
    },
    async listRoutes() {
      return { routes: [] };
    },
    async importTrack() {
      return { cancelled: true, results: [] };
    },
    async getUserData() {
      return structuredClone(userData);
    },
    async setUserData({ data, expectRevision }) {
      if (expectRevision != null && expectRevision !== userData.revision) throw fail("CONFLICT");
      userData = { data: structuredClone(data), revision: userData.revision + 1, savedAt: Date.now() };
      return structuredClone(userData);
    },
  };
};

const app = await chromium.launchPersistentContext(join(OUT, "app-profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  timezoneId: "America/Los_Angeles",
});
await app.addInitScript(standIn);
const ap = app.pages()[0] ?? (await app.newPage());
const appLogs = [];
ap.on("console", (m) => m.text().startsWith("SB_") && appLogs.push(m.text()));
ap.on("pageerror", (e) => appLogs.push(`PAGEERROR ${e.message}`));
await ap.goto(`http://127.0.0.1:${PORT + 1}/`);
await ap.waitForFunction(() => window.__sb?.live?.state, null, { timeout: 60_000 });
await ap.evaluate(() => localStorage.setItem("sb.record.activity", "hike"));
const live = (fn, ...a) => ap.evaluate(([f, x]) => window.__sb.live[f](...x), [fn, a]);
const tabNow = () => ap.evaluate(() => document.querySelector('.tab[aria-selected="true"]')?.id.replace("tab-", ""));
const gFixes = scenarios.one[0].fixes.map((f, i) => ({ ...f, t: Date.now() - 3 * 3600_000 + i * 5000 }));

// A real recording: Start, fixes, Stop and save.
await ap.click("#tab-record");
await ap.click(".rec-button");
await ap.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 20_000 });
await ap.evaluate((fx) => window.__stand.feed(fx), gFixes);
await ap.waitForTimeout(800);
const recorded = (await ap.evaluate(() => window.__stand.library()))[0]?.hikeId;
await live("stop");
await ap.waitForFunction(() => document.querySelector('.tab[aria-selected="true"]')?.id === "tab-you" && document.querySelector(".you-summary:not([hidden]) .you-sum-stats"), null, { timeout: 60_000 }).catch(() => {});
const after = await ap.evaluate(() => ({ tab: document.querySelector('.tab[aria-selected="true"]')?.id, hike: document.querySelector(".you-summary:not([hidden]) .you-sum-stats")?.dataset.hike, title: document.querySelector(".you-sum-title")?.dataset.fitText, earned: [...document.querySelectorAll(".you-earned-item")].map((i) => i.dataset.series ?? i.dataset.kind) }));
numbers.appSummary = { recorded, ...after };
check(after.tab === "tab-you" && after.hike === recorded, "real app: Stop and save opens the You tab with that hike's summary", JSON.stringify(numbers.appSummary));
await capture("app-summary", { p: ap, down: true, looks: ["light", "dark"] });
await ap.click(".you-sum-done");
await settle(ap);
check(await ap.evaluate(() => window.__sbYou.state().view === "list" && !document.querySelector(".you-list").hidden), "real app: Done shows the You list with the new hike in it");

// A debug replay: Stop and save stays on the Record tab.
await ap.click("#tab-record");
await live("replay", { hikeId: "g4-replay", fixes: gFixes.map((f) => ({ ...f, t: f.t + 4 * 3600_000 })), speed: 10, route: null });
await ap.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 20_000 });
await live("stop");
await ap.waitForTimeout(1500);
const afterReplay = { tab: await tabNow(), view: await ap.evaluate(() => window.__sbYou.state().view) };
check(afterReplay.tab === "record" && afterReplay.view !== "summary", "real app: a debug replay never opens the summary", JSON.stringify(afterReplay));

// An import, and a track whose meta marks it a replay, never open it either.
await ap.evaluate((fx) => {
  window.__stand.addTrack({ hikeId: "g4-import", source: "import", startedAt: fx[0].t, stoppedAt: fx.at(-1).t, importFile: "walk.gpx", importFormat: "gpx" }, fx);
  window.__stand.addTrack({ hikeId: "g4-replay-meta", startedAt: fx[0].t + 1000, stoppedAt: fx.at(-1).t, replay: { source: "20261128-120158" } }, fx);
  for (const hikeId of ["g4-import", "g4-replay-meta"]) window.dispatchEvent(new CustomEvent("sb-hike-saved", { detail: { hikeId } }));
}, gFixes);
await ap.waitForTimeout(1500);
const afterImport = { tab: await tabNow(), view: await ap.evaluate(() => window.__sbYou.state().view), skipped: appLogs.filter((l) => l.startsWith("SB_YOU_SUMMARY_SKIP")).length };
check(afterImport.tab === "record" && afterImport.view !== "summary" && afterImport.skipped === 2, "real app: an imported track and one whose meta says replay never open the summary", JSON.stringify(afterImport));

// A replay stopped through the plugin, not the tab (as a phone gate may), never holds back the
// next real hike's summary.
await live("replay", { hikeId: "g4-replay-2", fixes: gFixes.map((f) => ({ ...f, t: f.t + 8 * 3600_000 })), speed: 10, route: null });
await ap.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 20_000 });
await ap.evaluate(() => window.__sbRecorderStandIn.stop());
await ap.click("#tab-explore");
await ap.click("#tab-record");
await ap.waitForFunction(() => !window.__sb.live.state().recording && document.querySelector('.rec-button[data-state="start"]'), null, { timeout: 20_000 });
await ap.click(".rec-button");
await ap.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 20_000 });
await ap.evaluate((fx) => window.__stand.feed(fx), gFixes.map((f) => ({ ...f, t: f.t + 12 * 3600_000 })));
await ap.waitForTimeout(800);
const second = (await ap.evaluate(() => window.__stand.library().find((s) => s.recording)))?.hikeId;
await live("stop");
await ap.waitForFunction((id) => document.querySelector(".you-summary:not([hidden]) .you-sum-stats")?.dataset.hike === id, second, { timeout: 60_000 }).catch(() => {});
const afterPluginStop = { second, tab: await tabNow(), hike: await ap.evaluate(() => document.querySelector(".you-summary:not([hidden]) .you-sum-stats")?.dataset.hike ?? null) };
check(!!second && afterPluginStop.tab === "you" && afterPluginStop.hike === second, "real app: after a replay stopped through the plugin, the next real hike still opens its summary", JSON.stringify(afterPluginStop));
await app.close();
appServer.kill();

// ---- 6. the audit --------------------------------------------------------------------------------
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const states = [...new Set(results.map((r) => r.state))];
const lowest = Object.fromEntries([...new Set(results.map((r) => r.scheme))].map((l) => [l, Math.min(...results.filter((r) => r.scheme === l).map((r) => r.min))]));
const worst = Object.entries(lowest).sort((a, b) => a[1] - b[1])[0];
numbers.audit = { captures: results.length, states: states.length, lowest, colourPairs: results.reduce((a, r) => a + r.checked, 0), wraps: results.reduce((a, r) => a + r.wraps.length, 0), clipped: results.reduce((a, r) => a + r.clipped.length, 0), overflow: results.filter((r) => r.overflowX).length };
check(!bad.length, `audit: ${states.length} states, ${results.length} captures at 360, 390 and 412 px in ${LOOKS.length} looks`, `lowest contrast ${worst[1].toFixed(2)}:1 (${worst[0]}); ${numbers.audit.wraps} short wraps, ${numbers.audit.clipped} clipped, ${numbers.audit.overflow} sideways scrolls; ${numbers.audit.colourPairs} colour pairs`);
for (const r of bad.slice(0, 16)) console.log(`      ${r.file}: ${JSON.stringify({ fails: r.fails.slice(0, 2), wraps: r.wraps.slice(0, 2), clipped: r.clipped.slice(0, 2), overflowX: r.overflowX })}`);
const errors = [...logs, ...appLogs].filter((l) => /PAGEERROR|_ERROR/.test(l));
check(!errors.length, "no page errors", errors.slice(0, 3).join(" | "));
writeFileSync(join(OUT, "gate-4-you.json"), JSON.stringify({ numbers, checks, results: results.map(({ fails, wraps, clipped, ...r }) => ({ ...r, fails: fails.slice(0, 5), wraps: wraps.slice(0, 5), clipped: clipped.slice(0, 5) })), logs: logs.slice(0, 200), appLogs: appLogs.slice(0, 100) }, null, 2));
console.log(`note  lowest contrast by look: ${Object.entries(lowest).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")}`);
console.log(`screenshots: ${SHOTS}`);
console.log(failed ? `gate 4 you: ${failed} FAILED` : "gate 4 you: pass");
process.exit(failed ? 1 : 0);
