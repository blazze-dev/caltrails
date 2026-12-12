// Headless gate for D.6 job 7, "Your past hikes" on the trail page.
//
//   node app/test/gate-past.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Seeds Completed and the cached track facts for one hike. Two past hikes show no section; four
// show four rows; seven show the latest five, newest first. Each row holds a date, a pace bar
// and a time. Captured at 360, 390 and 412 px, light and dark, at text zoom 1 and 2, and audited.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "marin"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4672", packs], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));
const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const search = JSON.parse(readFileSync(join(packs, manifest.files.find((f) => f.kind === "search").name), "utf8"));
const hike = search.hikes.find((h) => h.kind === "hike" && !h.longTrail && h.timeH > 1 && h.timeH < 3) ?? search.hikes.find((h) => h.kind === "hike");
const NOW = new Date("2026-12-12T18:00:00Z"); // 10:00 in Los Angeles

const standIn = () => {
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  window.__sbWrites = { ok: 0, conflicts: 0 };
  window.__sbRecorderStandIn = {
    async getUserData() {
      return read();
    },
    async setUserData({ data, expectRevision }) {
      const doc = read();
      if (expectRevision !== undefined && expectRevision !== doc.revision) {
        window.__sbWrites.conflicts++;
        throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
      }
      const next = { data, revision: doc.revision + 1, savedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(next));
      window.__sbWrites.ok++;
      return next;
    },
    async shareFile(o) {
      return { to: "share", fileName: o.name, uri: "content://test", bytes: o.text.length };
    },
    async status() {
      return { recording: false, hikeId: null, startedAt: null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: null, batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
};


rmSync(join(OUT, "profile"), { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(join(OUT, "profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 390, height: 844 },
  timezoneId: "America/Los_Angeles",
  locale: "en-US",
  geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
let rain = null; // null: the service does not answer
await page.route("https://api.weather.gov/**", (r) => {
  if (rain === null) return r.abort("failed");
  const url = r.request().url();
  if (url.includes("/points/")) return r.fulfill({ json: { properties: { forecast: "https://api.weather.gov/gridpoints/MTR/1,1/forecast" } } });
  return r.fulfill({ json: { properties: { periods: [{ name: "Today", startTime: "2026-12-12T08:00:00-08:00", endTime: "2026-12-12T18:00:00-08:00", isDaytime: true, temperature: 55, temperatureUnit: "F", shortForecast: "Mostly cloudy", probabilityOfPrecipitation: { value: rain }, windSpeed: "5 mph", windDirection: "W" }] } } });
});
const logs = [];
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
const results = [];
const checks = {};
const WIDTHS = [[360, 780], [390, 844], [412, 915]];

function scaleText(z) {
  document.getElementById("b11-scale")?.remove();
  if (z === 1) return;
  for (const el of document.querySelectorAll("[data-fit]")) el.style.fontSize = "";
  const els = [...document.querySelectorAll("body *")].filter((el) => !(el instanceof SVGElement) && !el.closest("svg, canvas"));
  const rules = [];
  els.forEach((el, i) => {
    el.setAttribute("data-b11-i", String(i));
    rules.push(`[data-b11-i="${i}"]{font-size:${parseFloat(getComputedStyle(el).fontSize) * z}px!important}`);
  });
  const style = document.createElement("style");
  style.id = "b11-scale";
  style.textContent = rules.join("");
  document.head.append(style);
}
let zoom = 1;
async function capture(state) {
  for (const [w, h] of WIDTHS)
    for (const scheme of LOOKS) {
      await page.evaluate(scaleText, zoom);
      await page.evaluate((z) => (window.__sbTextZoom = z), zoom);
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.waitForTimeout(500);
      await page.evaluate(() => document.querySelector(".trail-past")?.scrollIntoView({ block: "center" }));
      const a = await lookAudit(page, scheme);
      await page.screenshot({ path: join(SHOTS, `${state}-z${zoom}-${scheme}-${w}.png`) });
      results.push({ state, zoom, scheme, width: w, ...a });
    }
}
const DAY = 86_400_000;
async function seed(n) {
  await page.evaluate(
    ({ id, n, now, day }) => {
      localStorage.clear();
      const completed = [];
      for (let i = 0; i < n; i++) {
        const t = now - (i + 1) * 9 * day;
        const d = new Date(t);
        completed.push({ hikeId: id, name: "x", date: d.toISOString().slice(0, 10), trackId: `t${i}`, addedAt: t });
        // Slower and faster walks of the same 5 km, so the bars differ.
        const movingS = 3000 + ((i * 7) % 5) * 420;
        localStorage.setItem(`sb.you.facts.v2.t${i}`, JSON.stringify({ sig: "[]", facts: { hikeId: `t${i}`, startedAt: t, distanceM: 5000, movingS, totalS: movingS + 300, climbM: 100, highPointM: 100, fixes: 10, elevationSource: "terrain", bounds: null, line: [] } }));
      }
      localStorage.setItem("sb.test.userdata", JSON.stringify({ data: { completed }, revision: 1, savedAt: null }));
    },
    { id: hike.id, n, now: Date.now(), day: DAY },
  );
}
async function open() {
  await page.goto("http://127.0.0.1:4672/");
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
  await page.waitForSelector(".list-results .card", { timeout: 60_000 });
  await page.fill(".search-input", hike.name);
  await page.waitForTimeout(500);
  await page.locator(".list-results .card .card-open").first().click();
  await page.waitForSelector(".trail-layer .trail-name");
  await page.waitForTimeout(800);
}
const read = () => page.evaluate(() => {
  const s = document.querySelector(".trail-past");
  const rows = [...(s?.querySelectorAll(".past-row") ?? [])];
  return {
    shown: !!s,
    rows: rows.length,
    dates: rows.map((r) => r.querySelector(".past-date").textContent),
    widths: rows.map((r) => parseFloat(r.querySelector(".past-fill").style.width)),
    times: rows.map((r) => r.querySelector(".past-time").textContent),
    labels: rows.map((r) => r.querySelector(".past-bar").getAttribute("aria-label")),
    belowActions: !!s && !!(document.querySelector(".trail-actions-wrap").compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING),
  };
});
await page.goto("http://127.0.0.1:4672/");
await seed(2);
await open();
let r = await read();
checks["two past hikes: no section"] = !r.shown;
await seed(4);
await open();
r = await read();
checks["four past hikes: four rows under the actions"] = r.shown && r.rows === 4 && r.belowActions;
checks["rows run newest first"] = r.dates.every((d, i) => i === 0 || new Date(r.dates[i - 1]) > new Date(d));
checks["the fastest walk has the longest bar, every bar is 8% to 100%"] = Math.max(...r.widths) === 100 && Math.min(...r.widths) >= 8 && new Set(r.widths).size > 1;
checks["every bar names its pace and every row its time"] = r.labels.every((l) => /^Pace \d+:\d\d/.test(l)) && r.times.every((t) => /\d/.test(t));
checks["detail"] = JSON.stringify(r);
for (zoom of [1, 2]) await capture("past-4");
zoom = 1;
await page.evaluate(scaleText, 1);
await seed(7);
await open();
r = await read();
checks["seven past hikes: the latest five"] = r.rows === 5;
await capture("past-7");
await ctx.close();
server.kill();
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const pass = Object.entries(checks).every(([k, v]) => k === "detail" || v) && !bad.length;
const summary = { hike: hike.name, checks, captures: results.length, failingCaptures: bad.length, logs: logs.slice(0, 6), pass };
writeFileSync(join(OUT, "gate-past.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of bad.slice(0, 12)) console.log("FAIL", f.state, `z${f.zoom}`, f.scheme, f.width, JSON.stringify({ fails: f.fails.slice(0, 2), wraps: f.wraps.slice(0, 2), clipped: f.clipped.slice(0, 2), overflowX: f.overflowX }).slice(0, 400));
process.exit(pass ? 0 : 1);
