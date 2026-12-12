// Headless rehearsal of the Phase 2 gate (app/test/phase-2-flow.mjs), light then dark, at 412 px.
//
//   node app/test/gate-phase-2.mjs <built web root> <playwright module> <out dir> <packs dir> <tracks dir>
//
// The page runs as in airplane mode: navigator.onLine is false from the first script and the
// weather service is unreachable. The native plugin is played by a stand-in installed the way the
// phone's bridge installs it (window.Capacitor with plugin headers), so the You tab's own code
// runs unchanged; it serves the owner's track 20261128-120158 from <tracks dir> (a local, git-
// ignored copy pulled by native/track-report.mjs), read only. Every step's screen is audited.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { PAST_HIKE, runPhase2 } from "./phase-2-flow.mjs";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsDir, tracksDir] = process.argv.slice(2).map((p) => resolve(p));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(playwrightPath);
const track = {
  meta: JSON.parse(readFileSync(join(tracksDir, `${PAST_HIKE}.meta.json`), "utf8")),
  text: readFileSync(join(tracksDir, `${PAST_HIKE}.jsonl`), "utf8"),
};

const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4641", packsDir], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

// The phone's bridge, played in the page: plugin headers plus nativePromise and nativeCallback.
const bridge = ({ meta, text }) => {
  Object.defineProperty(Navigator.prototype, "onLine", { get: () => false, configurable: true });
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  const summary = {
    hikeId: meta.hikeId,
    source: "recorded",
    title: null,
    notes: null,
    trimStart: null,
    trimEnd: null,
    startedAt: meta.startedAt,
    stoppedAt: meta.stoppedAt ?? null,
    fixes: meta.fixes,
    bytes: text.length,
    recording: false,
    intervalMs: meta.intervalMs,
    barometer: meta.barometer ?? null,
    device: meta.device,
  };
  const impl = {
    status: async () => ({ recording: false, hikeId: null, startedAt: null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: null, batteryExempt: true, location: "precise", backgroundLocation: false }),
    listTracks: async () => ({ tracks: [summary], trash: [] }),
    listRoutes: async () => ({ routes: [] }),
    readSince: async ({ byteOffset = 0, hikeId }) => {
      if (hikeId && hikeId !== meta.hikeId) return { hikeId, text: "", lines: 0, fromOffset: byteOffset, nextOffset: byteOffset, size: 0, more: false };
      const chunk = text.slice(byteOffset);
      return { hikeId: meta.hikeId, text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    getUserData: async () => read(),
    setUserData: async ({ data, expectRevision }) => {
      const doc = read();
      if (expectRevision !== undefined && expectRevision !== doc.revision) throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
      const next = { data, revision: doc.revision + 1, savedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    },
    removeListener: async () => {},
  };
  const methods = [...Object.keys(impl), "start", "stop", "deleteTrack", "restoreTrack", "setTrackInfo", "importTrack", "readRoute", "deleteRoute"];
  window.__sbCalls = [];
  window.Capacitor = {
    PluginHeaders: [{ name: "Recorder", methods: [...methods.map((name) => ({ name, rtype: "promise" })), { name: "addListener", rtype: "callback" }] }],
    nativePromise: (plugin, method, options) => {
      window.__sbCalls.push(method);
      const fn = impl[method];
      return fn ? fn(options ?? {}) : Promise.reject(Object.assign(new Error(`${method} is not part of the rehearsal`), { code: "UNIMPLEMENTED" }));
    },
    nativeCallback: () => `cb-${Math.random().toString(36).slice(2)}`,
  };
};

rmSync(join(OUT, "profile"), { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(join(OUT, "profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  userAgent: "CalTrails",
  geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(bridge, track);
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
// First load copies the pack into OPFS; the gate's cold starts come after, as on the phone.
await page.goto("http://127.0.0.1:4641/");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });

const audits = [];
const driver = {
  async coldStart() {
    const t = Date.now();
    await page.goto("http://127.0.0.1:4641/");
    return { reloadMs: Date.now() - t };
  },
  eval: (expr) => page.evaluate(expr),
  async until(expr, ms) {
    await page.waitForFunction(expr, null, { timeout: ms, polling: 150 });
  },
  async drag(x0, y0, x1, y1) {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x1, y1, { steps: 12 });
    await page.mouse.up();
  },
  async shot(label) {
    // The flow's cold start reloads the page, which drops a look set without saving, so every
    // screen puts the look back before it is audited (job T, app/test/looks.mjs).
    await applyLook(page, look);
    await page.waitForTimeout(300);
    const a = await lookAudit(page, look);
    audits.push({ label, ...a });
    await page.screenshot({ path: join(SHOTS, `${label}.png`) });
    return `${label}.png`;
  },
};

const steps = [];
let look = LOOKS[0];
for (const scheme of LOOKS) {
  look = scheme;
  await applyLook(page, scheme);
  steps.push(...(await runPhase2(driver, scheme)));
}
const calls = await page.evaluate(() => [...new Set(window.__sbCalls)]);
await ctx.close();

const auditFails = audits.filter((a) => a.fails.length || a.wraps.length || a.clipped.length || a.overflowX);
const pass = steps.length === 8 * LOOKS.length && steps.every((s) => s.ok) && !auditFails.length && !errors.length;
const summary = {
  steps: steps.map((s) => ({ step: s.step, scheme: s.scheme, ms: s.ms, ok: s.ok, detail: s.detail })),
  pluginCalls: calls,
  screens: audits.length,
  lowestContrast: Object.fromEntries(LOOKS.map((s) => [s, Math.min(...audits.filter((a) => a.label.endsWith(s)).map((a) => a.min))])),
  failingScreens: auditFails.map((a) => ({ label: a.label, fails: a.fails, wraps: a.wraps, clipped: a.clipped, overflowX: a.overflowX })),
  pageErrors: errors.slice(0, 5),
  pass,
};
writeFileSync(join(OUT, "gate-phase-2.json"), JSON.stringify(summary, null, 2));
for (const s of steps) console.log(`${s.ok ? "pass" : "FAIL"} ${s.scheme} ${s.step} ${s.ms} ms ${JSON.stringify(s.detail)}`);
console.log(JSON.stringify({ screens: summary.screens, lowestContrast: summary.lowestContrast, failingScreens: summary.failingScreens.length, pageErrors: summary.pageErrors, pass }));
process.exit(pass ? 0 : 1);
