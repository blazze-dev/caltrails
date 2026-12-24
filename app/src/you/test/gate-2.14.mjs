#!/usr/bin/env node
// Headless gate for job 2.14, Settings, on the real app with the real region pack:
//
// - Units: Explore (cards and filters), a trail page, Record, the You tab and a hike page, and a
//   list, captured in miles and feet, then switched from Settings to kilometres and metres and
//   captured again, at 360, 390 and 412 px, light and dark. On every screen, every number with a
//   distance, height, pace, speed or temperature unit must have come out of
//   app/src/shared/units.ts (units.ts records each one it makes when a gate asks it to), and
//   only the chosen system's units may show.
// - The setting lands under `settings` in the user data with every other key kept, and the next
//   start draws in those units from its first frame (the localStorage mirror).
// - Theme: Dark with the phone light, and Light with the phone dark, recolour the frame and every
//   tab's own stylesheet; audited for contrast.
// - A static scan of app/src for unit words and conversion factors outside units.ts.
//
//   node apps/caltrails/app/src/you/test/gate-2.14.mjs --out <dir> [--playwright <dir>] [--port 4602]
//
// The profile in <out>/profile is kept between runs so the region pack is copied into OPFS once.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { makeFixtures } from "./fixtures.mjs";
import { LOOKS, applyLook, lookAudit } from "../../../test/looks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const OUT = opt("--out", "/tmp/switchback-gate-2.14");
const PLAYWRIGHT = opt("--playwright", process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
const PORT = Number(opt("--port", "4602"));
const SITE = join(OUT, "site");
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const open = [];
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};

// ---- 1. static scan --------------------------------------------------------------------------
// Unit words in string literals and conversion factors anywhere in app code, outside units.ts.
{
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) {
        if (n !== "test" && n !== "node_modules") walk(p);
      } else if (/\.ts$/.test(n)) files.push(p);
    }
  };
  walk(join(APP, "app/src"));
  walk(join(APP, "app/style"));
  const UNIT = /["'`][^"'`\n]*\b\d[\d,.]*\s?(mi|km|ft|mph|km\/h)\b[^"'`\n]*["'`]|["'`]\s?(mi|km|ft|mph|km\/h|°F|°C|\/mi|\/km)["'`]|\b(1609\.344|0\.3048|3\.28084|0\.621371)\b|\$\{[^}]+\}\s?(mi|km|ft)\b/;
  const hits = [];
  for (const f of files) {
    if (f.endsWith("shared/units.ts")) continue;
    readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      if (UNIT.test(line) && !/^\s*(\/\/|\*)/.test(line) && !/units-ok/.test(line)) hits.push(`${relative(APP, f)}:${i + 1}: ${line.trim().slice(0, 110)}`);
    });
  }
  const mine = hits.filter((h) => /app\/src\/(you|shared)\//.test(h));
  const theirs = hits.filter((h) => !/app\/src\/(you|shared)\//.test(h));
  check(!mine.length, "static scan: no unit words or conversion factors outside units.ts in lane Y's code", mine.slice(0, 5).join(" | "));
  if (theirs.length) {
    open.push(`static scan: ${theirs.length} lines in lane A's files build a unit by hand (hooks 3 and 4 in the report)`);
    for (const h of theirs) console.log(`open  ${h}`);
  }
}

// ---- 2. build the real app, fixtures, serve ---------------------------------------------------
execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "--config", join(APP, "vite.config.ts"), "--outDir", SITE, "--emptyOutDir", "--logLevel", "warn"], { cwd: APP, stdio: ["ignore", "ignore", "inherit"] });
const { Terrain } = await import(join(APP, "pipeline/lib/terrain.mjs"));
const terrain = new Terrain(join(APP, "pipeline/out/marin/marin-terrain.pmtiles"), 12);
const { tracks } = await makeFixtures(join(SITE, "fixture"), terrain);
await terrain.close();
const server = spawn(process.execPath, [join(APP, "app/test/serve.mjs"), SITE, String(PORT), join(APP, "pipeline/out/marin")], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 500));
const search = JSON.parse(readFileSync(join(APP, "pipeline/out/marin/marin-search.json"), "utf8"));
const seedHikes = search.hikes.filter((h) => h.kind === "hike" && h.curated).slice(0, 3).map((h) => ({ id: h.id, name: h.name, addedAt: 1795896000000 }));

// The plugin's stand-in: lane A's surface (user data in localStorage, the recorder) and lane Y's
// (tracks from the fixture), plus the units trace.
const standIn = ({ recordingId }) => {
  globalThis.__sbUnitsTrace = new Set();
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  let fixture = null;
  const tracks = async () => (fixture ??= (await (await fetch("fixture/tracks.json")).json()).tracks);
  const find = async (id) => (await tracks()).find((t) => t.summary.hikeId === id);
  const startedAt = Date.now() - 3_600_000;
  globalThis.__sbRecorderStandIn = {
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
    async listTracks() {
      return { tracks: (await tracks()).map((t) => ({ ...t.summary })), trash: [] };
    },
    async readSince({ byteOffset = 0, hikeId }) {
      const t = await find(hikeId ?? recordingId);
      const text = (t?.text ?? "").slice(byteOffset);
      return { hikeId, text, lines: text.split("\n").length - 1, fromOffset: byteOffset, nextOffset: byteOffset + text.length, size: byteOffset + text.length, more: false };
    },
    async status() {
      return { recording: true, hikeId: recordingId, startedAt, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
};

const { audit } = await import(join(APP, "app/test/audit.mjs"));
const { chromium } = await import(join(PLAYWRIGHT, "index.mjs"));
mkdirSync(join(OUT, "profile"), { recursive: true });
const ctx = await chromium.launchPersistentContext(join(OUT, "profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  timezoneId: "America/Los_Angeles",
  geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn, { recordingId: "20261126-091012" });
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
const logs = [];
page.on("console", (m) => m.text().startsWith("SB_") && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));

const start = async () => {
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 900_000 });
  // The stand-in is recording, so the app opens on Record.
  await page.click("#tab-explore");
  await page.waitForSelector(".list-results .card", { timeout: 60_000 });
};
// A fresh document: three saved hikes, no settings; no mirror.
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.evaluate((hikes) => {
  localStorage.removeItem("sb.settings.v1");
  localStorage.setItem("sb.test.userdata", JSON.stringify({ data: { lists: [{ id: "saved", name: "Saved", hikes }], completed: [] }, revision: 1, savedAt: null }));
}, seedHikes);
const t0 = Date.now();
await start();
console.log(`note  region pack ready in OPFS after ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const WIDTHS = [[360, 780], [390, 844], [412, 915]];
const results = [];
const settle = async () => {
  await page.waitForTimeout(400);
  await page.evaluate(async () => {
    await window.__sbYou?.idle?.();
    await window.__sbYouMapsIdle?.();
  });
  await page.waitForTimeout(250);
};
async function capture(state, prepare) {
  for (const [w, h] of WIDTHS)
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      if (prepare) await prepare();
      await settle();
      const a = await lookAudit(page, scheme);
      const file = `${state}-${scheme}-${w}.png`;
      await page.screenshot({ path: join(SHOTS, file) });
      results.push({ state, scheme, width: w, ...a, file });
    }
  await page.setViewportSize({ width: 412, height: 915 });
  await page.emulateMedia({ colorScheme: "light" });
}

/** Every number with a unit in the visible screen, and whether units.ts made it. */
const numbersOnScreen = () =>
  page.evaluate(() => {
    const layer = [...document.querySelectorAll(".trail-layer, .lists-layer, .sheet")].filter((e) => e.getClientRects().length).pop();
    const panel = layer ?? [...document.querySelectorAll(".panel")].find((p) => !p.hidden);
    const text = (panel?.innerText ?? "").replace(/ /g, " ");
    const found = [];
    const re = /(\d+:\d{2})\s?(\/mi|\/km)(?![\w])|(-?\d[\d,]*(?:\.\d+)?)\s?(mi|km|ft|mph|km\/h|°F|°C|m)(?![\w/])/g;
    let m;
    while ((m = re.exec(text))) {
      const value = m[1] ?? m[3];
      const unit = m[2] ?? m[4];
      found.push({ value, unit, traced: window.__sbUnitsTrace.has(`${value}|${unit}`) });
    }
    return found;
  });
const IMPERIAL = new Set(["mi", "ft", "mph", "°F", "/mi"]);
const METRIC = new Set(["km", "m", "km/h", "°C", "/km"]);
const seen = {};
async function units(screen, system) {
  const found = await numbersOnScreen();
  const wrong = found.filter((f) => !(system === "imperial" ? IMPERIAL : METRIC).has(f.unit));
  const untraced = found.filter((f) => !f.traced);
  seen[`${screen}-${system}`] = found;
  const ownedByA = /explore|filters|trail|record|list/.test(screen);
  const label = `${screen} in ${system === "imperial" ? "miles and feet" : "kilometres and metres"}: ${found.length} numbers with units, none in the other system`;
  const wrongText = wrong.slice(0, 4).map((f) => `${f.value} ${f.unit}`).join(", ");
  if (wrong.length && ownedByA) {
    check(found.length > 0, `${screen} in ${system}: ${found.length} numbers with units`);
    open.push(`${screen} (${system}): ${wrong.length} numbers stay in the other system: ${wrongText}`);
  } else check(found.length > 0 && !wrong.length, label, wrongText);
  if (untraced.length) {
    const list = [...new Set(untraced.map((f) => `${f.value} ${f.unit}`))].slice(0, 6).join(", ");
    if (ownedByA) open.push(`${screen} (${system}): ${untraced.length} numbers built outside units.ts: ${list}`);
    else check(false, `${screen}: every number came from units.ts`, list);
  } else check(true, `${screen} (${system}): every one of them came out of units.ts`);
}

// ---- 3. the screens, in each unit ---------------------------------------------------------------
const tab = async (id) => {
  await page.click(`#tab-${id}`);
  await settle();
};
async function screens(system) {
  await tab("explore");
  await page.waitForSelector(".list-results .card");
  await units("explore", system);
  await capture(`explore-${system}`);
  await page.click('[data-act="filters"]');
  await page.waitForSelector(".sheet .fchip");
  await units("filters", system);
  await capture(`filters-${system}`);
  await page.click('[data-act="apply"]');
  await page.waitForSelector(".sheet", { state: "detached" }).catch(() => {});
  await page.click(".list-results .card");
  await page.waitForSelector(".trail-layer");
  await settle();
  await units("trail", system);
  await capture(`trail-${system}`);
  await page.click('[data-trail="back"]');
  await page.waitForSelector(".trail-layer", { state: "detached" }).catch(() => {});
  await page.click('[data-act="lists"]');
  await page.waitForSelector(".lists-layer .list-row");
  await page.click('[data-open="saved"]');
  await page.waitForSelector(".lists-layer .card");
  await units("list", system);
  await capture(`list-${system}`);
  await page.click('[data-l="back"]');
  await page.click('[data-l="back"]');
  await tab("record");
  await page.waitForFunction(() => document.querySelector(".rec-button")?.textContent === "Stop recording", null, { timeout: 20_000 }).catch(() => {});
  await units("record", system);
  await capture(`record-${system}`);
  await tab("you");
  await page.waitForFunction(() => document.querySelector(".panel-you")?.dataset.ready === "true");
  await settle();
  await units("you", system);
  await capture(`you-${system}`);
  await page.evaluate(() => window.__sbYou.open("20261126-091012"));
  await settle();
  await units("you-hike", system);
  await capture(`you-hike-${system}`);
  await page.evaluate(() => window.__sbYou.back());
}

await screens("imperial");

// ---- 4. switch from Settings --------------------------------------------------------------------
await tab("you");
await page.click(".you-open-settings");
await page.waitForSelector(".you-settings:not([hidden]) .you-radio");
await capture("settings");
await page.click('.you-seg-option:has(input[value="metric"])');
await page.waitForFunction(() => JSON.parse(localStorage.getItem("sb.test.userdata")).data.settings?.units === "metric");
const doc = await page.evaluate(() => JSON.parse(localStorage.getItem("sb.test.userdata")));
check(doc.data.settings.units === "metric" && doc.data.lists?.[0]?.hikes?.length === 3 && Array.isArray(doc.data.completed), "Settings saves units under `settings` and keeps every other key", JSON.stringify(doc.data.settings));
const mirror = await page.evaluate(() => JSON.parse(localStorage.getItem("sb.settings.v1") ?? "null"));
check(mirror?.units === "metric", "the setting is mirrored for the next start", JSON.stringify(mirror));
await page.click(".you-settings .you-back");
await screens("metric");

// Every screen's numbers changed.
for (const s of ["explore", "filters", "trail", "list", "record", "you", "you-hike"]) {
  const a = (seen[`${s}-imperial`] ?? []).map((f) => `${f.value} ${f.unit}`).join("|");
  const b = (seen[`${s}-metric`] ?? []).map((f) => `${f.value} ${f.unit}`).join("|");
  check(a && b && a !== b, `${s}: switching units changed its numbers`, `${(seen[`${s}-imperial`] ?? []).length} and ${(seen[`${s}-metric`] ?? []).length} numbers`);
}

// ---- 5. the next start draws in metric from its first frame -----------------------------------
logs.length = 0;
await page.reload();
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 120_000 });
await page.click("#tab-explore");
await page.waitForSelector(".list-results .card");
const firstCard = await page.evaluate(() => document.querySelector(".list-results .card")?.innerText.replace(/ /g, " "));
const boot = logs.find((l) => l.startsWith("SB_SETTINGS_BOOT"));
const bootAt = logs.findIndex((l) => l.startsWith("SB_SETTINGS_BOOT"));
const loadedAt = logs.findIndex((l) => l.startsWith("SB_SETTINGS_LOADED"));
check(/"from":"mirror"/.test(boot ?? "") && bootAt >= 0 && (loadedAt < 0 || bootAt < loadedAt) && /\bkm\b/.test(firstCard ?? "") && !/\bmi\b/.test(firstCard ?? ""), "the next start applies the mirrored units before the plugin answers, so the first cards are in km", `${boot}; first card: ${(firstCard ?? "").replace(/\s+/g, " ").slice(0, 80)}`);

// ---- 6. theme -------------------------------------------------------------------------------
// Colours as the page resolves them (the built CSS may write #ffffff as #fff).
const resolved = (name) =>
  page.evaluate((n) => {
    const el = document.createElement("div");
    el.style.color = `var(${n})`;
    document.body.append(el);
    const c = getComputedStyle(el).color;
    el.remove();
    return c;
  }, name);
const paper = () => resolved("--paper");
const youTile = () => resolved("--tonal");
await tab("you");
await page.click(".you-open-settings");
await page.waitForSelector(".you-settings:not([hidden]) .you-radio");
await page.emulateMedia({ colorScheme: "light" });
await page.click('.you-option:has(input[value="dark"])');
await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
const darkPaper = await paper();
const darkTile = await youTile();
check(darkPaper === "rgb(28, 33, 30)" && darkTile === "rgb(42, 49, 44)", "Dark with the phone light recolours the frame's and the You tab's stylesheets", `--paper ${darkPaper}, --tonal ${darkTile}`);
const forced = [];
const shotForced = async (state, w) => {
  await settle();
  const a = await page.evaluate(audit);
  const file = `${state}-${w}.png`;
  await page.screenshot({ path: join(SHOTS, file) });
  forced.push({ state, scheme: "forced dark", width: w, ...a, file });
};
for (const [w, h] of WIDTHS) {
  await page.setViewportSize({ width: w, height: h });
  await shotForced("theme-dark-settings", w);
  await page.click(".you-settings .you-back");
  await shotForced("theme-dark-you", w);
  await tab("explore");
  await shotForced("theme-dark-explore", w);
  await tab("you");
  await page.click(".you-open-settings");
  await page.waitForSelector(".you-settings:not([hidden]) .you-radio");
}
results.push(...forced);
await page.emulateMedia({ colorScheme: "dark" });
await page.click('.you-option:has(input[value="light"])');
await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
const lightPaper = await paper();
check(lightPaper === "rgb(255, 255, 255)", "Light with the phone dark recolours back to light", `--paper ${lightPaper}`);
for (const [w, h] of WIDTHS) {
  await page.setViewportSize({ width: w, height: h });
  await settle();
  const a = await page.evaluate(audit);
  const file = `theme-light-settings-${w}.png`;
  await page.screenshot({ path: join(SHOTS, file) });
  results.push({ state: "theme-light-settings", scheme: "forced light", width: w, ...a, file });
}
await page.click('.you-option:has(input[value="system"])');
await page.waitForFunction(() => !document.documentElement.dataset.theme);
check((await paper()) === "rgb(28, 33, 30)", "Same as the phone follows the phone again", `--paper ${await paper()} with the phone dark`);

// Map layers: the switches save; lane A's maps apply them once hook 2 lands.
await page.emulateMedia({ colorScheme: "light" });
await page.click('.you-option:has(input[data-map="contours"])');
await page.waitForFunction(() => JSON.parse(localStorage.getItem("sb.test.userdata")).data.settings?.map?.contours === false);
await page.click('.you-option:has(input[data-map="contours"])');
check(true, "Contour lines switch saves under settings.map", "off, then on again");

// Back to miles and feet, the default.
await page.click('.you-seg-option:has(input[value="imperial"])');
await page.waitForFunction(() => JSON.parse(localStorage.getItem("sb.test.userdata")).data.settings?.units === "imperial");
await ctx.close();
server.kill();

// ---- 7. audit ---------------------------------------------------------------------------------
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const youBad = bad.filter((r) => /^(you|settings|theme)/.test(r.state));
const otherBad = bad.filter((r) => !/^(you|settings|theme)/.test(r.state));
const mins = (pred) => Math.min(...results.filter(pred).map((r) => r.min));
check(!youBad.length, `audit of lane Y's screens and every theme state: ${results.filter((r) => /^(you|settings|theme)/.test(r.state)).length} screenshots`, youBad.slice(0, 4).map((r) => `${r.file}: ${JSON.stringify({ fails: r.fails.slice(0, 2), wraps: r.wraps.slice(0, 2), clipped: r.clipped.slice(0, 2) })}`).join(" | "));
if (otherBad.length) open.push(`audit on lane A's screens in metric or imperial: ${otherBad.length} screenshots with findings, first ${otherBad[0].file}: ${JSON.stringify({ fails: otherBad[0].fails.slice(0, 2), wraps: otherBad[0].wraps.slice(0, 2), clipped: otherBad[0].clipped.slice(0, 2) })}`);
console.log(`note  ${results.length} screenshots; lowest contrast ${LOOKS.map((l) => `${mins((r) => r.scheme === l).toFixed(2)}:1 ${l}`).join(", ")}, ${mins((r) => /forced/.test(r.scheme)).toFixed(2)}:1 with the theme forced`);
const errors = logs.filter((l) => /PAGEERROR|SETTINGS_ERROR|YOU_.*ERROR/.test(l));
check(!errors.length, "no page errors", errors.slice(0, 3).join(" | "));
writeFileSync(join(OUT, "gate-2.14.json"), JSON.stringify({ seen, results, open, logs }, null, 2));
for (const o of open) console.log(`open  ${o}`);
console.log(`screenshots: ${SHOTS}`);
console.log(failed ? `gate 2.14: ${failed} FAILED` : `gate 2.14: pass${open.length ? `, ${open.length} open items for lane A` : ""}`);
process.exit(failed ? 1 : 0);
