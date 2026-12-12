// Headless gate for B11, phone text size: Explore, a trail page, Record, You and Settings captured
// at text zoom 1.0, 1.3 and 2.0 at 360, 390 and 412 px, light and dark, and audited for contrast,
// wraps, clipping and sideways overflow.
//
//   node app/test/gate-b11.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Headless has no system font size, so scaleText multiplies every element's font size by the zoom,
// which is what a WebView does with the system font size: text grows and boxes keep their width. The phone half (Settings > Display > Font size) is checked on the device.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const ZOOMS = (process.env.B11_ZOOMS ?? "1,1.3,2").split(",").map(Number);
// The You tab reads fixture tracks from <web root>/fixture (see HANDOFF-DESIGN.md section 2).
{
  const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
  const { Terrain } = await import(join(HERE, "..", "..", "pipeline", "lib", "terrain.mjs"));
  const { makeFixtures } = await import(join(HERE, "..", "src", "you", "test", "fixtures.mjs"));
  const terrain = new Terrain(join(packs, manifest.files.find((f) => f.kind === "terrain").name), 12);
  await makeFixtures(join(resolve(webRoot), "fixture"), terrain);
  await terrain.close();
}
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4651", packs], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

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
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
const logs = [];
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
const results = [];
const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
let zoom = 1;
// Scales every element's font size by z, as a WebView does for the system font size: text grows,
// boxes keep the width the phone gives them. The sizes go in a stylesheet with !important, so the
// app's own fitting (inline sizes) cannot undo them, as it cannot undo the system setting.
function scaleText(z) {
  document.getElementById("b11-scale")?.remove();
  if (z === 1) return;
  for (const el of document.querySelectorAll("[data-fit]")) el.style.fontSize = ""; // fit again from the real size
  const els = [...document.querySelectorAll("body *")].filter((el) => !(el instanceof SVGElement) && !el.closest("svg, canvas"));
  const rules = [];
  els.forEach((el, i) => {
    el.setAttribute("data-b11-i", String(i));
    if (z !== 1) rules.push(`[data-b11-i="${i}"]{font-size:${parseFloat(getComputedStyle(el).fontSize) * z}px!important}`);
  });
  const style = document.createElement("style");
  style.id = "b11-scale";
  style.textContent = rules.join("");
  document.head.append(style);
}
async function capture(state) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of LOOKS) {
      await page.evaluate(scaleText, zoom); // the phone's text size is in place before the app reads it
      await page.evaluate((z) => (window.__sbTextZoom = z), zoom);
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // the app reads the size and fits again
      await page.waitForTimeout(600);
      const a = await lookAudit(page, scheme);
      await page.screenshot({ path: join(SHOTS, `${state}-z${zoom}-${scheme}-${w}.png`) });
      if (process.env.B11_DEBUG && a.clipped.length)
        a.dbg = await page.evaluate(() => [...document.querySelectorAll(".card-park, .card-name, .fit-line")].filter((e) => getComputedStyle(e).whiteSpace === "nowrap" && e.scrollWidth > e.clientWidth + 1).slice(0, 2).map((e) => ({ cls: e.className, fit: e.dataset.fit, style: e.getAttribute("style"), sw: e.scrollWidth, cw: e.clientWidth, fs: getComputedStyle(e).fontSize, big: document.documentElement.hasAttribute("data-big-text"), vis: e.offsetParent !== null })));
      if (a.overflowX) {
        // Name the elements that stick out past the window or their own scroll box.
        a.wide = await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll("body *")) {
            const r = el.getBoundingClientRect();
            if (r.width && r.right > innerWidth + 1 && !el.closest(".maplibregl-map, svg, canvas")) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} right=${Math.round(r.right)}`);
          }
          for (const el of document.querySelectorAll("body *")) {
            const st = getComputedStyle(el);
            if (st.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.matches("input, .maplibregl-canvas-container, .maplibregl-map, canvas")) out.push(`box ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${el.scrollWidth}>${el.clientWidth}`);
          }
          const sc = document.querySelector(".trail-scroll");
          if (sc) {
            const lim = sc.getBoundingClientRect().right;
            for (const el of sc.querySelectorAll("*")) if (el.scrollWidth > sc.clientWidth + 1 && !el.closest("svg, canvas")) out.push(`sw ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${el.scrollWidth}`);
            for (const el of sc.querySelectorAll("*")) {
              const r = el.getBoundingClientRect();
              if (r.width && r.right > lim + 1 && !el.closest("svg, canvas")) out.push(`in-scroll ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} right=${Math.round(r.right)} lim=${Math.round(lim)}`);
            }
          }
          return out.slice(0, 8);
        });
      }
      results.push({ state, zoom, scheme, width: w, ...a });
    }
  }
}
await page.goto("http://127.0.0.1:4651/");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.waitForSelector(".list-results .card", { timeout: 60_000 });
for (zoom of ZOOMS) {
  await page.click("#tab-explore");
  await page.waitForSelector(".list-results .card");
  await capture("explore");
  await page.locator(".list-results .card .card-open").first().click();
  await page.waitForSelector(".trail-layer .trail-name");
  await capture("trail");
  await page.click('[data-trail="back"]');
  await page.waitForSelector(".trail-layer", { state: "detached" });
  await page.click("#tab-record");
  await page.waitForTimeout(800);
  await capture("record");
  await page.click("#tab-you");
  await page.waitForTimeout(800);
  await capture("you");
  await page.click(".you-open-settings");
  await page.waitForSelector(".you-settings:not([hidden]) .you-radio");
  await capture("settings");
  await page.keyboard.press("Escape");
  const back = page.locator(".you-settings [data-back], .you-settings .you-back, .you-settings button[aria-label*=Back i]").first();
  if (await back.count()) await back.click();
  await page.waitForTimeout(300);
}
await ctx.close();
server.kill();

const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const byView = {};
for (const r of bad) (byView[`${r.state} z${r.zoom}`] ??= []).push(r);
const summary = { captures: results.length, failingCaptures: bad.length, failingByView: Object.fromEntries(Object.entries(byView).map(([k, v]) => [k, v.length])), logs: logs.slice(0, 10), pass: !bad.length };
writeFileSync(join(OUT, "gate-b11.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of bad.slice(0, 40)) console.log("FAIL", f.state, `z${f.zoom}`, f.scheme, f.width, JSON.stringify({ fails: f.fails.slice(0, 3), wraps: f.wraps.slice(0, 3), clipped: f.clipped.slice(0, 3), overflowX: f.overflowX, wide: f.wide, dbg: f.dbg }).slice(0, 900));
process.exit(bad.length ? 1 : 0);
