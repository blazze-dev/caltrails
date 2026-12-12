// Headless gate for job T (docs/themes/HANDOFF.md section 5, items 1, 4 and the motion half of
// 5): the theme choice through Settings, every look's tokens and map flavor, a cold start in a
// saved theme, and when the drift and swirl run. The thirteen-look screen audit is the Phase 2
// and Phase 3 gates run with SB_LOOKS (app/test/looks.mjs); the phone half is the overseer's.
//
//   node app/test/gate-T.mjs <built web root> <playwright module> <out dir> <packs dir>
//
// A stand-in for the native plugin keeps user data in this page's localStorage under a test key,
// so Settings saves for real and a reload reads the saved theme back, as after a force stop.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { protomapsFlavor } from "../style/style.ts";

const [webRoot, playwrightPath, outDir, packsDir] = process.argv.slice(2).map((p) => resolve(p));
const { chromium } = await import(playwrightPath);
const HERE = fileURLToPath(new URL(".", import.meta.url));
const THEMES = JSON.parse(readFileSync(new URL("../../docs/themes/themes.json", import.meta.url), "utf8"));
const NAMED = THEMES.filter((t) => t.id !== "trailhead");
const SHOTS = join(outDir, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const PORT = 4693;
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), webRoot, String(PORT), packsDir], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

const checks = [];
const check = (ok, what, detail = "") => {
  checks.push({ ok: Boolean(ok), what, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `  (${detail})` : ""}`);
};

// The plugin stand-in: user data in localStorage, no tracks, recording when ?rec=recording.
const standIn = () => {
  const KEY = "sb.gateT.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  const recording = new URL(location.href).searchParams.get("rec") === "recording";
  const startedAt = Date.now() - 600_000;
  window.__sbRecorderStandIn = {
    async getUserData() {
      return read();
    },
    async setUserData({ data, revision }) {
      const now = read();
      if (revision !== undefined && revision !== now.revision) throw Object.assign(new Error("CONFLICT"), { code: "CONFLICT" });
      const next = { data, revision: now.revision + 1, savedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    },
    async listTracks() {
      return { tracks: [] };
    },
    async listTrash() {
      return { tracks: [] };
    },
    async status() {
      return { recording, hikeId: recording ? "test" : null, startedAt: recording ? startedAt : null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset }) {
      return { hikeId: "test", text: "", lines: 0, fromOffset: byteOffset, nextOffset: byteOffset, size: 0, more: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
  // What the first frame draws: read in the first animation frame, before anything is painted.
  requestAnimationFrame(() => {
    const root = document.documentElement;
    window.__sbFirstFrame = { theme: root.dataset.theme ?? "system", paper: getComputedStyle(root).getPropertyValue("--paper").trim() };
  });
};

const ctx = await chromium.launchPersistentContext(join(outDir, "profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  geolocation: { latitude: 37.9235, longitude: -122.5965, accuracy: 18 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.emulateMedia({ colorScheme: "light" });
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.waitForSelector(".card", { timeout: 60_000 });

const hex = (c) => {
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (!m) {
    const t = c.trim().toLowerCase();
    return /^#[0-9a-f]{3}$/.test(t) ? "#" + [...t.slice(1)].map((x) => x + x).join("") : t;
  }
  return "#" + m[1].split(/[\s,/]+/).slice(0, 3).map((v) => Math.round(+v).toString(16).padStart(2, "0")).join("");
};
// The map's land colour as its style says it: the Protomaps earth layer's fill.
const mapLand = (which) =>
  page.evaluate(async (w) => {
    const m = w === "map" ? (await window.__sb.mapReady).map : window.__sb.exploreMap();
    if (!m) return null;
    if (!m.isStyleLoaded()) await new Promise((r) => m.once("styledata", r));
    for (let i = 0; i < 40 && !m.isStyleLoaded(); i++) await new Promise((r) => setTimeout(r, 100));
    const earth = m.getStyle().layers.find((l) => l.id === "earth");
    return earth?.paint?.["fill-color"] ?? null;
  }, which);

// Open each map once so both exist: the Map tab, and Explore's map view.
await page.click("#tab-map");
await page.evaluate(async () => {
  const { map } = await window.__sb.mapReady;
  if (!map.loaded()) await new Promise((r) => map.once("idle", r));
});
await page.click("#tab-explore");
await page.click('.seg-button[data-view="map"]');
await page.waitForFunction(() => Boolean(window.__sb.exploreMap()), null, { timeout: 60_000 });
await page.click('.seg-button[data-view="list"]');
await page.evaluate(() => (window.__sbMarker = "no reload"));

// ---- 1. every row through Settings: repaints the screen and both maps, no restart -----------
// Expected map land from the style module itself (Trailhead light and dark) and themes.json.
const ROWS = [
  { value: "light", paper: "#ffffff", land: protomapsFlavor("light").earth },
  { value: "dark", paper: "#1c211e", land: protomapsFlavor("dark").earth },
  ...NAMED.map((t) => ({ value: t.id, paper: t.ui.paper[0], land: t.map.land })),
  { value: "system", paper: "#ffffff", land: protomapsFlavor("light").earth },
];
await page.evaluate(() => window.__sb.live.openSettings());
const rows = await page.$$eval('.you-radio[name="you-theme"]', (els) => els.map((e) => ({ value: e.value, label: e.closest("label").textContent.trim(), dots: e.closest("label").querySelectorAll(".you-swatch i").length })));
check(rows.length === 14, "Settings lists 14 theme rows", rows.map((r) => r.label).join(", "));
check(rows[0].value === "system" && rows[0].dots === 0 && rows.slice(1).every((r) => r.dots === 3), "every row but Same as the phone ends in three dots");
check(JSON.stringify(rows.slice(3).map((r) => r.value)) === JSON.stringify(NAMED.map((t) => t.id)), "named themes in themes.json order, quiet to loud");
for (const row of ROWS) {
  await page.evaluate(() => window.__sb.live.openSettings());
  await page.locator(`.you-radio[name="you-theme"][value="${row.value}"]`).check();
  await page.waitForTimeout(300);
  const got = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? "system",
    paper: getComputedStyle(document.documentElement).getPropertyValue("--paper").trim(),
    saved: JSON.parse(localStorage.getItem("sb.gateT.userdata") ?? "{}").data?.settings?.theme,
    mirror: JSON.parse(localStorage.getItem("sb.settings.v1") ?? "{}").theme,
    marker: window.__sbMarker,
  }));
  await page.screenshot({ path: join(SHOTS, `settings-${row.value}.png`) });
  const land = [await mapLand("map"), await mapLand("explore")].map((c) => (c ? hex(c) : c));
  check(
    got.theme === (row.value === "system" ? "system" : row.value) && hex(got.paper) === row.paper && land.every((l) => l === hex(row.land)) && got.saved === row.value && got.mirror === row.value && got.marker === "no reload",
    `choose ${row.value}: screen and both maps repaint, saved, no restart`,
    `paper ${hex(got.paper)}, map land ${land.join(" / ")}, saved ${got.saved}`,
  );
}

// ---- 2. cold start in each named theme: the first frame is the theme -----------------------
for (const t of NAMED) {
  await page.evaluate(() => window.__sb.live.openSettings());
  await page.locator(`.you-radio[name="you-theme"][value="${t.id}"]`).check();
  await page.waitForTimeout(200);
  await page.reload();
  await page.waitForFunction(() => window.__sbFirstFrame, null, { timeout: 30_000 });
  const first = await page.evaluate(() => window.__sbFirstFrame);
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 120_000 });
  const after = await page.evaluate(() => document.documentElement.dataset.theme);
  check(first.theme === t.id && hex(first.paper) === t.ui.paper[0] && after === t.id, `cold start in ${t.name}: first frame in the theme`, `first frame ${first.theme} ${hex(first.paper)}`);
}

// ---- 3. drift and swirl: run on Explore, stop on the Map tab, while recording, hidden, reduced motion
const motion = () =>
  page.evaluate(() => {
    const a = document.getAnimations().filter((x) => x.effect?.pseudoElement === "::before" && x.effect.target === document.body);
    return a.length ? a.map((x) => getComputedStyle(document.body, "::before").animationPlayState).join(",") : "none";
  });
for (const t of NAMED.filter((x) => x.motion)) {
  await page.evaluate((id) => window.__sbSetLook(id), t.id);
  await page.click("#tab-explore");
  await page.waitForTimeout(200);
  const explore = await motion();
  await page.click("#tab-map");
  await page.waitForTimeout(200);
  const onMap = await motion();
  await page.click("#tab-explore");
  // Hidden: the page's own visibilitychange handler (theme.ts) with document.hidden reading true.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hidden = await motion();
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const reduced = await motion();
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  // Stopped means the layer is gone (themes.css): no animation left to run.
  check(explore === "running" && onMap === "none" && hidden === "none" && reduced === "none", `${t.name} ${t.motion}: runs on Explore, stops on the Map tab, hidden and under reduced motion`, `explore ${explore}, map ${onMap}, hidden ${hidden}, reduced ${reduced}`);
}
// While a hike records: the Record tab comes up live from the plugin's status.
await page.goto(`http://127.0.0.1:${PORT}/?rec=recording`);
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 120_000 });
await page.evaluate(() => window.__sbSetLook("libertycap"));
await page.click("#tab-record");
const live = await page.waitForSelector(".panel-record.is-live", { timeout: 20_000 }).then(() => true).catch(() => false);
await page.click("#tab-explore");
await page.waitForTimeout(200);
const recording = await motion();
check(live && recording === "none", "Liberty Cap swirl stops while a hike records", `live screen ${live}, swirl ${recording}`);

check(errors.length === 0, "no page errors", errors.slice(0, 3).join(" | "));
await ctx.close();
const failed = checks.filter((c) => !c.ok);
writeFileSync(join(outDir, "gate-T.json"), JSON.stringify({ checks }, null, 1));
console.log(`${checks.length} checks, ${failed.length} failing`);
process.exit(failed.length ? 1 : 0);
