// Headless gate for V6, the non-Latin capture set.
//
//   node app/test/gate-v6.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Four hikes are renamed in the search file the page loads: a Vietnamese name with stacked marks,
// a Greek name, a Japanese name with no spaces, and a name with one emoji (written as an escape,
// so no file carries it). For each name the gate types it into Explore search and needs the hike
// back, captures the card, opens the trail page and needs the heading to read the name whole,
// then saves the hike, marks it done, and captures the list rows (Lists index, Saved, Completed).
// Every capture is at 360, 390 and 412 px, in each look, audited for contrast, wraps, clipping and
// overflow. A clipped mark or sideways overflow fails the gate.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const realPacks = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "marin"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));
const manifest = JSON.parse(readFileSync(join(realPacks, "manifest.json"), "utf8"));
const searchName = manifest.files.find((f) => f.kind === "search").name;
const search = JSON.parse(readFileSync(join(realPacks, searchName), "utf8"));
const NAMES = [
  "\u0110\u01b0\u1eddng m\u00f2n L\u1ea1ng Biang", // Vietnamese, stacked marks
  "\u039c\u03bf\u03bd\u03bf\u03c0\u03ac\u03c4\u03b9 \u039f\u03bb\u03cd\u03bc\u03c0\u03bf\u03c5", // Greek
  "\u9ad8\u5c3e\u5c71\u7a32\u8377\u5c71\u30b3\u30fc\u30b9", // Japanese, no spaces
  "Sunrise \u{1F304} Ridge", // one emoji
];
const hikes = search.hikes.filter((h) => h.kind === "hike").slice(0, NAMES.length);
const renamed = JSON.parse(JSON.stringify(search));
hikes.forEach((h, i) => (renamed.hikes.find((x) => x.id === h.id).name = NAMES[i]));

// The page checks each pack file's size and hash, so serve a copy of the pack whose search file
// carries the new names and whose manifest says so.
const packs = join(OUT, "pack");
rmSync(packs, { recursive: true, force: true });
mkdirSync(packs, { recursive: true });
for (const f of readdirSync(realPacks)) if (f !== searchName && f !== "manifest.json" && f !== "work") symlinkSync(join(realPacks, f), join(packs, f));
const body = Buffer.from(JSON.stringify(renamed));
writeFileSync(join(packs, searchName), body);
const entry = manifest.files.find((f) => f.kind === "search");
entry.bytes = body.length;
entry.sha256 = createHash("sha256").update(body).digest("hex");
writeFileSync(join(packs, "manifest.json"), JSON.stringify(manifest));

const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4641", packs], { stdio: "ignore" });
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
if (process.env.V6_DEBUG) {
  page.on("console", (m) => console.log("C", m.text().slice(0, 160)));
  page.on("close", () => console.log("PAGE CLOSE"));
  page.on("crash", () => console.log("CRASH"));
}
page.on("console", (m) => /ERROR/.test(m.text()) && logs.push(m.text().slice(0, 200)));
const results = [];
const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
async function capture(state) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.waitForTimeout(700);
      const a = await lookAudit(page, scheme);
      await page.screenshot({ path: join(SHOTS, `${state}-${scheme}-${w}.png`) });
      results.push({ state, scheme, width: w, ...a });
    }
  }
}
const checks = {};
const start = async () => {
  await page.goto("http://127.0.0.1:4641/");
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
  await page.waitForSelector(".list-results .card", { timeout: 60_000 });
};
await start();
await page.evaluate(() => localStorage.removeItem("sb.test.userdata"));
await start();

const cardFor = (name) => page.locator(".list-results .card", { has: page.locator(".card-name", { hasText: name }) }).first();
for (const [i, name] of NAMES.entries()) {
  const tag = `n${i + 1}`;
  // Findable through search, whole and by its first word.
  for (const q of [name, name.split(/\s+/)[0]]) {
    await page.fill(".search-input", "");
    await page.fill(".search-input", q);
    await page.waitForTimeout(500);
    const n = await page.locator(".list-results .card .card-name", { hasText: name }).count();
    checks[`${tag}Finds:${q}`] = n > 0;
  }
  await page.fill(".search-input", name);
  await page.waitForTimeout(500);
  await cardFor(name).waitFor({ timeout: 10_000 });
  await capture(`${tag}-card`);
  await cardFor(name).locator(".card-open").click();
  await page.waitForSelector(".trail-layer .trail-name");
  checks[`${tag}HeadingWhole`] = (await page.locator(".trail-name").first().innerText()).replace(/\s+/g, " ").trim() === name;
  await capture(`${tag}-trail`);
  // Save it, and mark it done, for the list rows.
  await page.click('[data-trail="save"]');
  await page.waitForSelector(".sheet .save-row");
  await page.locator(".sheet .save-row", { hasText: "Saved" }).first().click();
  await page.waitForTimeout(250);
  await page.click('.sheet [data-act="done"]');
  await page.waitForSelector(".sheet", { state: "detached" });
  await page.click('[data-trail="done"]');
  await page.click('.sheet [data-act="mark"]');
  await page.waitForSelector('[data-trail="done"][aria-pressed="true"]');
  await page.click('[data-trail="back"]');
  await page.waitForSelector(".trail-layer", { state: "detached" });
}

await page.fill(".search-input", "");
await page.click('[data-act="lists"]');
await page.waitForSelector(".lists-layer .list-row");
await capture("lists-index");
await page.click('[data-open="saved"]');
await page.waitForSelector(".lists-layer .list-cards .card");
checks.savedRowsWhole = await page.evaluate((names) => names.every((n) => [...document.querySelectorAll(".lists-layer .card-name")].some((e) => e.textContent.trim() === n)), NAMES);
await capture("list-saved");
await page.click('[data-l="back"]');
await page.click('[data-open="completed"]');
await page.waitForSelector(".lists-layer .done-entry");
checks.completedRowsWhole = await page.evaluate((names) => names.every((n) => [...document.querySelectorAll(".lists-layer .done-entry")].some((e) => e.textContent.includes(n))), NAMES);
await capture("list-completed");
await ctx.close();
server.kill();

const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const pass = Object.values(checks).every(Boolean) && !bad.length;
const summary = { checks, captures: results.length, failingCaptures: bad.length, logs: logs.slice(0, 10), pass };
writeFileSync(join(OUT, "gate-v6.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of bad) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }));
process.exit(pass ? 0 : 1);
