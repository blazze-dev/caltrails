// Headless gate for finding a hike with the network off: search a park, tap a trail, read its name
// at every zoom, and be told the truth about parking.
//
//   node app/test/gate-first-hike.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Any pack that covers Long Ridge and Big Basin works (default pipeline/out/norcal).
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
if (!webRoot || !playwrightPath || !outDir) {
  console.error("usage: gate-first-hike.mjs <built web root> <playwright module> <out dir> [packs dir]");
  process.exit(2);
}
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "norcal"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));
const PORT = Number(process.env.GATE_PORT ?? 4691);

let failed = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
};

// --- the pack itself -------------------------------------------------------------------------
const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const fileOf = (kind) => join(packs, manifest.files.find((f) => f.kind === kind).name);
const search = JSON.parse(readFileSync(fileOf("search"), "utf8"));
const geometry = openSync(fileOf("geometry"), "r");
const decode = (s) => {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let r = 0, shift = 0, b;
    do {
      b = s.charCodeAt(i++) - 63;
      r |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && i < s.length);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
};
const lineOf = (h) => {
  const buf = Buffer.alloc(h.detail[1]);
  readSync(geometry, buf, 0, h.detail[1], h.detail[0]);
  return decode(JSON.parse(buf.toString()).lines[0]);
};
const near = (h, lon, lat) => Math.abs(h.start[0] - lon) < 0.15 && Math.abs(h.start[1] - lat) < 0.15;
const achistacas = search.hikes.filter((h) => /^achistaca\b/i.test(h.name));
const summits = search.hikes.filter((h) => /michael.?s summit/i.test(h.name) && near(h, -122.16, 37.22));
check("Achistaca Trail is one hike", achistacas.length === 1, `${achistacas.length}`);
check("Achistaca Trail has parking", Boolean(achistacas[0]?.parking));
check("Michael's Summit is one hike", summits.length === 1, summits.map((h) => h.name).join(", "));
check("Michael's Summit has parking or a nearest lot", Boolean(summits[0]?.parking ?? summits[0]?.nearestLot));
check("no hike name holds a semicolon", !search.hikes.some((h) => h.name.includes(";")));
closeSyncLater();
function closeSyncLater() {
  process.on("exit", () => closeSync(geometry));
}
if (!achistacas[0] || !summits[0]) process.exit(1);

// --- the app ---------------------------------------------------------------------------------
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), String(PORT), packs], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));
// A port someone else holds would test their build, so stop instead.
if (server.exitCode !== null) {
  console.error(`port ${PORT} is taken; set GATE_PORT`);
  process.exit(2);
}
const ctx = await chromium.launchPersistentContext(join(OUT, "profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  geolocation: { latitude: 37.2697, longitude: -122.1509, accuracy: 20 },
  permissions: ["geolocation"],
});
await ctx.addInitScript(() => {
  window.__sbRecorderStandIn = {
    async getUserData() {
      return { data: {}, revision: 0, savedAt: null };
    },
    async setUserData(o) {
      return { data: o.data, revision: 1, savedAt: Date.now() };
    },
    async status() {
      return { recording: false, hikeId: null, startedAt: null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: null, batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 240_000 });
await page.evaluate(() => window.__sb.exploreData);
// The pack is on the device now. From here on nothing outside this computer answers.
await ctx.route((u) => u.hostname !== "127.0.0.1", (r) => r.abort("internetdisconnected"));

await page.click("#tab-map");
await page.evaluate(async () => {
  window.__m = (await window.__sb.mapReady).map;
});
const idle = () =>
  page.evaluate(
    () =>
      new Promise((done) => {
        const t = setTimeout(done, 20_000);
        window.__m.once("idle", () => (clearTimeout(t), done()));
        window.__m.triggerRepaint();
      }),
  );
const goTo = async (center, zoom) => {
  await page.evaluate(([center, zoom]) => window.__m.jumpTo({ center, zoom }), [center, zoom]);
  await idle();
  await page.waitForTimeout(700); // labels fade in
};
const drawn = (layers) =>
  page.evaluate((ids) => window.__m.queryRenderedFeatures({ layers: ids.filter((id) => window.__m.getLayer(id)) }).map((f) => f.properties), layers);
const cardNames = () => page.$$eval(".map-tap:not([hidden]) .card-name", (els) => els.map((e) => e.textContent.trim()));

const TRAILS = ["trail", "trail-faint", "trail-closed", "trail-casing"];
const NAMES = ["hike-name", "hike-name-far"];
await idle();

// Names at every zoom, and a tap a little off the line.
for (const h of [achistacas[0], summits[0]]) {
  const line = lineOf(h);
  const mid = line[Math.floor(line.length / 2)];
  for (const zoom of h === achistacas[0] ? [11, 12, 13, 15, 17] : [13, 15]) {
    await goTo(mid, zoom);
    const names = new Set((await drawn(NAMES)).map((p) => p.name));
    check(`${h.name} is named at zoom ${zoom}`, names.has(h.name));
    // Find a spot on the drawn name and tap it.
    const spot = await page.evaluate(
      ([id, layers]) => {
        const m = window.__m;
        const r = m.getCanvas().getBoundingClientRect();
        const use = layers.filter((l) => m.getLayer(l));
        for (let y = 80; y < r.height - 220; y += 4)
          for (let x = 8; x < r.width - 8; x += 6) if (m.queryRenderedFeatures([x, y], { layers: use })[0]?.properties.id === id) return [x + r.left, y + r.top];
        return null;
      },
      [h.id, NAMES],
    );
    if (spot) {
      await page.mouse.click(...spot);
      await page.waitForTimeout(400);
      const shown = await cardNames();
      check(`tapping the name ${h.name} at zoom ${zoom} opens it`, shown[0] === h.name, shown.join(", ") || "no card");
    }
    await page.screenshot({ path: join(SHOTS, `${h.id}-z${zoom}.png`) });
  }
  // On the line and beside it, close in and further out where other names crowd it.
  for (const [zoom, off] of [[14, 0], [15, 12]]) {
    await goTo(mid, zoom);
    const at = await page.evaluate((c) => {
      const p = window.__m.project(c);
      const r = window.__m.getCanvas().getBoundingClientRect();
      return [p.x + r.left, p.y + r.top];
    }, mid);
    await page.mouse.click(at[0], at[1] + off);
    await page.waitForTimeout(500);
    const names = await cardNames();
    check(`a tap ${off} px off ${h.name} at zoom ${zoom} shows its card`, names.includes(h.name), names.join(", ") || "no card");
  }
  await page.screenshot({ path: join(SHOTS, `${h.id}-card.png`) });
}

// Only hikes with a name are drawn, so the towns stay clear.
const nameless = new Set();
let ways = 0;
for (const [center, zoom] of [[[-122.034, 37.369], 13], [[-122.032, 37.323], 13], [[-122.15, 37.27], 13], [[-122.22, 37.17], 12]]) {
  await goTo(center, zoom);
  for (const p of await drawn(TRAILS)) {
    ways++;
    if (!p.name && !p.hike_name && !p.hike_id) nameless.add(JSON.stringify(p).slice(0, 120));
  }
}
await goTo([-122.034, 37.345], 12.5);
await page.screenshot({ path: join(SHOTS, "towns.png") });
check("trail ways were drawn to check", ways > 0, String(ways));
check("no path without a name is drawn", nameless.size === 0, [...nameless].slice(0, 3).join(" "));

// Search: the park comes first, and choosing it fits all of it on the screen.
await page.fill(".map-search .search-input", "big basin");
await page.waitForSelector(".map-search-hit");
const first = (await page.textContent(".map-search-hit .map-search-name")).trim();
check("Big Basin comes first in search", first === "Big Basin Redwoods State Park", first);
await page.screenshot({ path: join(SHOTS, "search.png") });
await page.click(".map-search-hit");
await page.waitForSelector(".map-park-bar:not([hidden])");
await page.waitForTimeout(600);
await idle();
const park = search.parks.find((p) => p.name === "Big Basin Redwoods State Park");
const fit = await page.evaluate((b) => {
  const r = window.__m.getCanvas().getBoundingClientRect();
  const nw = window.__m.project([b[0], b[3]]);
  const se = window.__m.project([b[2], b[1]]);
  return {
    left: nw.x + r.left, top: nw.y + r.top, right: se.x + r.left, bottom: se.y + r.top,
    ceiling: document.querySelector(".map-search .search").getBoundingClientRect().bottom,
    floor: document.querySelector(".map-park-bar").getBoundingClientRect().top,
    width: innerWidth,
  };
}, park.bbox);
check("the whole park shows between search and its bar", fit.left >= 0 && fit.right <= fit.width && fit.top >= fit.ceiling && fit.bottom <= fit.floor, JSON.stringify(fit));
await page.screenshot({ path: join(SHOTS, "park.png") });
await page.click(".map-park-open");
await page.waitForSelector(".park-hikes");
await page.waitForTimeout(800);
await page.screenshot({ path: join(SHOTS, "park-page.png") });

// The credit under a page's photo is a full target that covers none of its neighbours. A photo
// needs the pack's covers file.
const credit = await page.evaluate(() => {
  const a = document.querySelector(".page-cover a.credit-line");
  if (!a) return null;
  const r = a.getBoundingClientRect();
  const over = [...document.querySelectorAll(".park-layer button, .park-layer a, .page-cover ~ * button, button, a")]
    .filter((b) => b !== a && b.getClientRects().length && a.closest(".page-cover").parentElement.parentElement.contains(b))
    .filter((b) => {
      const q = b.getBoundingClientRect();
      return q.left < r.right && q.right > r.left && q.top < r.bottom - 0.5 && q.bottom > r.top + 0.5;
    })
    .map((b) => b.textContent.trim().slice(0, 30) || b.getAttribute("aria-label"));
  return { height: r.height, over };
});
check("the photo credit is 48 px tall and clear of other controls", manifest.files.some((f) => f.kind === "covers") ? credit !== null && credit.height >= 48 && !credit.over.length : credit === null, JSON.stringify(credit));

// The connection notice moves nothing and takes no taps.
const boxes = () => page.evaluate(() => [".panels", ".tabbar", "#tab-record"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.height]; }).flat().join());
const still = await boxes();
await ctx.setOffline(true);
await page.waitForSelector(".net-note.is-shown");
const note = await page.evaluate(() => {
  const n = document.querySelector(".net-note");
  const r = n.getBoundingClientRect();
  const under = document.elementFromPoint(innerWidth * 0.62, r.top + r.height / 2);
  const icons = Math.max(...[...document.querySelectorAll(".tab-icon")].map((i) => i.getBoundingClientRect().bottom));
  return { text: n.textContent, fits: n.scrollWidth <= innerWidth && r.bottom <= innerHeight, tapsThrough: Boolean(under?.closest(".tab")), clearOfIcons: r.top >= icons };
});
await page.screenshot({ path: join(SHOTS, "offline-notice.png") });
check("the offline notice moves nothing on the screen", (await boxes()) === still);
check("the offline notice fits, shows the tab icons and lets taps through", note.fits && note.tapsThrough && note.clearOfIcons, JSON.stringify(note));
await ctx.setOffline(false);

check("no script errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await ctx.close();
rmSync(join(OUT, "profile"), { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
