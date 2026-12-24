#!/usr/bin/env node
// Headless gate for job 2.13, the You tab: every state at 360, 390 and 412 px, light and dark,
// with contrast, line wraps and clipping audited by app/test/audit.mjs (the frame's own audit),
// plus the numbers the job asks for on the owner's track 20261128-120158 against
// native/track-report.mjs, trim and delete with undo on test tracks, "You did", import, and the
// route colour against the trail map's land, forest and hillshade.
//
//   node apps/caltrails/app/src/you/test/gate-2.13.mjs --out <dir> [--playwright <dir>] [--port 4602]
//
// The phone half is native/phone-gate-2.13.mjs.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OWNER_TRACK, makeFixtures } from "./fixtures.mjs";
import { LOOKS, applyLook, lookAudit } from "../../../test/looks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const OUT = opt("--out", "/tmp/switchback-gate-2.13");
const PLAYWRIGHT = opt("--playwright", process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
const PORT = Number(opt("--port", "4602"));
const SITE = join(OUT, "site");
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};

// ---- 1. route colour against the map ----------------------------------------------------------
{
  const { PALETTE, protomapsFlavor } = await import(join(APP, "app/style/style.ts"));
  // Your own lines are the shared track colour, --map-track in style.css (Phase 3).
  const css = readFileSync(join(HERE, "../../style.css"), "utf8");
  const light = /--map-track:\s*(#[0-9a-f]{6})/i.exec(css)[1];
  const dark = /prefers-color-scheme: dark[\s\S]*?--map-track:\s*(#[0-9a-f]{6})/i.exec(css)[1];
  const parse = (s) => {
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 };
    m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?/i.exec(s);
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
  };
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
  const ch = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = (c) => 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  for (const [name, route] of [["light", light], ["dark", dark]]) {
    const f = protomapsFlavor(name);
    const p = PALETTE[name];
    const fills = { land: f.earth, wood_a: f.wood_a, wood_b: f.wood_b, park_a: f.park_a, park_b: f.park_b, scrub_a: f.scrub_a, scrub_b: f.scrub_b, "landcover forest": f.landcover?.forest, "landcover grassland": f.landcover?.grassland, "landcover barren": f.landcover?.barren, "landcover urban": f.landcover?.urban_area };
    let worst = Infinity;
    let worstAt = "";
    for (const [k, v] of Object.entries(fills)) {
      const c = parse(v ?? "");
      if (!c) continue;
      for (const [hk, hv] of [["", null], [" + shadow", p.hillshade.shadow], [" + highlight", p.hillshade.highlight]]) {
        const bg = hv ? over(parse(hv), c) : c;
        const r = ratio(parse(route), bg);
        if (r < worst) [worst, worstAt] = [r, k + hk];
      }
    }
    check(worst >= 7, `route colour ${route} on the ${name} trail map`, `lowest ${worst.toFixed(2)}:1 on ${worstAt}`);
  }
}

// ---- 2. build the harness, make fixtures, serve -----------------------------------------------
execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "--config", join(HERE, "harness/vite.config.mjs")], {
  env: { ...process.env, OUT: SITE },
  stdio: ["ignore", "ignore", "inherit"],
});
const { Terrain } = await import(join(APP, "pipeline/lib/terrain.mjs"));
const terrain = new Terrain(join(APP, "pipeline/out/marin/marin-terrain.pmtiles"), 12);
const { tracks } = await makeFixtures(join(SITE, "fixture"), terrain);
await terrain.close();
console.log(`note  ${tracks.length} fixture tracks: ${tracks.map((t) => `${t.summary.hikeId} (${t.summary.fixes} fixes)`).join(", ")}`);
const server = spawn(process.execPath, [join(APP, "app/test/serve.mjs"), SITE, String(PORT), join(APP, "pipeline/out/marin")], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));

const { audit } = await import(join(APP, "app/test/audit.mjs"));
const { chromium } = await import(join(PLAYWRIGHT, "index.mjs"));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, timezoneId: "America/Los_Angeles" });
// The Commons thumbnails need a connection; the gate answers them with a flat picture so the rows stay.
await ctx.route("https://thumb.wikimedia.org/**", (route) =>
  route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#7a8f86"/></svg>' }));
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => m.text().startsWith("SB_") && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));

const WIDTHS = [[360, 780], [390, 844], [412, 915]];
const results = [];
const settle = async () => {
  await page.waitForFunction(() => document.querySelector(".panel-you")?.dataset.ready === "true", null, { timeout: 60_000 });
  await page.evaluate(() => window.__sbYou?.idle());
  await page.waitForTimeout(350);
  await page.evaluate(() => window.__sbYouMapsIdle?.());
  await page.waitForTimeout(150);
};
async function capture(state, prepare) {
  for (const [w, h] of WIDTHS)
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.waitForTimeout(250);
      if (prepare) await prepare();
      await settle();
      const a = await lookAudit(page, scheme);
      const file = `${state}-${scheme}-${w}.png`;
      await page.screenshot({ path: join(SHOTS, file) });
      results.push({ state, scheme, width: w, ...a, file });
    }
}
const go = async (query = "") => {
  await page.goto(`http://127.0.0.1:${PORT}/${query}`);
  await settle();
};
const openHike = async (id) => {
  await page.click(`.you-row[data-hike="${id}"]`);
  await page.waitForSelector(".you-stats[data-hike]");
  await settle();
};
const back = async () => {
  await page.click(".you-back");
  await settle();
};
const stat = () => page.evaluate(() => ({ ...document.querySelector(".you-stats")?.dataset }));
const numbers = {};

// ---- 3. states -------------------------------------------------------------------------------
for (const s of ["unavailable", "error", "empty"]) {
  await go(`?state=${s}`);
  await capture(`you-${s}`);
}
// The loading state never becomes ready, so it is captured without waiting for it.
await page.goto(`http://127.0.0.1:${PORT}/?state=loading`);
await page.waitForSelector(".skeleton");
for (const [w, h] of WIDTHS)
  for (const scheme of LOOKS) {
    await page.setViewportSize({ width: w, height: h });
    await applyLook(page, scheme);
    await page.waitForTimeout(200);
    const a = await lookAudit(page, scheme);
    const file = `you-loading-${scheme}-${w}.png`;
    await page.screenshot({ path: join(SHOTS, file) });
    results.push({ state: "you-loading", scheme, width: w, ...a, file });
  }

await go();
numbers.list = await page.evaluate(() => window.__sbYou.state());
await capture("you-list");
// Totals: the screen against the sum of the hikes' own numbers, per period.
for (const p of ["week", "all"]) {
  await page.click(`.you-periods button[data-period="${p}"]`);
  const shown = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".you-totals dd")].map((d) => [d.dataset.v, d.textContent.replace(/\s+/g, "").trim()])));
  numbers[`totals-${p}`] = shown;
}
const nowWeek = await page.evaluate(() => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
});
const sums = (from) => numbers.list.hikes.filter((h) => (h.facts?.startedAt ?? 0) >= from).reduce((a, h) => ({ n: a.n + 1, m: a.m + h.facts.distanceM }), { n: 0, m: 0 });
const allSum = sums(-Infinity);
const weekSum = sums(nowWeek);
check(Number(numbers["totals-all"].hikes) === allSum.n && numbers["totals-all"].distance === `${(allSum.m / 1609.344).toFixed(allSum.m / 1609.344 < 100 ? 1 : 0)}mi`, "all-time totals equal the sum of every hike", `${numbers["totals-all"].hikes} hikes, ${numbers["totals-all"].distance}`);
check(Number(numbers["totals-week"].hikes) === weekSum.n, "this week's totals count only this week's hikes", `${numbers["totals-week"].hikes} of ${allSum.n} (week from ${new Date(nowWeek).toDateString()})`);
await capture("you-list-week");
await page.click('.you-periods button[data-period="all"]');

await page.evaluate(() => document.querySelector(".panel-you").scrollTo(0, 99999));
await capture("you-list-rows", async () => page.evaluate(() => document.querySelector(".panel-you").scrollTo(0, 99999)));
await page.evaluate(() => document.querySelector(".panel-you").scrollTo(0, 0));

await page.click(".you-open-map");
await page.waitForSelector(".you-full:not([hidden]) canvas");
await capture("you-every-hike");
await page.click(".you-full-back");

// The owner's track against track-report.mjs.
if (tracks.some((t) => t.summary.hikeId === "20261128-120158")) {
  const report = execFileSync(process.execPath, [join(APP, "native/track-report.mjs"), "--file", OWNER_TRACK], { encoding: "utf8" });
  const fixes = Number(/Fixes\s+([\d,]+) written/.exec(report)[1].replace(/,/g, ""));
  const [allKm, steadyKm] = [...report.matchAll(/([\d.]+) km (?:joining|also skipping)/g)].map((m) => Number(m[1]));
  await openHike("20261128-120158");
  const s = await stat();
  numbers.owner = { page: s, report: { fixes, allKm, steadyKm } };
  const d = Number(s.distanceM) / 1000;
  check(Math.abs(d / steadyKm - 1) <= 0.01, "owner track 20261128-120158: hike page distance within 1% of track-report.mjs", `${d.toFixed(3)} km against ${steadyKm} km (${(((d / steadyKm) - 1) * 100).toFixed(3)}%)`);
  check(Math.abs(Number(s.fixes) / fixes - 1) <= 0.01, "owner track: fix count within 1% of track-report.mjs", `${s.fixes} against ${fixes}`);
  await capture("you-hike");
  const scrollTo = (sel) => page.evaluate((q) => document.querySelector(q)?.scrollIntoView({ block: "start" }), sel);
  await capture("you-hike-profile", async () => scrollTo(".you-profile-section"));
  // Drag along the profile.
  await scrollTo(".you-profile-section");
  const box = await page.locator(".you-chart").boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  numbers.scrub = await page.evaluate(() => document.querySelector(".you-readout")?.textContent);
  check(/^At .+, .+$/.test(numbers.scrub ?? ""), "dragging the profile reads out distance and height", numbers.scrub);
  await capture("you-hike-splits", async () => scrollTo(".you-splits"));
  await back();
} else console.log("note  owner track not pulled into native/tracks/; its numbers are checked on the phone only");

// "You did" on the Tennessee Valley walk.
await openHike("20261126-091012");
await page.waitForSelector(".you-did-name", { timeout: 20_000 }).catch(() => {});
numbers.match = await page.evaluate(() => document.querySelector(".you-did-name")?.textContent ?? null);
numbers.matchId = await page.evaluate(() => document.querySelector(".you-did")?.dataset.match ?? null);
check(numbers.match === "You did: Tennessee Valley Trail", "against lane D's 2.7 files, a walk out and back on Tennessee Valley Trail reads You did", `${numbers.match ?? "nothing shown"} (${numbers.matchId})`);
// D.6.6: the Commons photos for the matched hike sit under the profile, each with author and licence.
{
  const packed = JSON.parse(readFileSync(join(APP, "pipeline/out/marin/marin-photos.json"), "utf8")).hikes[numbers.matchId] ?? [];
  await page.waitForSelector(".you-recap-photos[data-count]", { timeout: 10_000 }).catch(() => {});
  numbers.recap = await page.evaluate(() => {
    const slot = document.querySelector(".you-recap-photos");
    return {
      count: Number(slot?.dataset.count ?? 0),
      tiles: slot?.querySelectorAll(".you-photo-row img").length ?? 0,
      credits: [...(slot?.querySelectorAll(".you-credit") ?? [])].map((a) => a.dataset.fitText),
      links: [...(slot?.querySelectorAll(".you-photo-row") ?? [])].every((a) => a.href.startsWith("https://commons.wikimedia.org/") && a.rel.includes("noopener")),
      tall: [...(slot?.querySelectorAll(".you-photo-row") ?? [])].every((a) => a.getBoundingClientRect().height >= 48),
      belowProfile: Boolean(document.querySelector(".you-profile")?.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  const r = numbers.recap;
  check(packed.length > 0 && r.count === packed.length && r.tiles === packed.length && r.credits.length === packed.length && r.credits.every((c) => /, /.test(c)) && r.links && r.tall && r.belowProfile,
    "the matched hike's Commons photos show under the profile, each with author, licence and a Commons link", JSON.stringify({ packed: packed.length, ...r }));
}
await page.waitForFunction(() => (window.__harness.userData().data.completed ?? []).length > 0, null, { timeout: 10_000 }).catch(() => {});
await back();
await openHike("20261126-091012");
numbers.userData = await page.evaluate(() => window.__harness.userData());
const done = numbers.userData.data.completed ?? [];
check(done.length === 1 && done[0].name === "Tennessee Valley Trail" && done[0].trackId === "20261126-091012" && done[0].date === "2026-11-26" && numbers.userData.data.settings?.units === "imperial" && numbers.userData.data.lists?.[0]?.id === "saved",
  "You did fills Completed once per track and keeps every other key", JSON.stringify(done.map(({ hikeId, trackId, date }) => ({ hikeId, trackId, date }))));
await capture("you-hike-match");
await capture("you-hike-photos", () => page.evaluate(() => document.querySelector(".you-recap-photos")?.scrollIntoView({ block: "center" })));
await page.click(".you-edit");
await capture("you-edit");
await page.click(".you-cancel");
await back();

// Trim on a test track (the imported Matt Davis walk): the numbers change, then reset.
await openHike("i20261012-083012");
const before = await stat();
await page.click(".you-trim");
await page.evaluate(() => {
  const s = document.querySelector(".you-r-start");
  const e = document.querySelector(".you-r-end");
  s.value = String(Math.round(Number(s.max) * 0.25));
  s.dispatchEvent(new Event("input"));
  e.value = String(Math.round(Number(e.max) * 0.75));
  e.dispatchEvent(new Event("input"));
});
await page.waitForTimeout(100);
const sheetDistance = await page.evaluate(() => document.querySelector(".you-scrim")?.dataset.distanceM);
await capture("you-trim");
await page.click(".you-scrim .you-save");
await page.waitForFunction((d) => document.querySelector(".you-stats")?.dataset.distanceM !== d, before.distanceM);
await settle();
const after = await stat();
check(Number(after.distanceM) < Number(before.distanceM) * 0.6 && Math.abs(Number(after.distanceM) - Number(sheetDistance)) < 0.5, "trim on a test track changes its stats to what the trim sheet showed", `${(before.distanceM / 1000).toFixed(3)} km to ${(after.distanceM / 1000).toFixed(3)} km, ${before.movingS} s to ${after.movingS} s moving`);
await page.click(".you-trim");
await page.click(".you-scrim .you-reset");
await page.waitForFunction((d) => document.querySelector(".you-stats")?.dataset.distanceM === d, before.distanceM);
check(true, "reset puts the full track back", `${(before.distanceM / 1000).toFixed(3)} km`);
await settle();

// Delete then undo on the same test track.
await page.click(".you-delete");
await page.waitForSelector(".you-snack:not([hidden])");
const gone = await page.evaluate(() => !document.querySelector('.you-row[data-hike="i20261012-083012"]'));
numbers.snackDelete = await page.evaluate(() => document.querySelector(".you-snack-text").textContent);
await capture("you-deleted", async () => page.evaluate(() => (document.querySelector(".you-snack").hidden = false)));
await page.click(".you-snack button");
await page.waitForSelector('.you-row[data-hike="i20261012-083012"]');
check(gone && numbers.snackDelete === "Hike deleted", "delete then undo on a test track", "row gone, Hike deleted with Undo, row back");

// No import on the You tab (Jon, 2026-12-09).
check(await page.evaluate(() => !document.querySelector(".you-import, .you-import-2")), "the You tab has no Import button");

// A pack still copying: drawings instead of maps.
await go("?maps=0");
await capture("you-list-nomap");
await openHike("20261126-091012");
await capture("you-hike-nomap");

// A hike name is text everywhere: a title that tries to break out of an attribute stays a title.
const PAYLOAD = `x"><img src=x onerror="window.__xss=1">`;
await page.click(".you-edit");
await page.fill(".you-in-title", PAYLOAD);
await page.click(".you-scrim .you-save");
await page.waitForFunction((t) => document.querySelector(".you-title")?.textContent === t, PAYLOAD);
await settle();
await page.click(".you-back");
await settle();
const xss = await page.evaluate(() => ({ ran: !!window.__xss, imgs: document.querySelectorAll(".panel-you img").length, row: document.querySelector('.you-row[data-hike="20261126-091012"] .you-row-title')?.textContent }));
check(!xss.ran && xss.imgs === 0 && xss.row === PAYLOAD, "a hike named like markup shows as text on the hike page, its drawing and the list, and runs nothing", JSON.stringify(xss));

await browser.close();
server.kill();

// ---- 4. the audit, per state ------------------------------------------------------------------
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const states = [...new Set(results.map((r) => r.state))];
const minOf = (scheme) => Math.min(...results.filter((r) => r.scheme === scheme).map((r) => r.min));
check(!bad.length, `audit: ${states.length} states, ${results.length} screenshots at 360, 390 and 412 px, light and dark`, `lowest contrast ${LOOKS.map((l) => `${minOf(l).toFixed(2)}:1 ${l}`).join(", ")}; ${results.reduce((a, r) => a + r.checked, 0)} colour pairs`);
for (const r of bad.slice(0, 12))
  console.log(`      ${r.file}: ${JSON.stringify({ fails: r.fails.slice(0, 3), wraps: r.wraps.slice(0, 3), clipped: r.clipped.slice(0, 3), overflowX: r.overflowX })}`);
// The error state's own SB_YOU_LIST_ERROR is the state under test, not a fault.
const errors = logs.filter((l) => /PAGEERROR|_ERROR/.test(l) && !l.startsWith("SB_YOU_LIST_ERROR"));
check(!errors.length, "no page errors", errors.slice(0, 3).join(" | "));
const facts = logs.filter((l) => l.startsWith("SB_YOU_FACTS")).map((l) => JSON.parse(l.slice(13)));
console.log(`note  stats per track, first visit: ${facts.slice(0, 4).map((f) => `${f.hikeId} ${f.ms} ms`).join(", ")}`);
writeFileSync(join(OUT, "gate-2.13.json"), JSON.stringify({ numbers, results, logs }, null, 2));
console.log(`screenshots: ${SHOTS}`);
console.log(failed ? `gate 2.13: ${failed} FAILED` : "gate 2.13: pass");
process.exit(failed ? 1 : 0);
