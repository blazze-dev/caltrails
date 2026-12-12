// Headless gate for the distance lists: every list of distances uses one decimal count, and the
// distance column has one width.
//
//   node app/test/gate-decimals.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Checked on Explore (all cards, scrolled to the end), the Nearby hikes cards on a trail page, and
// a saved list holding a short hike and a long one. Each list is read from the page: the first
// figure of every card is split into number and unit, the decimals counted, and every card in the
// list must give the same count; the figures' boxes must share a left edge and a width.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "marin"));
const OUT = resolve(outDir);
mkdirSync(OUT, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4661", packs], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));
const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const search = JSON.parse(readFileSync(join(packs, manifest.files.find((f) => f.kind === "search").name), "utf8"));
const hikes = search.hikes.filter((h) => h.kind === "hike" && !h.longTrail);
const shortest = [...hikes].sort((a, b) => a.km - b.km)[0];
const longest = [...hikes].sort((a, b) => b.km - a.km)[0];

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
  geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(standIn);
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
const checks = {};
const readList = (scope) =>
  page.evaluate((sel) => {
    const out = [];
    for (const el of document.querySelectorAll(`${sel} .card-stats > span:first-child`)) {
      const m = /^([\d,]+)(?:\.(\d+))?\u00a0(mi|km|ft|m)$/.exec(el.textContent.trim());
      const r = el.getBoundingClientRect();
      if (m) out.push({ text: el.textContent, decimals: m[2]?.length ?? 0, unit: m[3], left: Math.round(r.left), width: Math.round(r.width) });
    }
    return out;
  }, scope);
const judge = (name, rows) => {
  const long = rows.filter((r) => r.unit === "mi" || r.unit === "km");
  checks[`${name}: has rows`] = rows.length >= 2;
  checks[`${name}: one decimal count`] = new Set(long.map((r) => r.decimals)).size === 1;
  checks[`${name}: one column width`] = new Set(rows.map((r) => r.width)).size === 1 && new Set(rows.map((r) => r.left)).size === 1;
  checks[`${name}: sample`] = rows.slice(0, 4).map((r) => r.text).join(" | ");
};
await page.goto("http://127.0.0.1:4661/");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.waitForSelector(".list-results .card", { timeout: 60_000 });
// Explore: scroll until every page is drawn.
for (let n = 0; n < 30; n++) {
  await page.evaluate(() => document.querySelector(".explore-list")?.scrollBy(0, 100000));
  await page.waitForTimeout(120);
}
judge("Explore", await readList(".list-results"));
// Trail page, Nearby hikes.
await page.locator(".list-results .card .card-open").first().click();
await page.waitForSelector(".trail-layer .trail-name");
await page.waitForTimeout(800);
judge("Nearby hikes", await readList(".trail-layer .trail-section"));
await page.click('[data-trail="back"]');
// A saved list with the shortest and the longest hike in the pack.
await page.evaluate(([a, b]) => {
  const d = { data: { lists: [{ id: "saved", name: "Saved", hikes: [a, b].map((h, k) => ({ id: h.id, name: h.name, addedAt: 1_795_000_000_000 - k })) }], completed: [] }, revision: 1, savedAt: 1 };
  localStorage.setItem("sb.test.userdata", JSON.stringify(d));
}, [shortest, longest]);
await page.reload();
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.click('[data-act="lists"]');
await page.click('[data-open="saved"]');
await page.waitForSelector(".lists-layer .list-cards .card");
judge("Saved list", await readList(".lists-layer .list-cards"));
await ctx.close();
server.kill();
const pass = Object.entries(checks).every(([k, v]) => k.endsWith("sample") || v);
writeFileSync(join(OUT, "gate-decimals.json"), JSON.stringify({ checks, pass }, null, 2));
console.log(JSON.stringify({ checks, pass }, null, 2));
process.exit(pass ? 0 : 1);
