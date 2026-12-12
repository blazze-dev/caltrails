// Headless gate for job 2.11 Lists.
//
//   node app/test/gate-2.11.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// With a stand-in for the plugin's user-data document (kept in localStorage, revisions checked
// like the plugin's), it saves and unsaves from a card and from the trail page, makes, renames
// and deletes a list, adds a hike to it from both places, marks a hike done, survives a reload,
// and loses nothing when another writer (settings, job 2.14) changes the document first: the
// write is refused once, read again, and retried, keeping the other key. Every state (no lists,
// empty Saved, empty Completed, a long list name, a list of 60 hikes, Completed with dates, the
// save, rename and delete sheets) is captured at 360, 390 and 412 px, light and dark, and audited.
// The phone half (reinstall with -r and a force stop) is app/test/phone-gate-2.11.mjs.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "norcal"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));
const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const search = JSON.parse(readFileSync(join(packs, manifest.files.find((f) => f.kind === "search").name), "utf8"));
const hikes = search.hikes.filter((h) => h.kind === "hike");
const LONG_NAME = "Weekend hikes on the coast with the kids"; // 40 characters, the longest name a list takes

const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4631", packs], { stdio: "ignore" });
process.on("exit", () => server.kill()); // never leave a server holding a port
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
      await page.waitForTimeout(700); // long names are refitted after a width change
      const a = await lookAudit(page, scheme);
      const file = `${state}-${scheme}-${w}.png`;
      await page.screenshot({ path: join(SHOTS, file) });
      results.push({ state, scheme, width: w, ...a, file });
    }
  }
}
const doc = () => page.evaluate(() => JSON.parse(localStorage.getItem("sb.test.userdata") ?? "null"));
const start = async () => {
  await page.goto("http://127.0.0.1:4631/");
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
  await page.waitForSelector(".list-results .card", { timeout: 60_000 });
};
const toggleRow = async (name) => {
  await page.locator(".sheet .save-row", { hasText: name }).first().click();
  await page.waitForTimeout(250);
};
const closeSheet = async () => {
  await page.click('.sheet [data-act="done"]');
  await page.waitForSelector(".sheet", { state: "detached" });
};
const checks = {};

await start();
await page.evaluate(() => localStorage.removeItem("sb.test.userdata"));
await start();

// 1. No lists yet.
await page.click('[data-act="lists"]');
await page.waitForSelector(".lists-layer .list-row");
checks.emptyIndexRows = await page.evaluate(() => [...document.querySelectorAll(".list-row")].map((e) => e.textContent.trim()));
await capture("lists-empty");
await page.click('[data-open="saved"]');
await page.waitForSelector(".lists-layer .empty");
await capture("list-saved-empty");
await page.click('[data-l="back"]');
await page.click('[data-open="completed"]');
await page.waitForSelector(".lists-layer .empty");
await capture("list-completed-empty");
await page.click('[data-l="back"]');
await page.click('[data-l="back"]');
await page.waitForSelector(".lists-layer", { state: "detached" });

// 2. Save and unsave from a card.
const firstCard = page.locator(".list-results .card").first();
const firstName = await firstCard.locator(".card-name").textContent();
await firstCard.locator(".card-save").click();
await page.waitForSelector(".sheet .save-row");
await capture("save-sheet-card");
await toggleRow("Saved");
await closeSheet();
checks.cardSaved = (await firstCard.locator(".card-save").getAttribute("aria-pressed")) === "true";
checks.savedInDoc = (await doc()).data.lists.find((l) => l.id === "saved").hikes.some((h) => h.name === firstName);
await firstCard.locator(".card-save").click();
await toggleRow("Saved");
await closeSheet();
checks.cardUnsaved = (await firstCard.locator(".card-save").getAttribute("aria-pressed")) === "false";

// 3. A new list with a long name, made from the save sheet, with the hike in it.
await firstCard.locator(".card-save").click();
await page.fill(".sheet .new-list .field-input", LONG_NAME);
await page.click('.sheet .new-list button[type="submit"]');
await page.waitForFunction(() => document.querySelectorAll(".sheet .save-row").length === 4);
await capture("save-sheet-long-name");
await closeSheet();
const d1 = await doc();
const custom = d1.data.lists.find((l) => !["saved", "favorites", "planned"].includes(l.id));
checks.longNameKept = custom?.name === LONG_NAME.slice(0, 40);
checks.cardInCustomList = custom?.hikes.some((h) => h.name === firstName);

// 4. Save and unsave from the trail page.
await firstCard.locator(".card-open").click();
await page.waitForSelector(".trail-layer .trail-actions");
await page.click('[data-trail="save"]');
await page.waitForSelector(".sheet .save-row");
await toggleRow("Saved");
await closeSheet();
checks.trailSaved = (await page.getAttribute('[data-trail="save"]', "aria-pressed")) === "true";
await capture("trail-saved");
await page.click('[data-trail="save"]');
await toggleRow("Saved");
await toggleRow(LONG_NAME.slice(0, 40));
await closeSheet();
checks.trailUnsaved = (await page.getAttribute('[data-trail="save"]', "aria-pressed")) === "false";
await page.click('[data-trail="save"]');
await toggleRow(LONG_NAME.slice(0, 40));
await closeSheet();
// Mark it done, for Completed.
await page.click('[data-trail="done"]');
await page.click('.sheet [data-act="mark"]');
await page.waitForSelector('[data-trail="done"][aria-pressed="true"]');
await page.click('[data-trail="back"]');
await page.waitForSelector(".trail-layer", { state: "detached" });

// 5. The save sheet reads the document when it opens; another writer (settings, job 2.14) moves it
// on while the sheet is open: the next write is refused, read again and retried, and the other
// key survives.
const conflictsBefore = await page.evaluate(() => window.__sbWrites.conflicts);
await firstCard.locator(".card-save").click();
await page.waitForSelector(".sheet .save-row");
await page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem("sb.test.userdata"));
  d.data.settings = { units: "imperial", theme: "system" };
  d.revision += 1;
  localStorage.setItem("sb.test.userdata", JSON.stringify(d));
});
await toggleRow("Saved");
await closeSheet();
const d2 = await doc();
checks.conflictRetried = (await page.evaluate(() => window.__sbWrites.conflicts)) === conflictsBefore + 1;
checks.otherKeyKept = d2.data.settings?.theme === "system";
checks.savedAfterConflict = d2.data.lists.find((l) => l.id === "saved").hikes.some((h) => h.name === firstName);

// 5b. Another tab (the You tab's "You did") writes `completed` behind this module's back: Lists
// reads the document when it opens, and again when the app returns to the foreground.
const outside = async (entry) =>
  page.evaluate((e) => {
    const d = JSON.parse(localStorage.getItem("sb.test.userdata"));
    d.data.completed = [e, ...(d.data.completed ?? [])];
    d.revision += 1;
    localStorage.setItem("sb.test.userdata", JSON.stringify(d));
  }, entry);
const completedRow = () => page.evaluate(() => [...document.querySelectorAll(".list-row")].find((r) => r.textContent.startsWith("Completed"))?.textContent);
const before = (await doc()).data.completed.length;
await outside({ hikeId: hikes[5].id, name: hikes[5].name, date: "2026-11-27", trackId: "20261127-090000", addedAt: 2 });
await page.click('[data-act="lists"]');
await page.waitForSelector(".lists-layer .list-row");
checks.listsSeeOutsideWriteOnOpen = (await completedRow()) === `Completed${before + 1} hikes`;
await outside({ hikeId: hikes[6].id, name: hikes[6].name, date: "2026-11-26", trackId: "20261126-090000", addedAt: 3 });
await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
await page.waitForTimeout(500);
checks.listsSeeOutsideWriteOnForeground = (await completedRow()) === `Completed${before + 2} hikes`;
await page.click('[data-l="back"]');
await page.waitForSelector(".lists-layer", { state: "detached" });
await page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem("sb.test.userdata"));
  d.data.completed = d.data.completed.filter((c) => c.trackId === null);
  d.revision += 1;
  localStorage.setItem("sb.test.userdata", JSON.stringify(d));
});

// 6. A list of 60 hikes, and Completed with dates; then rename and delete.
await page.evaluate((ids) => {
  const d = JSON.parse(localStorage.getItem("sb.test.userdata"));
  const list = d.data.lists.find((l) => !["saved", "favorites", "planned"].includes(l.id));
  list.hikes = ids.map(([id, name], k) => ({ id, name, addedAt: 1_795_000_000_000 - k }));
  d.data.completed.push({ hikeId: ids[3][0], name: ids[3][1], date: "2026-10-04", trackId: null, addedAt: 1 });
  d.revision += 1;
  localStorage.setItem("sb.test.userdata", JSON.stringify(d));
}, hikes.slice(0, 60).map((h) => [h.id, h.name]));
await start();
checks.survivesReload = await page.evaluate(() => JSON.parse(localStorage.getItem("sb.test.userdata")).data.lists.length === 4);
await page.click('[data-act="lists"]');
await page.waitForSelector(".lists-layer .list-row");
checks.indexRows = await page.evaluate(() => [...document.querySelectorAll(".list-row")].map((e) => e.textContent.trim()));
await capture("lists-index");
await page.click(".list-row:nth-child(4)");
await page.waitForSelector(".lists-layer .list-cards .card");
checks.manyCardsFirstPage = await page.evaluate(() => document.querySelectorAll(".lists-layer .list-cards .card").length);
await page.evaluate(() => {
  const s = document.querySelector(".lists-scroll");
  s.scrollTop = s.scrollHeight;
  s.dispatchEvent(new Event("scroll"));
});
await page.waitForTimeout(300);
checks.manyCardsAfterScroll = await page.evaluate(() => document.querySelectorAll(".lists-layer .list-cards .card").length);
await page.evaluate(() => document.querySelector(".lists-scroll").scrollTo(0, 0));
await capture("list-many-hikes");
await page.click('[data-l="rename"]');
await page.waitForSelector(".sheet input");
await capture("list-rename-sheet");
await page.fill(".sheet input", "Coast");
await page.click('.sheet [data-act="save"]');
await page.waitForFunction(() => document.querySelector(".lists-title")?.textContent === "Coast");
checks.renamed = (await doc()).data.lists.some((l) => l.name === "Coast");
await page.click('[data-l="delete"]');
await page.waitForSelector('.sheet [data-act="delete"]');
await capture("list-delete-sheet");
await page.click('.sheet [data-act="delete"]');
await page.waitForFunction(() => !document.querySelector(".lists-title") || document.querySelector(".lists-title").textContent === "Lists");
checks.deleted = (await doc()).data.lists.length === 3;
await page.click('[data-open="completed"]');
await page.waitForSelector(".lists-layer .done-entry");
checks.completedEntries = await page.evaluate(() => [...document.querySelectorAll(".done-entry .card-meta")].map((e) => e.textContent));
await capture("list-completed");
await ctx.close();
server.kill();

const auditFails = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const pass =
  checks.cardSaved &&
  checks.savedInDoc &&
  checks.cardUnsaved &&
  checks.longNameKept &&
  checks.cardInCustomList &&
  checks.trailSaved &&
  checks.trailUnsaved &&
  checks.conflictRetried &&
  checks.otherKeyKept &&
  checks.savedAfterConflict &&
  checks.listsSeeOutsideWriteOnOpen &&
  checks.listsSeeOutsideWriteOnForeground &&
  checks.survivesReload &&
  checks.manyCardsFirstPage === 40 &&
  checks.manyCardsAfterScroll === 60 &&
  checks.renamed &&
  checks.deleted &&
  checks.completedEntries.length === 2 &&
  !auditFails.length;
const summary = {
  checks,
  captures: results.length,
  lowestContrast: Object.fromEntries(LOOKS.map((s) => [s, Math.min(...results.filter((r) => r.scheme === s).map((r) => r.min))])),
  failingCaptures: auditFails.length,
  logs: logs.slice(0, 10),
  pass,
};
writeFileSync(join(OUT, "gate-2.11.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of auditFails) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }));
process.exit(pass ? 0 : 1);
