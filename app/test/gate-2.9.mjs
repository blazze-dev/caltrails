// Headless gate for job 2.9 Explore, on the region's real search file.
//
//   node app/test/gate-2.9.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Checks: typing "tenn" puts Tennessee Valley Trail first; every filter option's count in the
// sheet equals the count computed here in Node straight from the JSON (written separately from
// app/src/explore/filters.ts, from the same definitions); and every state (loading, empty, list,
// no location, search, place, park page, no results, filters, sort, map) at 360, 390 and 412 px, light and
// dark, audited for contrast, wraps and overflow. Exits 3 when the pack has no search file yet.
// The phone half (parse time under 300 ms, section 7 item 3) is app/test/phone-gate-2.9.mjs.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const searchEntry = manifest.files.find((f) => f.kind === "search");
if (!searchEntry) {
  console.log(JSON.stringify({ waiting: "the pack has no search file yet", packs }));
  process.exit(3);
}
const placesEntry = manifest.files.find((f) => f.kind === "places");
const { chromium } = await import(resolve(playwrightPath));

// --- Node's own reading of the search file (pipeline/FORMAT.md, format 1) ---------------------
const raw = JSON.parse(readFileSync(join(packs, searchEntry.name), "utf8"));
if (raw.format !== 1) throw new Error(`search file format ${raw.format}, gate reads 1`);
const all = raw.hikes;
// Lists and filters show hikes only; long trails come up by name in search.
const hikes = all
  .filter((r) => r.kind === "hike")
  .map((r) => ({
    name: r.name,
    start: r.start,
    m: r.km * 1000,
    climb: r.climbM,
    hours: r.timeH,
    difficulty: r.difficulty,
    shape: r.shape,
    attractions: r.attractions,
    dogs: r.dogs === "yes" || r.dogs === "leashed",
    wheelchair: r.wheelchair === "yes",
    paved: r.pavedShare,
  }));
const HERE_POINT = [-122.545, 37.906]; // Mill Valley, where the gate puts "you"
const metres = (a, b) => {
  const rad = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
};
const MI = 1609.344;
const FT = 0.3048;
const between = (v, lo, hi) => v !== null && v >= lo && v < hi;
const kids = (h) => h.m > 0 && h.m <= 5000 && h.climb !== null && h.climb <= 150 && h.difficulty !== "hard";
const NODE = {
  "within:w5": (h) => metres(HERE_POINT, h.start) <= 5 * MI,
  "within:w10": (h) => metres(HERE_POINT, h.start) <= 10 * MI,
  "within:w25": (h) => metres(HERE_POINT, h.start) <= 25 * MI,
  "within:w50": (h) => metres(HERE_POINT, h.start) <= 50 * MI,
  "length:l0": (h) => between(h.m, 0, 3 * MI),
  "length:l1": (h) => between(h.m, 3 * MI, 6 * MI),
  "length:l2": (h) => between(h.m, 6 * MI, 10 * MI),
  "length:l3": (h) => between(h.m, 10 * MI, Infinity),
  "climb:c0": (h) => between(h.climb, 0, 500 * FT),
  "climb:c1": (h) => between(h.climb, 500 * FT, 1500 * FT),
  "climb:c2": (h) => between(h.climb, 1500 * FT, 3000 * FT),
  "climb:c3": (h) => between(h.climb, 3000 * FT, Infinity),
  "time:t0": (h) => between(h.hours, 0, 1),
  "time:t1": (h) => between(h.hours, 1, 2),
  "time:t2": (h) => between(h.hours, 2, 4),
  "time:t3": (h) => between(h.hours, 4, Infinity),
  "difficulty:easy": (h) => h.difficulty === "easy",
  "difficulty:moderate": (h) => h.difficulty === "moderate",
  "difficulty:hard": (h) => h.difficulty === "hard",
  "shape:loop": (h) => h.shape === "loop",
  "shape:lollipop": (h) => h.shape === "lollipop",
  "shape:out-and-back": (h) => h.shape === "out-and-back",
  "shape:point-to-point": (h) => h.shape === "point-to-point",
  ...Object.fromEntries(
    ["waterfall", "viewpoint", "peak", "lake", "river", "beach", "cave", "hot_spring"].map((a) => [`attractions:${a}`, (h) => h.attractions.includes(a)]),
  ),
  "suits:dogs": (h) => h.dogs,
  "suits:kids": kids,
  "suits:stroller": (h) => kids(h) && h.climb <= 100 && h.paved !== null && h.paved >= 0.8,
  "suits:wheelchair": (h) => h.wheelchair,
};

// Its own port when another run holds the usual one, so no other build is ever tested.
const PORT = Number(process.env.GATE_PORT ?? 4611);
const BASE = `http://127.0.0.1:${PORT}/`;

// --- servers: the real pack, and one without a search file for the empty state ---------------
const emptyPack = join(OUT, "packs-empty");
rmSync(emptyPack, { recursive: true, force: true });
mkdirSync(emptyPack, { recursive: true });
const mapFiles = manifest.files.filter((f) => ["base", "trails", "terrain"].includes(f.kind));
for (const f of mapFiles) cpSync(join(packs, f.name), join(emptyPack, f.name)); // APFS clones these
writeFileSync(join(emptyPack, "manifest.json"), JSON.stringify({ ...manifest, files: mapFiles }));
const servers = [
  [PORT, packs],
  [PORT + 1, emptyPack],
].map(([port, dir]) => spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), String(port), dir], { stdio: "ignore" }));
process.on("exit", () => servers.forEach((s) => s.kill())); // never leave a server holding a port
await new Promise((r) => setTimeout(r, 600));

const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
const results = [];
const numbers = {};
const ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

async function capture(page, state, prepare) {
  for (const [w, h] of WIDTHS) {
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      if (prepare) await prepare();
      await page.waitForTimeout(300);
      // The names are refitted on the next frame after a new width, and headless may not draw one
      // until asked: draw two before anything is measured.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const a = await lookAudit(page, scheme);
      const file = `${state}-${scheme}-${w}.png`;
      await page.screenshot({ path: join(SHOTS, file) });
      results.push({ state, scheme, width: w, ...a, file });
    }
  }
}
const ready = (page) => page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
const listed = (page) => page.waitForFunction(() => document.querySelector(".card, .empty"), null, { timeout: 60_000 });
const search = async (page, q) => {
  await page.fill(".search-input", q);
  await page.waitForTimeout(400);
};

// 1. With location at Mill Valley.
const profile = join(OUT, "profile");
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  args: ARGS,
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  geolocation: { latitude: HERE_POINT[1], longitude: HERE_POINT[0], accuracy: 25 },
  permissions: ["geolocation"],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const logs = [];
page.on("console", (m) => /SB_(SEARCH|PACKS|TAB_ERROR)/.test(m.text()) && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
await page.goto(BASE);
await ready(page);
await listed(page);
await page.waitForFunction(() => /closest to you/.test(document.querySelector(".list-count")?.textContent ?? ""), null, { timeout: 30_000 });
numbers.load = await page.evaluate(async () => (await window.__sb.exploreData)?.timing ?? null);
await capture(page, "explore-list");

await search(page, "tenn");
numbers.tenn = await page.evaluate(() => [...document.querySelectorAll(".list-results .card-name")].slice(0, 5).map((e) => e.textContent));
numbers.tennFirstIsTennesseeValley = numbers.tenn[0] === "Tennessee Valley Trail";
await capture(page, "explore-search-tenn");

// A long trail comes up by name, last, under its own heading, and never in the plain list.
const longOne = all.find((r) => r.kind === "long-trail");
if (longOne) {
  await search(page, longOne.name);
  numbers.longTrailSearch = await page.evaluate(() => ({
    headings: [...document.querySelectorAll(".list-results .list-section")].map((e) => e.textContent),
    names: [...document.querySelectorAll(".list-results .card-name")].map((e) => e.textContent),
  }));
  numbers.longTrailFound = numbers.longTrailSearch.names.includes(longOne.name) && numbers.longTrailSearch.headings.includes("Multi-day hikes");
  await search(page, "");
  numbers.plainListCount = await page.evaluate(() => document.querySelector(".list-count")?.textContent);
  numbers.plainListHikesOnly = String(numbers.plainListCount).startsWith(hikesCountText());
}
function hikesCountText() {
  return `${hikes.length.toLocaleString("en-US")} hikes`;
}

if (placesEntry) {
  // Place search: "mill valley" offers the town; picking it lists hikes nearest the town.
  await search(page, "mill valley");
  numbers.placeRows = await page.evaluate(() => [...document.querySelectorAll(".place-row")].map((e) => e.textContent.trim()));
  await capture(page, "explore-search-place");
  const places = JSON.parse(readFileSync(join(packs, placesEntry.name), "utf8")).places;
  const mill = places.find((x) => x.name === "Mill Valley");
  numbers.placeAboveHikes = await page.evaluate(() => {
    const row = [...document.querySelectorAll(".place-row[data-place]")].find((e) => /Hikes near Mill Valley/.test(e.textContent));
    const card = document.querySelector(".explore-list .card");
    return Boolean(row && (!card || row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  await page.locator(".place-row[data-place]", { hasText: "Mill Valley" }).first().click();
  await page.waitForFunction(() => /near Mill Valley/.test(document.querySelector(".list-count")?.textContent ?? ""));
  // Curated hikes list first, nearest first among them; without curated hikes, the nearest hike.
  const curatedHikes = all.filter((r) => r.kind === "hike" && r.curated);
  const nearest = [...(curatedHikes.length ? curatedHikes : hikes)].sort((a, b) => metres(mill.point, a.start) - metres(mill.point, b.start))[0];
  numbers.placeHeadline = await page.textContent(".list-count");
  numbers.placeFirst = await page.evaluate(() => document.querySelector(".list-results .card-name")?.textContent);
  numbers.placeFirstIsNearest = numbers.placeFirst === nearest.name;
  numbers.placeCountMatches = numbers.placeHeadline.startsWith(`${hikes.length.toLocaleString("en-US")} hikes`);
  await capture(page, "explore-near-place");
  await page.click('[data-act="clear-place"]');
}
// Park search: the park is listed first, and its row opens the park page with all its hikes.
const parks = raw.parks ?? [];
const bigPark = [...parks].sort((a, b) => b.hikes - a.hikes)[0];
if (bigPark) {
  await search(page, bigPark.name);
  numbers.parkRows = await page.evaluate(() => [...document.querySelectorAll(".place-row")].map((e) => e.textContent.trim()));
  // Parks, then places whose name starts with what was typed, then hikes, then other places.
  numbers.parkListedFirst = await page.evaluate((name) => {
    const all = [...document.querySelectorAll(".explore-list .place-row:not([data-ask]), .explore-list .card")];
    const starts = (e) => e.textContent.trim().replace(/^Hikes near /, "").toLowerCase().startsWith(name.toLowerCase());
    const rank = (e) => (e.matches("[data-park]") ? 0 : e.matches(".card") ? 2 : starts(e) ? 1 : 3);
    return all[0]?.matches("[data-park]") && all[0].textContent.includes(name) && all.every((e, i) => i === 0 || rank(all[i - 1]) <= rank(e));
  }, bigPark.name);
  await page.locator(".place-row[data-park]", { hasText: bigPark.name }).first().click();
  await page.waitForSelector(".page-park .park-hikes .card");
  const inPark = all.filter((r) => r.kind === "hike" && r.parkId === bigPark.id);
  // Cards come a page at a time: scroll until they stop arriving.
  for (let before = -1, now = 0; now !== before; ) {
    before = now;
    await page.locator(".page-park .trail-scroll").evaluate((e) => (e.scrollTop = e.scrollHeight));
    await page.waitForTimeout(300);
    now = await page.locator(".page-park .park-hikes .card").count();
  }
  const shown = await page.evaluate(() => [...document.querySelectorAll(".page-park .park-hikes .card-name")].map((e) => e.textContent));
  // The hike list's own heading: a park with photos has a Photos section above it.
  numbers.parkHeadline = await page.textContent(".page-park .trail-section:has(.park-hikes) .trail-h2");
  numbers.parkCountMatches =
    numbers.parkHeadline === `${inPark.length.toLocaleString("en-US")} ${inPark.length === 1 ? "hike" : "hikes"}` &&
    JSON.stringify([...shown].sort()) === JSON.stringify(inPark.map((r) => r.name).sort());
  numbers.parkPage = await page.evaluate(() => ({
    name: document.querySelector(".page-park .trail-name")?.textContent,
    directions: document.querySelector('.page-park [data-park-act="directions"]')?.getAttribute("href") ?? "",
    map: Boolean(document.querySelector(".page-park .trail-map canvas")),
  }));
  numbers.parkPageComplete =
    numbers.parkPage.name === bigPark.name && numbers.parkPage.directions.startsWith("https://www.google.com/maps/dir/") && numbers.parkPage.map;
  await page.locator(".page-park .trail-scroll").evaluate((e) => (e.scrollTop = 0));
  await capture(page, "park-page");
  // One tap is one action: one history entry and one hike page; the bookmark opens one sheet.
  await page.evaluate(() => {
    window.__entries = 0;
    for (const name of ["pushState", "replaceState"]) {
      const real = history[name].bind(history);
      history[name] = (...a) => (window.__entries++, real(...a));
    }
  });
  const counts = () =>
    page.evaluate(() => ({ entries: window.__entries, pages: document.querySelectorAll(".trail-layer").length, sheets: document.querySelectorAll(".sheet-layer:not(.is-leaving)").length }));
  await page.locator(".page-park .card-open").first().click();
  await page.waitForSelector(".page-hike .trail-name");
  await page.waitForTimeout(800);
  numbers.parkCardTap = await counts();
  await page.click('.page-hike [data-trail="back"]');
  await page.waitForSelector(".page-hike", { state: "detached" });
  await page.evaluate(() => (window.__entries = 0));
  await page.locator(".page-park .card-save").first().click();
  await page.waitForSelector(".sheet-layer .save-row");
  await page.waitForTimeout(800);
  numbers.parkSaveTap = await counts();
  await page.click(".sheet-close");
  await page.waitForSelector(".sheet-layer", { state: "detached" });
  numbers.parkTapsOnce =
    numbers.parkCardTap.entries === 1 && numbers.parkCardTap.pages === 2 && numbers.parkSaveTap.entries === 1 && numbers.parkSaveTap.pages === 1 && numbers.parkSaveTap.sheets === 1;
  await page.click('[data-park-act="back"]');
  await page.waitForSelector(".page-park", { state: "detached" });
  numbers.parkBackToSearch = (await page.inputValue(".search-input")) === bigPark.name;
  await search(page, "");
}

await search(page, "zzqxjv");
await capture(page, "explore-no-results");

await search(page, "");
await page.click('[data-act="filters"]');
await page.waitForSelector(".sheet .fchip");
await capture(page, "explore-filters");
numbers.filters = [];
for (const key of Object.keys(NODE)) {
  const [group, id] = key.split(":");
  const chip = `.fchip[data-key="${group}"][data-id="${id}"]`;
  await page.click(chip);
  const ui = Number(await page.getAttribute('[data-act="apply"]', "data-count"));
  await page.click(chip);
  const node = hikes.filter(NODE[key]).length;
  numbers.filters.push({ filter: key, ui, node, match: ui === node });
}
// A filter set that matches nothing, for the no-results state with filters.
await page.click('.fchip[data-key="climb"][data-id="c3"]');
await page.click('.fchip[data-key="length"][data-id="l0"]');
await page.click('.fchip[data-key="suits"][data-id="stroller"]');
const zero = Number(await page.getAttribute('[data-act="apply"]', "data-count"));
await page.click('[data-act="apply"]');
await page.waitForTimeout(300);
if (zero === 0) await capture(page, "explore-no-results-filters");
numbers.zeroFilterCount = zero;
await page.click('[data-act="filters"]');
await page.click('[data-act="reset"]');
await page.click('[data-act="apply"]');
await page.waitForTimeout(300);

await page.click('[data-act="sort"]');
await page.waitForSelector(".sheet .option");
await capture(page, "explore-sort");
await page.click('.option[data-sort="climb"]');
await page.waitForTimeout(300);
numbers.leastClimbFirst = await page.evaluate(() => document.querySelector(".list-results .card-name")?.textContent);
await page.click('[data-act="sort"]');
await page.click('.option[data-sort="closest"]');

await page.click('[data-view="map"]');
await page.evaluate(async () => new Promise((r) => setTimeout(r, 2500)));
await capture(page, "explore-map", () => page.waitForTimeout(800));
// Tapping a point on the map view shows that hike's card over the map.
await page.evaluate(async () => {
  const map = window.__sb.exploreMap();
  if (!map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
});
const point = await page.evaluate(() => {
  const map = window.__sb.exploreMap();
  // A point well inside the map, clear of its edges, buttons and attribution line: a taller
  // title (job T's display faces) moves which result comes first in the list.
  const r = map.getContainer().getBoundingClientRect();
  const inside = (q) => q.x > 60 && q.x < r.width - 60 && q.y > 80 && q.y < r.height - 60;
  const all = map.queryRenderedFeatures({ layers: ["results"] });
  const f = all.find((x) => inside(map.project(x.geometry.coordinates))) ?? all[0];
  const p = f && map.project(f.geometry.coordinates);
  return p && { x: r.left + p.x, y: r.top + p.y };
});
if (point) {
  await page.mouse.click(point.x, point.y);
  await page.waitForSelector(".map-card .card", { timeout: 10_000 });
  await capture(page, "explore-map-hike", () => page.waitForTimeout(300));
}
numbers.mapPointCard = Boolean(point);
// Tapping a card opens the hike (job 2.10's trail page); back returns to the list, which now
// starts with "Last viewed".
await page.click('[data-view="list"]');
await page.waitForTimeout(300);
await page.click(".list-results .card");
await page.waitForSelector(".trail-layer");
await page.click('[data-trail="back"]');
await page.waitForSelector(".trail-layer", { state: "detached" });
await page.waitForTimeout(300);
await capture(page, "explore-last-viewed");

// 2. Loading: hold the search file's read so the loading state stays on screen.
// The search file is known by its size, so a small test pack is held the same as NorCal's.
await page.addInitScript((bytes) => {
  const text = Blob.prototype.text;
  Blob.prototype.text = function () {
    return this.size === bytes ? new Promise((r) => setTimeout(r, 60_000)).then(() => text.call(this)) : text.call(this);
  };
}, statSync(join(packs, searchEntry.name)).size);
await page.reload();
await ready(page);
await page.waitForSelector('.skeleton[aria-label="Loading hikes"]');
await capture(page, "explore-loading");
await ctx.close();

// 3. No location: asked at first open and not given.
{
  const browser = await chromium.launch({ args: ARGS });
  const c = await browser.newContext({ deviceScaleFactor: 2 });
  const p = await c.newPage();
  await p.goto(BASE);
  await ready(p);
  await listed(p);
  await capture(p, "explore-no-location");
  // Location is asked once at first open (shared/location-ask.ts); Explore has no button for it.
  if (await p.locator('[data-act="locate"]').count()) throw new Error("Explore still shows a Use my location button");
  await browser.close();
}

// 4. Empty: a region pack built without its hike list.
{
  const browser = await chromium.launch({ args: ARGS });
  const c = await browser.newContext({ deviceScaleFactor: 2 });
  const p = await c.newPage();
  await p.goto(`http://127.0.0.1:${PORT + 1}/`);
  await ready(p);
  await p.waitForSelector(".empty");
  await capture(p, "explore-empty");
  await browser.close();
}
for (const s of servers) s.kill();

const countFails = numbers.filters.filter((f) => !f.match);
const auditFails = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const summary = {
  hikesInFile: all.length,
  hikesListed: hikes.length,
  longTrails: all.length - hikes.length,
  tenn: numbers.tenn,
  tennFirstIsTennesseeValley: numbers.tennFirstIsTennesseeValley,
  filterCounts: `${numbers.filters.length - countFails.length} of ${numbers.filters.length} match Node`,
  captures: results.length,
  lowestContrast: Object.fromEntries(LOOKS.map((s) => [s, Math.min(...results.filter((r) => r.scheme === s).map((r) => r.min))])),
  failingCaptures: auditFails.length,
  load: numbers.load,
  longTrailFound: numbers.longTrailFound,
  longTrailSearch: numbers.longTrailSearch,
  plainListCount: numbers.plainListCount,
  plainListHikesOnly: numbers.plainListHikesOnly,
  placeRows: numbers.placeRows,
  placeAboveHikes: numbers.placeAboveHikes,
  placeHeadline: numbers.placeHeadline,
  placeFirstIsNearest: numbers.placeFirstIsNearest,
  placeCountMatches: numbers.placeCountMatches,
  parkRows: numbers.parkRows,
  parkHeadline: numbers.parkHeadline,
  parkCountMatches: numbers.parkCountMatches,
  parkListedFirst: numbers.parkListedFirst,
  parkPageComplete: numbers.parkPageComplete,
  parkBackToSearch: numbers.parkBackToSearch,
  parkTapsOnce: numbers.parkTapsOnce,
  parkCardTap: numbers.parkCardTap,
  parkSaveTap: numbers.parkSaveTap,
  leastClimbFirst: numbers.leastClimbFirst,
  logs: logs.slice(0, 12),
};
writeFileSync(join(OUT, "gate-2.9.json"), JSON.stringify({ summary, numbers, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of countFails) console.log("COUNT", JSON.stringify(f));
for (const f of auditFails) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }));
const longOk = !longOne || (numbers.longTrailFound && numbers.plainListHikesOnly);
const placeOk = !placesEntry || (numbers.placeAboveHikes && numbers.placeFirstIsNearest && numbers.placeCountMatches);
const parkOk = !bigPark || (numbers.parkListedFirst && numbers.parkCountMatches && numbers.parkPageComplete && numbers.parkBackToSearch && numbers.parkTapsOnce);
process.exit(numbers.tennFirstIsTennesseeValley && longOk && placeOk && parkOk && !countFails.length && !auditFails.length ? 0 : 1);
