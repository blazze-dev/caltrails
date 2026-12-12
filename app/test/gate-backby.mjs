// Headless gate for D.6 job 1, "Back by X, N min before sunset, rain Y%".
//
//   node app/test/gate-backby.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// The clock is fixed at 10:00 on 2026-12-12 in Los Angeles. On a trail page the line must read
// the time now plus the hike's time, a sunset gap that puts sunset near 4:55 PM, and "rain 20%"
// only when the forecast gives 20 (no rain part when the weather service does not answer). On
// idle Record, following that hike, the same line shows. Captured at 360, 390 and 412 px, light
// and dark, and audited (five-word lines, 7:1 contrast, no overflow).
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
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4671", packs], { stdio: "ignore" });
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
await page.clock.setFixedTime(NOW);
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
async function capture(state) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.waitForTimeout(500);
      const a = await lookAudit(page, scheme);
      await page.screenshot({ path: join(SHOTS, `${state}-${scheme}-${w}.png`) });
      results.push({ state, scheme, width: w, ...a });
    }
  }
}
const FORMAT = /^Back by (\d{1,2}):(\d{2})\u00a0?([AP]M), ((?:\d+ h )?\d+ min) (before|after) sunset(?:, rain (\d+)%)?$/;
const lineText = async (sel) => (await page.locator(`${sel} > span`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim().replace(/\u00a0/g, " ")).join(", ");
const verify = (name, text, wantRain) => {
  const m = FORMAT.exec(text.replace(/ (AM|PM)/, "\u00a0$1")) ?? FORMAT.exec(text);
  checks[`${name}: format`] = !!m;
  if (!m) return void (checks[`${name}: text`] = text);
  // The time: now (10:00) plus the hike's hours, to the minute.
  const want = new Date(NOW.getTime() + hike.timeH * 3_600_000);
  const wantText = want.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).replace(/\u202f/g, " ");
  checks[`${name}: time`] = text.startsWith(`Back by ${wantText}`) || text.startsWith(`Back by ${wantText.replace(" ", "\u00a0")}`);
  // Sunset implied by the gap lands near 4:55 PM in Los Angeles on 12 December.
  const gap = m[4].includes(" h ") ? Number(m[4].split(" h ")[0]) * 60 + parseInt(m[4].split(" h ")[1]) : parseInt(m[4]);
  const sunset = new Date(want.getTime() + (m[5] === "before" ? gap : -gap) * 60_000);
  const la = new Date(sunset.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const mins = la.getHours() * 60 + la.getMinutes();
  checks[`${name}: sunset near 4:55 PM`] = mins >= 16 * 60 + 45 && mins <= 17 * 60 + 5;
  checks[`${name}: rain`] = wantRain === null ? m[6] === undefined : m[6] === String(wantRain);
  checks[`${name}: text`] = text;
};

await page.goto("http://127.0.0.1:4671/");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.waitForSelector(".list-results .card", { timeout: 60_000 });
await page.evaluate((id) => window.__sb.openHike?.(id), hike.id).catch(() => {});
if (!(await page.locator(".trail-name").count())) {
  await page.fill(".search-input", hike.name);
  await page.waitForTimeout(500);
  await page.locator(".list-results .card .card-open").first().click();
}
await page.waitForSelector(".trail-layer .trail-name");
await page.waitForTimeout(1500);
verify("Trail, no forecast", await lineText(".trail-backby"), null);
await capture("trail-no-rain");
rain = 20;
await page.click('[data-trail="back"]');
await page.waitForSelector(".trail-layer", { state: "detached" });
await page.fill(".search-input", hike.name);
await page.waitForTimeout(500);
await page.locator(".list-results .card .card-open").first().click();
await page.waitForSelector(".trail-layer .trail-name");
await page.waitForFunction(() => /rain \d+%/.test(document.querySelector(".trail-backby")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => {});
verify("Trail, rain 20", await lineText(".trail-backby"), 20);
await capture("trail-rain");
// Idle Record, following this hike.
await page.click('[data-trail="start"]');
await page.waitForTimeout(2500);
if (await page.locator(".rec-backby:not(:empty)").count()) {
  verify("Record, rain 20", await lineText(".rec-backby"), 20);
  await capture("record");
} else {
  checks["Record: line shown"] = false;
}
await ctx.close();
server.kill();
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const pass = Object.entries(checks).every(([k, v]) => k.endsWith(": text") || v) && !bad.length;
const summary = { hike: `${hike.name} (${hike.timeH} h)`, checks, captures: results.length, failingCaptures: bad.length, logs: logs.slice(0, 6), pass };
writeFileSync(join(OUT, "gate-backby.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of bad.slice(0, 12)) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails.slice(0, 2), wraps: f.wraps.slice(0, 2), clipped: f.clipped.slice(0, 2), overflowX: f.overflowX }).slice(0, 400));
process.exit(pass ? 0 : 1);
