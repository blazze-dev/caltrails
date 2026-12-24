// Headless gate for job 2.10 Trail page.
//
//   node app/test/gate-2.10.mjs <built web root> <playwright module> <out dir> [packs dir] [--curated]
//
// Opens five hikes in airplane-like conditions (no network after the forecast step) and checks:
// every profile draws, the route draws on the map, and every number on the page equals the search
// record formatted in Node with the app's own unit rules (app/src/shared/units.ts). Then Save,
// Mark done, no Export GPX button (the feature was cut), Start this hike, and the
// forecast: loaded online, still shown with its age after going offline. Every state is captured
// at 360, 390 and 412 px, light and dark, and audited. Until job 2.4 there are no curated hikes,
// so it picks five index hikes of different shapes; --curated picks five curated ones.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { formatDistance, formatDuration, formatElevation } from "../src/shared/units.ts";
import { decodePolyline } from "../src/explore/search-data.ts";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const curatedOnly = process.argv.includes("--curated");
const [webRoot, playwrightPath, outDir, packsArg] = args;
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "norcal"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));

const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const file = (kind) => manifest.files.find((f) => f.kind === kind);
if (!file("search") || !file("geometry")) {
  console.log(JSON.stringify({ waiting: "the pack has no search or geometry file yet" }));
  process.exit(3);
}
const search = JSON.parse(readFileSync(join(packs, file("search").name), "utf8"));
const geometry = readFileSync(join(packs, file("geometry").name));
const detailOf = (h) => JSON.parse(geometry.subarray(h.detail[0], h.detail[0] + h.detail[1]).toString("utf8"));

// --- five hikes ------------------------------------------------------------------------------
const HOME = [-122.545, 37.906]; // Mill Valley
const near = (h) => Math.hypot((h.start[0] - HOME[0]) * Math.cos((HOME[1] * Math.PI) / 180), h.start[1] - HOME[1]);
const pool = search.hikes.filter((h) => h.kind === "hike" && (!curatedOnly || h.curated) && detailOf(h).profile).sort((a, b) => near(a) - near(b));
const picks = [];
const take = (pred) => {
  const h = pool.find((x) => pred(x) && !picks.includes(x));
  if (h) picks.push(h);
};
if (curatedOnly) pool.slice(0, 5).forEach((h) => picks.push(h));
else {
  take((h) => h.name === "Tennessee Valley Trail");
  for (const shape of ["loop", "lollipop", "point-to-point"]) take((h) => h.shape === shape && h.km >= 3 && h.km <= 15);
  take((h) => h.source === "route" && h.km >= 3);
  while (picks.length < 5) take(() => true);
}

const SHAPE = { loop: "Loop", lollipop: "Loop with a stem", "out-and-back": "Out and back", "point-to-point": "Point to point" };
const DIFF = { easy: "Easy", moderate: "Moderate", hard: "Hard" };
const expected = (h) => [
  formatDistance(h.km * 1000),
  h.climbM === null ? "Unknown" : formatElevation(h.climbM),
  h.timeH === null ? "Unknown" : formatDuration(h.timeH * 3600),
  DIFF[h.difficulty] ?? "Unknown",
  SHAPE[h.shape] ?? "Unknown",
];

// Its own port when another run holds the usual one.
const PORT = Number(process.env.GATE_PORT ?? 4621);

// --- browser ---------------------------------------------------------------------------------
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), String(PORT), packs], { stdio: "ignore" });
process.on("exit", () => server.kill()); // never leave a server holding a port
await new Promise((r) => setTimeout(r, 600));

// Stand-in for the native plugin's user data and share sheet, kept in localStorage.
const standIn = () => {
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  window.__sbShared = [];
  window.__sbRecorderStandIn = {
    async getUserData() {
      return read();
    },
    async setUserData({ data, expectRevision }) {
      const doc = read();
      if (expectRevision !== undefined && expectRevision !== doc.revision) throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
      const next = { data, revision: doc.revision + 1, savedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    },
    async shareFile(o) {
      window.__sbShared.push(o);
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
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  userAgent: "CalTrails",
  geolocation: { latitude: HOME[1], longitude: HOME[0], accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
const logs = [];
page.on("console", (m) => /SB_(TRAIL|PACKS|SEARCH)|ERROR/.test(m.text()) && logs.push(m.text().slice(0, 300)));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
const results = [];
const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
async function capture(state, prepare) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      if (prepare) await prepare();
      await page.waitForTimeout(500);
      // The names are refitted on the next frame after a new width, and headless may not draw one
      // until asked: draw two before anything is measured.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const a = await lookAudit(page, scheme);
      const shot = `${state}-${scheme}-${w}.png`;
      await page.screenshot({ path: join(SHOTS, shot) });
      results.push({ state, scheme, width: w, ...a, file: shot });
    }
  }
}
const start = async () => {
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
  await page.waitForFunction(() => window.__sb.exploreData.then((d) => Boolean(d)), null, { timeout: 60_000 });
};
const open = async (h) => {
  await page.evaluate((id) => window.__sb.openHike(id), h.id);
  await page.waitForFunction((id) => {
    const s = window.__sb.trailState();
    return s && s.id === id && s.profilePoints > 1 && s.mapLoaded && s.routeRendered > 0;
  }, h.id, { timeout: 60_000 });
};
const scrollTo = (sel) => page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: "center" }), sel);

// The weather service stays unreachable until the forecast step, so no hike has a kept forecast.
let weatherOnline = false;
await page.route("https://api.weather.gov/**", (route) => (weatherOnline ? route.continue() : route.abort("internetdisconnected")));
// Offline as the app sees it: no weather service and navigator.onLine false. Pack files and the
// app's own assets still come from the local server, as they do from the phone's own storage.
const goOffline = () =>
  page.evaluate(() => {
    Object.defineProperty(Navigator.prototype, "onLine", { get: () => false, configurable: true });
    window.dispatchEvent(new Event("offline"));
  });

await start();
const checks = [];
for (const h of picks) {
  await open(h);
  const state = await page.evaluate(() => window.__sb.trailState());
  const shown = await page.evaluate(() => [...document.querySelectorAll(".trail-stats dd")].map((e) => e.textContent));
  const want = expected(h);
  const d = detailOf(h);
  const linePoints = d.lines.map((l) => decodePolyline(l).length);
  checks.push({
    id: h.id,
    name: h.name,
    shape: h.shape,
    numbersMatch: JSON.stringify(shown) === JSON.stringify(want),
    shown,
    want,
    profilePoints: state.profilePoints,
    expectedProfilePoints: h.shape === "out-and-back" ? 2 * d.profile.elevM.length - 1 : d.profile.elevM.length,
    routeRendered: state.routeRendered,
    linesMatch: JSON.stringify(state.lines) === JSON.stringify(linePoints),
  });
}

// Profile drag moves the marker and the dot.
await scrollTo(".profile-chart");
const box = await page.locator(".profile-chart").boundingBox();
await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.6);
await page.mouse.up();
const readout = await page.textContent(".profile-readout");

// Save, Mark done, Start this hike, on the last hike opened. Export GPX was cut (2026-12-09).
const last = picks[picks.length - 1];
await page.click('[data-trail="save"]');
await page.locator(".sheet .save-row", { hasText: "Saved" }).click();
await page.click('.sheet [data-act="done"]');
await page.waitForSelector('[data-trail="save"][aria-pressed="true"]');
await page.click('[data-trail="done"]');
await page.waitForSelector(".sheet .field-input");
await capture("trail-mark-done-sheet");
await page.click('.sheet [data-act="mark"]');
await page.waitForSelector('[data-trail="done"][aria-pressed="true"]');
const gpxButtons = await page.locator('[data-trail="gpx"]').count();
const userData = await page.evaluate(() => JSON.parse(localStorage.getItem("sb.test.userdata")).data);
// Saved survives a reload. The forecast is fetched for real from api.weather.gov.
weatherOnline = true;
await start();
await open(last);
const savedAfterReload = await page.getAttribute('[data-trail="save"]', "aria-pressed");
await page.waitForSelector(".wx-list, .wx .trail-msg", { timeout: 30_000 });
const forecastOnline = await page.evaluate(() => window.__sb.trailState().weather);
await scrollTo(".wx");
await capture("trail-weather-online");
await page.evaluate(() => document.querySelector(".trail-scroll").scrollTo(0, 0));
await capture("trail-top");
await scrollTo(".profile-chart");
await capture("trail-profile");
await scrollTo(".place-list");
await capture("trail-getting-there");

// Offline: the kept forecast with its age; a hike never fetched says it needs a connection.
weatherOnline = false;
await start();
await goOffline();
await open(last);
await page.waitForSelector(".wx-list, .wx .trail-msg", { timeout: 30_000 });
const offlineState = await page.evaluate(() => ({ weather: window.__sb.trailState().weather, age: document.querySelector(".wx [data-age]")?.textContent ?? null }));
await scrollTo(".wx");
await capture("trail-weather-offline-kept");
await open(picks[0]);
await page.waitForSelector(".wx .trail-msg", { timeout: 30_000 });
const offlineNone = await page.evaluate(() => ({ weather: window.__sb.trailState().weather, text: document.querySelector(".wx .trail-msg")?.textContent }));
await scrollTo(".wx");
await capture("trail-weather-offline-none");

await page.click('[data-trail="start"]');
await page.waitForSelector(".rec-route:not([hidden])");
const recordRoute = await page.textContent(".rec-route-name");
await capture("record-following");
await ctx.close();
server.kill();

const auditFails = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const ok =
  checks.every((c) => c.numbersMatch && c.profilePoints === c.expectedProfilePoints && c.routeRendered > 0 && c.linesMatch) &&
  Boolean(readout) &&
  gpxButtons === 0 &&
  savedAfterReload === "true" &&
  forecastOnline === "fresh" &&
  offlineState.weather === "cached" &&
  /^Forecast updated/.test(offlineState.age ?? "") &&
  offlineNone.weather === "offline" &&
  recordRoute === picks[0].name && // Start this hike is pressed on the first hike's page
  !auditFails.length;
const summary = {
  hikes: curatedOnly ? "five curated hikes" : "five index hikes (no curated hikes before job 2.4)",
  checks,
  profileReadout: readout,
  gpxButtons,
  userData,
  savedAfterReload,
  forecastOnline,
  offlineState,
  offlineNone,
  recordRoute,
  captures: results.length,
  lowestContrast: Object.fromEntries(LOOKS.map((s) => [s, Math.min(...results.filter((r) => r.scheme === s).map((r) => r.min))])),
  failingCaptures: auditFails.length,
  logs: logs.slice(0, 15),
  pass: ok,
};
writeFileSync(join(OUT, "gate-2.10.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of auditFails) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }));
process.exit(ok ? 0 : 1);
