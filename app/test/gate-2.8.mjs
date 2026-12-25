// Headless gate for job 2.8: every state of the frame, Explore, Map, Record and You at 360, 390
// and 412 px, light and dark, with contrast, line wraps and overflow audited and a screenshot of
// each. Uses the real NorCal pack from pipeline/out/norcal through the page's own OPFS copy.
//
//   node app/test/gate-2.8.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Pass a frozen copy of the pack as [packs dir] while lane D may be rebuilding pipeline/out/.
//
// The phone half of the gate (airplane cold start, 30 s pan fps, OPFS on the phone) is
// app/test/phone-gate-2.8.mjs.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const [webRoot, playwrightPath, outDir, packsDir] = process.argv.slice(2).map((p) => resolve(p));
const { chromium } = await import(playwrightPath);
const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHOTS = join(outDir, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
const SCHEMES = LOOKS;
const MOUNT_TAM = { latitude: 37.9235, longitude: -122.5965, accuracy: 18 };

// Test packs: one whose checksum is wrong, one whose file is missing.
const bad = join(outDir, "packs-bad");
const readfail = join(outDir, "packs-readfail");
for (const dir of [bad, readfail]) mkdirSync(dir, { recursive: true });
const TINY = "caltrails test file\n";
writeFileSync(join(bad, "tiny.bin"), TINY);
const manifest = (files) => JSON.stringify({ id: "test", name: "Test region", box: [0, 0, 1, 1], built: "2026-11-28T00:00:00Z", files });
writeFileSync(join(bad, "manifest.json"), manifest([{ kind: "terrain", name: "tiny.bin", bytes: TINY.length, sha256: "0".repeat(64) }]));
writeFileSync(join(readfail, "manifest.json"), manifest([{ kind: "trails", name: "gone.pmtiles", bytes: 1000, sha256: "1".repeat(64) }]));

const servers = [
  [4601, packsDir],
  [4605, bad],
  [4606, readfail],
].map(([port, packs]) => spawn(process.execPath, [join(HERE, "serve.mjs"), webRoot, String(port), ...(packs ? [packs] : [])], { stdio: "ignore" }));
process.on("exit", () => servers.forEach((s) => s.kill())); // never leave a server holding a port
await new Promise((r) => setTimeout(r, 600));

// Stand-in for the native recorder, so the Record tab's states can be shown in a browser.
// ?rec=idle | recording | denied | locationoff
const recorderStandIn = () => {
  const mode = new URL(location.href).searchParams.get("rec");
  if (!mode) return;
  let recording = mode === "recording";
  const startedAt = Date.now() - 4_980_000;
  const lines = [];
  if (recording) {
    for (let i = 0; i < 2400; i++) {
      const h = 120 + i * 0.22;
      const hPa = 1013.25 * Math.pow(1 - h / 44330.77, 1 / 0.190263);
      lines.push(JSON.stringify({ t: startedAt + i * 2000, lat: 37.905 + i * 0.0000135, lon: -122.57 - i * 0.000003, alt: h + 30, acc: 4, spd: 1.1, brg: 10, hPa: +hPa.toFixed(3) }));
    }
  }
  const text = lines.length ? lines.join("\n") + "\n" : "";
  const fail = (code) => Object.assign(new Error(code), { code });
  window.__sbRecorderStandIn = {
    async start() {
      if (mode === "denied") throw fail("DENIED");
      if (mode === "locationoff") throw fail("LOCATION_OFF");
      recording = true;
      return { hikeId: "test", path: "", batteryExempt: true };
    },
    async stop() {
      recording = false;
      return { hikeId: "test", startedAt, fixes: lines.length, bytes: text.length };
    },
    async status() {
      return { recording, hikeId: recording ? "test" : null, startedAt: recording ? startedAt : null, fixes: lines.length, bytes: text.length, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset }) {
      const chunk = text.slice(byteOffset);
      return { hikeId: "test", text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
};

const results = [];
const numbers = {};
const ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

async function capture(page, state, prepare) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of SCHEMES) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      if (prepare) await prepare(scheme);
      await page.waitForTimeout(250);
      const a = await lookAudit(page, scheme);
      const file = `${state}-${scheme}-${w}.png`;
      await page.screenshot({ path: join(SHOTS, file) });
      results.push({ state, scheme, width: w, ...a, file });
    }
  }
}

const tab = (page, id) => page.click(`#tab-${id}`);
const waitPhase = async (page, phase, timeout = 300_000) => {
  await page.waitForFunction((p) => [p, "failed", "missing", "space"].includes(window.__sb?.packs.state.phase), phase, { timeout });
  const state = await page.evaluate(() => ({ phase: window.__sb.packs.state.phase, message: window.__sb.packs.state.message }));
  if (state.phase !== phase) throw new Error(`packs ended ${JSON.stringify(state)}, expected ${phase}`);
};
const mapIdle = (page) =>
  page.evaluate(async () => {
    const { map } = await window.__sb.mapReady;
    if (!map.loaded() || !map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
    await new Promise((r) => setTimeout(r, 300));
    if (!map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
  });

// 1. First run on an empty profile: copy with progress, then ready, map, location, record, you.
const profile = join(outDir, "profile");
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  args: ARGS,
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  geolocation: MOUNT_TAM,
  permissions: ["geolocation"],
});
await ctx.addInitScript(recorderStandIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
const logs = [];
page.on("console", (m) => m.text().startsWith("SB_") && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
const cdp = await ctx.newCDPSession(page);
await cdp.send("Network.enable");
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: 12e6, uploadThroughput: -1 });
await page.goto("http://127.0.0.1:4601/?rec=idle");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "copying" && window.__sb.packs.state.done > 60e6, null, { timeout: 120_000 });
await capture(page, "explore-copying");
await tab(page, "map");
await capture(page, "map-copying");
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await waitPhase(page, "ready", 600_000);
await page.reload();
await waitPhase(page, "ready");
numbers.coldStartFromOpfs = await page.evaluate(() => ({ ms: window.__sb.packs.state.ms, copiedBytes: window.__sb.packs.state.copiedBytes }));
await tab(page, "explore");
await capture(page, "explore-ready");

await tab(page, "map");
await mapIdle(page);
numbers.map = await page.evaluate(async () => {
  const h = await window.__sb.mapReady;
  return { zoom: +h.map.getZoom().toFixed(2), center: h.map.getCenter().toArray().map((n) => +n.toFixed(4)), ...h.rendered() };
});
await capture(page, "map", async () => mapIdle(page));
numbers.mapDark = await page.evaluate(async () => (await window.__sb.mapReady).rendered());

await page.click(".map-locate");
await page.waitForSelector(".me-dot", { timeout: 20_000 });
await page.evaluate(async () => {
  const { map } = await window.__sb.mapReady;
  await new Promise((r) => setTimeout(r, 800));
  if (!map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
});
await capture(page, "map-location", async () => mapIdle(page));

await ctx.clearPermissions();
await page.reload();
await waitPhase(page, "ready");
await tab(page, "map");
await mapIdle(page);
await page.click(".map-locate");
await page.waitForSelector('.map-banner[data-kind="denied"]', { timeout: 20_000 });
await capture(page, "map-denied", async () => mapIdle(page));

await tab(page, "record");
await capture(page, "record-idle");
for (const mode of ["recording", "denied", "locationoff"]) {
  await page.goto(`http://127.0.0.1:4601/?rec=${mode}`);
  await waitPhase(page, "ready");
  await tab(page, "record");
  if (mode !== "recording") await page.click(".rec-button");
  else await page.waitForFunction(() => document.querySelector(".rec-button")?.textContent === "Stop recording");
  await page.waitForTimeout(400);
  if (mode === "recording") numbers.recording = await page.evaluate(() => [...document.querySelectorAll(".rec-value")].map((e) => e.textContent));
  await capture(page, `record-${mode}`);
}
await tab(page, "you");
await capture(page, "you-loading");
numbers.storage = await page.evaluate(async () => {
  const e = await navigator.storage.estimate();
  return { usage: e.usage, quota: e.quota, state: window.__sb.packs.state.usage };
});
// A full phone with every pack already verified still opens: nothing needs writing on a cold start.
{
  const s = await ctx.newCDPSession(page);
  await s.send("Storage.overrideQuotaForOrigin", { origin: "http://127.0.0.1:4601", quotaSize: numbers.storage.usage + 1_000_000 });
  await page.goto("http://127.0.0.1:4601/?rec=idle");
  await page.waitForFunction(() => ["ready", "failed", "space"].includes(window.__sb?.packs.state.phase), null, { timeout: 60_000 });
  numbers.fullPhoneVerified = await page.evaluate(() => window.__sb.packs.state.phase);
  await s.send("Storage.overrideQuotaForOrigin", { origin: "http://127.0.0.1:4601" });
}
await ctx.close();
// A first run on a phone without room: "Not enough space" with a way out, never stuck on checking.
{
  const browser = await chromium.launch({ args: ARGS });
  const c = await browser.newContext({ deviceScaleFactor: 2 });
  const p = await c.newPage();
  const s = await c.newCDPSession(p);
  await s.send("Storage.overrideQuotaForOrigin", { origin: "http://127.0.0.1:4601", quotaSize: 50_000_000 });
  await p.goto("http://127.0.0.1:4601/");
  await p.waitForFunction(() => ["ready", "failed", "space", "missing"].includes(window.__sb?.packs.state.phase), null, { timeout: 60_000 });
  numbers.fullPhoneFirstRun = await p.evaluate(() => ({ phase: window.__sb.packs.state.phase, button: document.querySelector('.pack-state [data-act="retry"]')?.textContent ?? null }));
  await capture(p, "explore-space");
  await browser.close();
}

// 2. Problem states, each on an empty profile.
const problemStates = [];
for (const [state, url] of [
  ["missing", "http://127.0.0.1:4601/?packs=nowhere/"],
  ["checksum", "http://127.0.0.1:4605/"],
  ["readfail", "http://127.0.0.1:4606/"],
]) {
  const browser = await chromium.launch({ args: ARGS });
  const c = await browser.newContext({ deviceScaleFactor: 2 });
  const p = await c.newPage();
  p.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
  await p.goto(url);
  await p.waitForFunction(() => ["missing", "failed", "space"].includes(window.__sb?.packs.state.phase), null, { timeout: 60_000 });
  // Each problem must be the right one: missing, a checksum failure, a read failure.
  const want = { missing: { phase: "missing" }, checksum: { phase: "failed", reason: "checksum" }, readfail: { phase: "failed", reason: "read" } }[state];
  const got = await p.evaluate(() => ({ phase: window.__sb.packs.state.phase, reason: window.__sb.packs.state.reason }));
  problemStates.push({ state, want, got, ok: got.phase === want.phase && (!want.reason || got.reason === want.reason) });
  await capture(p, `explore-${state}`);
  if (state === "missing") {
    await tab(p, "map");
    await capture(p, "map-missing");
  }
  await browser.close();
}
for (const s of servers) s.kill();

const fails = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
numbers.problemStates = problemStates;
const problemsOk =
  problemStates.length === 3 &&
  problemStates.every((s) => s.ok) &&
  numbers.fullPhoneVerified === "ready" &&
  numbers.fullPhoneFirstRun?.phase === "space" &&
  numbers.fullPhoneFirstRun?.button === "Check again";
const byScheme = Object.fromEntries(SCHEMES.map((s) => [s, Math.min(...results.filter((r) => r.scheme === s).map((r) => r.min))]));
const summary = {
  captures: results.length,
  contrastChecks: results.reduce((n, r) => n + r.checked, 0),
  lowestContrast: byScheme,
  failingCaptures: fails.length,
  numbers,
  logs: logs.filter((l) => /PACKS|MAP_IDLE|PACK_COPY|ERROR|FATAL/.test(l)).slice(0, 40),
};
writeFileSync(join(outDir, "gate-2.8.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of fails) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }));
if (!problemsOk) console.log("FAIL problem states", JSON.stringify({ problemStates, fullPhoneVerified: numbers.fullPhoneVerified, fullPhoneFirstRun: numbers.fullPhoneFirstRun }));
process.exit(fails.length || !problemsOk ? 1 : 0);
