// Headless gate for D.6 job 2, labels on the elevation profile.
//
//   node app/test/gate-profile.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// For a hike with named places (Cataract Trail) and one with none (Gerbode Valley Loop Trail), the
// trail page's profile must carry a "High" and a "Low" label with the heights the caption below
// gives, labels that sit inside the chart and never touch one another, and, for Cataract, at
// least one named place. Captured at 360, 390 and 412 px, light and dark, and audited.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4681", packs], { stdio: "ignore" });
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


rmSync(join(OUT, "profile-dir"), { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(join(OUT, "profile-dir"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 390, height: 844 },
  geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.route("https://api.weather.gov/**", (r) => r.abort("failed"));
const results = [];
const checks = {};
const WIDTHS = [[360, 780], [390, 844], [412, 915]];
async function capture(state) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.waitForTimeout(500);
      await page.locator(".profile").scrollIntoViewIfNeeded();
      const a = await lookAudit(page, scheme);
      a.overflowX = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth); // the photo strip scrolls sideways by design
      await page.screenshot({ path: join(SHOTS, `${state}-${scheme}-${w}.png`) });
      if (a.overflowX)
        a.wide = await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll("body *")) {
            const st = getComputedStyle(el);
            if (st.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.matches("input, .maplibregl-canvas-container, .maplibregl-map, canvas")) out.push(`box ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${el.scrollWidth}>${el.clientWidth}`);
            const r = el.getBoundingClientRect();
            if (r.width && r.right > innerWidth + 1 && !el.closest(".maplibregl-map, canvas")) out.push(`${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).slice(0, 40)} right=${Math.round(r.right)}`);
          }
          return out.slice(0, 8);
        });
      results.push({ state, scheme, width: w, ...a });
      const marks = await page.evaluate(() => {
        const svg = document.querySelector(".profile-svg");
        const box = svg.getBoundingClientRect();
        return [...svg.querySelectorAll(".profile-mark-label")].map((t) => {
          const r = t.getBoundingClientRect();
          return { text: t.textContent, left: r.left - box.left, right: r.right - box.left, top: r.top - box.top, w: box.width };
        });
      });
      const inside = marks.every((m) => m.left >= -0.5 && m.right <= m.w + 0.5);
      const apart = marks.every((a1, i) => marks.every((b1, j) => i >= j || a1.right <= b1.left || b1.right <= a1.left || Math.abs(a1.top - b1.top) >= 12));
      checks[`${state} ${scheme} ${w}: labels inside and apart`] = inside && apart;
    }
  }
}
const open = async (name) => {
  await page.fill(".search-input", name);
  await page.waitForTimeout(600);
  await page.locator(".list-results .card", { has: page.locator(".card-name", { hasText: new RegExp(`^${name}$`) }) }).first().locator(".card-open").click();
  await page.waitForSelector(".trail-layer .profile-svg path", { timeout: 20_000 });
  await page.waitForTimeout(500);
};
await page.goto("http://127.0.0.1:4681/");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.waitForSelector(".list-results .card", { timeout: 60_000 });
for (const [name, wantPlaces] of [["Cataract Trail", true], ["Gerbode Valley Loop Trail", false]]) {
  await open(name);
  const labels = (await page.locator(".profile-mark-label").evaluateAll((els) => els.map((e) => e.textContent))).map((t) => t.replace(/\u00a0/g, " "));
  const caption = (await page.locator(".profile-range").innerText()).replace(/\u00a0/g, " ");
  checks[`${name}: High label`] = labels.some((t) => /^High [\d,]+ ft$/.test(t));
  checks[`${name}: Low label`] = labels.some((t) => /^Low [\d,]+/.test(t));
  const hi = /highest ([\d,]+)/.exec(caption)?.[1];
  const lo = /Lowest ([\d,]+)/.exec(caption)?.[1];
  checks[`${name}: High matches caption`] = labels.some((t) => t.startsWith(`High ${hi}`));
  checks[`${name}: Low matches caption`] = labels.some((t) => t.startsWith(`Low ${lo}`));
  const places = labels.filter((t) => !/^(High|Low) /.test(t));
  checks[`${name}: named places ${wantPlaces ? "shown" : "none"}`] = wantPlaces ? places.length >= 1 : places.length === 0;
  checks[`${name}: labels`] = labels.join(" | ");
  await capture(name.split(" ")[0].toLowerCase());
  await page.click('[data-trail="back"]');
  await page.waitForSelector(".trail-layer", { state: "detached" });
}
await ctx.close();
server.kill();
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const pass = Object.entries(checks).every(([k, v]) => k.endsWith(": labels") || v) && !bad.length;
const summary = { checks, captures: results.length, failingCaptures: bad.length, pass };
writeFileSync(join(OUT, "gate-profile.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of bad.slice(0, 12)) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails.slice(0, 2), wraps: f.wraps.slice(0, 2), clipped: f.clipped.slice(0, 2), overflowX: f.overflowX, wide: f.wide }).slice(0, 700));
process.exit(pass ? 0 : 1);
