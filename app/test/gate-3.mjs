// Headless gate for Phase 3, the page side of the live hike: every idle and live state of the
// Record tab, its sheets, the voice switch in Settings and a hike page with its pins, at 360, 390
// and 412 px, light and dark, audited for contrast, line wraps and overflow (audit.mjs), with a
// screenshot each. The real NorCal pack runs through the page's own OPFS copy, so routes,
// junctions (from the trail graph, in the worker), profiles and maps are the real ones.
//
//   node app/test/gate-3.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// A stand-in recorder plays the native service (recorder.ts contract): it writes fixes, follows
// the route with the same rules (more than 40 m off for 3 good fixes is off route, 2 within 40 m
// is back on), and keeps a small track library. The gate drives the page only through the
// window.__sb.live hooks the phone gate uses, so both gates walk the same flows. The service's
// own following, voice and lock-screen stats are the phone gate's (Kotlin, debug replay).
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

// GATE_PORT lets several looks (SB_LOOKS) run side by side, each run on its own port.
const PORT = process.env.GATE_PORT ?? "4611";

const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const HERE = fileURLToPath(new URL(".", import.meta.url));
const packsDir = resolve(packsArg ?? join(HERE, "../../pipeline/out/norcal"));
const { chromium } = await import(resolve(playwrightPath));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
const SCHEMES = LOOKS;
const HIKE = "c-goga-gerbode-valley-loop-trail";
const LONGEST = "r15322907"; // the longest hike name in the pack, 101 characters
const NON_ASCII = "r20738728"; // "hu' - mǐs (Great Horned Owl Trail)", beside "ma - rŭs (Panther Trail)"

const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), PORT, packsDir], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

// ---- the stand-in recorder (runs in the page) ---------------------------------------------------
const standIn = () => {
  const R = 6371008.8;
  const RAD = Math.PI / 180;
  const dist = (a, b) => {
    const dLat = (b[1] - a[1]) * RAD;
    const dLon = (b[0] - a[0]) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  const near = (line, cum, p, fromM) => {
    const kx = R * RAD * Math.cos(p[1] * RAD);
    const ky = R * RAD;
    let best = { atM: 0, offM: Infinity };
    for (let i = 0; i + 1 < line.length; i++) {
      if (fromM != null && (cum[i + 1] < fromM - 300 || cum[i] > fromM + 1500)) continue;
      const ax = line[i][0] * kx, ay = line[i][1] * ky, bx = line[i + 1][0] * kx, by = line[i + 1][1] * ky;
      const px = p[0] * kx, py = p[1] * ky;
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      const m = Math.hypot(ax + t * dx - px, ay + t * dy - py);
      if (m < best.offM) best = { atM: cum[i] + t * (cum[i + 1] - cum[i]), offM: m };
    }
    return best;
  };
  const listeners = { fix: [], nav: [] };
  const emit = (name, data) => listeners[name].forEach((fn) => fn(data));
  const fail = (code, message) => Object.assign(new Error(message ?? code), { code });
  const lib = new Map(); // hikeId -> { summary, text, marks }
  let routes = [];
  let userData = { data: {}, revision: 0, savedAt: null };
  let rec = null; // the running recording
  const navState = () => ({
    recording: !!rec,
    hikeId: rec?.hikeId ?? null,
    route: rec?.route ? { kind: rec.route.kind, ref: rec.route.ref, name: rec.route.name, lengthM: rec.cum[rec.cum.length - 1] } : null,
    progressM: rec?.nav.progressM ?? null,
    offM: rec?.nav.offM ?? null,
    offRoute: rec?.nav.offRoute ?? false,
    next: rec?.nav.next ?? null,
    stats: null,
    activity: rec?.activity ?? "hike",
    voice: rec?.voice ?? true,
    units: rec?.units ?? "imperial",
  });
  const setRoute = (route) => {
    rec.route = route && route.line?.length > 1 ? route : null;
    rec.cum = [0];
    if (rec.route) for (let i = 1; i < route.line.length; i++) rec.cum.push(rec.cum[i - 1] + dist(route.line[i - 1], route.line[i]));
    rec.nav = { progressM: null, offM: null, offRoute: false, next: null, far: 0, close: 0 };
    rec.summary.route = rec.route ? { kind: route.kind, ref: route.ref, name: route.name, lengthM: rec.cum[rec.cum.length - 1] } : null;
    emit("nav", { t: Date.now(), type: rec.route ? "route-set" : "route-cleared", state: navState() });
  };
  const follow = (fix) => {
    const n = rec.nav;
    if (!rec.route || typeof fix.acc !== "number" || fix.acc > 30) return;
    const p = [fix.lon, fix.lat];
    let at = near(rec.route.line, rec.cum, p, n.progressM);
    if (at.offM > 40) at = near(rec.route.line, rec.cum, p, null);
    n.offM = at.offM;
    if (at.offM <= 40) n.progressM = at.atM;
    if (at.offM > 40) {
      n.far++;
      n.close = 0;
    } else {
      n.close++;
      n.far = 0;
    }
    if (!n.offRoute && n.far >= 3) {
      n.offRoute = true;
      emit("nav", { t: fix.t, type: "off-route", offM: at.offM, lat: fix.lat, lon: fix.lon, state: navState() });
    } else if (n.offRoute && n.close >= 2) {
      n.offRoute = false;
      emit("nav", { t: fix.t, type: "on-route", offM: at.offM, state: navState() });
    }
    const j = rec.route.junctions.findIndex((x) => x.atM > (n.progressM ?? 0));
    n.next = j < 0 ? null : j;
  };
  const write = (f) => {
    const line = JSON.stringify({ t: f.t, lat: f.lat, lon: f.lon, alt: f.alt ?? null, acc: f.acc ?? 5, spd: f.spd ?? 1.4, brg: f.brg ?? null, hPa: f.hPa ?? null }) + "\n";
    const start = rec.text.length;
    rec.text += line;
    rec.fixes++;
    rec.last = f;
    rec.summary.fixes = rec.fixes;
    rec.summary.bytes = rec.text.length;
    lib.get(rec.hikeId).text = rec.text;
    follow(f);
    const { far, close, ...nav } = rec.nav;
    emit("fix", { ...JSON.parse(line), hikeId: rec.hikeId, fixes: rec.fixes, start, bytes: rec.text.length, nav: rec.route ? nav : null });
  };
  const begin = (o) => {
    if (rec) throw fail("BUSY");
    const summary = { hikeId: o.hikeId, source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, startedAt: o.startedAt ?? Date.now(), stoppedAt: null, fixes: 0, bytes: 0, recording: true, activity: o.activity ?? "hike", route: null };
    rec = { hikeId: o.hikeId, text: "", fixes: 0, last: null, startedAt: summary.startedAt, activity: summary.activity, voice: o.voice ?? true, units: o.units ?? "imperial", summary, marks: [], route: null, cum: [0], nav: {} };
    lib.set(o.hikeId, { summary, text: "", marks: rec.marks });
    setRoute(o.route ?? null);
  };
  const mark = (kind, name, file) => {
    if (!rec) throw fail("NOT_RECORDING");
    if (!rec.last) throw fail("NO_FIX");
    const n = rec.marks.filter((m) => m.kind === kind).length + 1;
    const m = { kind, t: rec.last.t, lat: rec.last.lat, lon: rec.last.lon, acc: rec.last.acc ?? 5, alt: null, name: `${name} ${n}`, ...(file ? { file } : {}) };
    rec.marks.push(m);
    return m;
  };
  window.__stand = {
    feed: (fixes) => fixes.forEach(write),
    /** A finished track in the library, for hike pages the run itself does not record. */
    addTrack: (summary, fixes, marks = []) => {
      const text = fixes.map((f) => JSON.stringify({ t: f.t, lat: f.lat, lon: f.lon, alt: f.alt ?? null, acc: f.acc ?? 5, spd: f.spd ?? 1.4, brg: f.brg ?? null, hPa: f.hPa ?? null })).join("\n") + "\n";
      lib.set(summary.hikeId, { summary: { source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, recording: false, fixes: fixes.length, bytes: text.length, ...summary }, text, marks });
    },
    setRoutes: (r) => (routes = r),
    library: () => [...lib.values()].map((x) => x.summary),
  };
  window.__sbRecorderStandIn = {
    async start(o) {
      begin(o);
      return { hikeId: o.hikeId, path: "", batteryExempt: true };
    },
    async replay(o) {
      const fixes = o.fixes ?? [];
      begin({ ...o, startedAt: fixes[0]?.t ?? Date.now(), route: o.route === "source" ? null : o.route });
      fixes.forEach(write);
      return { hikeId: o.hikeId, fixes: fixes.length, durationS: 0, wrongTurn: null };
    },
    async stop() {
      if (!rec) throw fail("NOT_RECORDING");
      const r = rec;
      r.summary.recording = false;
      r.summary.stoppedAt = r.last?.t ?? Date.now();
      rec = null;
      return { hikeId: r.hikeId, startedAt: r.startedAt, fixes: r.fixes, bytes: r.text.length };
    },
    async status() {
      return { recording: !!rec, hikeId: rec?.hikeId ?? null, startedAt: rec?.startedAt ?? null, fixes: rec?.fixes ?? 0, bytes: rec?.text.length ?? 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset, hikeId }) {
      const text = lib.get(hikeId ?? rec?.hikeId)?.text ?? "";
      const chunk = text.slice(byteOffset);
      return { hikeId, text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    async addListener(name, fn) {
      listeners[name].push(fn);
      return { remove: async () => (listeners[name] = listeners[name].filter((x) => x !== fn)) };
    },
    async setRoute({ route }) {
      if (!rec) throw fail("NOT_RECORDING");
      setRoute(route);
      return navState();
    },
    async setActivity({ activity }) {
      if (!rec) throw fail("NOT_RECORDING");
      rec.activity = rec.summary.activity = activity;
      return navState();
    },
    async setNavOptions(o) {
      if (rec) Object.assign(rec, o);
      return navState();
    },
    async navState() {
      return navState();
    },
    async routeLine() {
      return { route: rec?.route ?? null };
    },
    async addWaypoint() {
      return mark("waypoint", "Waypoint");
    },
    async removeWaypoint({ hikeId, t }) {
      const h = lib.get(hikeId);
      const i = h?.marks?.findIndex((m) => m.kind === "waypoint" && m.t === t) ?? -1;
      if (i >= 0) h.marks.splice(i, 1);
      return { removed: i >= 0 };
    },
    async takePhoto(o = {}) {
      if (!o.debugJpegBase64) return { cancelled: true };
      return { cancelled: false, mark: mark("photo", "Photo", "/storage/test/photo.jpg") };
    },
    async readMarks({ hikeId }) {
      return { marks: lib.get(hikeId)?.marks ?? [] };
    },
    async readEvents() {
      return { events: [] };
    },
    async listTracks() {
      return { tracks: [...lib.values()].map((x) => ({ ...x.summary })).sort((a, b) => b.startedAt - a.startedAt), trash: [] };
    },
    async listRoutes() {
      return { routes };
    },
    async readRoute({ routeId }) {
      const r = routes.find((x) => x.routeId === routeId);
      if (!r) throw fail("NO_ROUTE");
      return { type: "Feature", properties: r, geometry: { type: "LineString", coordinates: r.line } };
    },
    async importTrack() {
      return { cancelled: true, results: [] };
    },
    async getUserData() {
      return structuredClone(userData);
    },
    async setUserData({ data, expectRevision }) {
      if (expectRevision != null && expectRevision !== userData.revision) throw fail("CONFLICT");
      userData = { data: structuredClone(data), revision: userData.revision + 1, savedAt: Date.now() };
      return structuredClone(userData);
    },
  };
};

// ---- helpers --------------------------------------------------------------------------------
const results = [];
const numbers = {};
const checks = [];
const check = (ok, what, data) => {
  checks.push({ ok: !!ok, what, ...(data === undefined ? {} : { data }) });
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`);
};

const ctx = await chromium.launchPersistentContext(join(OUT, "profile"), {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  timezoneId: "America/Los_Angeles",
});
await ctx.addInitScript(standIn);
await ctx.addInitScript(() => {
  window.__sbToastMs = 120_000;
  window.__sbFeedbackMs = 120_000;
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const logs = [];
page.on("console", (m) => m.text().startsWith("SB_") && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
const live = (fn, ...args) => page.evaluate(([f, a]) => window.__sb.live[f](...a), [fn, args]);
const settle = async () => {
  await page.evaluate(() => window.__sb.live.mapIdle());
  await page.evaluate(async () => {
    const idle = window.__sbYouMapsIdle;
    if (idle) await idle();
  });
  await page.waitForTimeout(250);
};

/**
 * Shoots a state at every width and scheme. audit.mjs sees only what is in the viewport, so a
 * state taller than the screen is shot again a screen at a time down its scroll (the open
 * sheet's body, else the tallest visible scroller), "-mid" between and "-end" at the bottom, each
 * audited. No toast from an earlier step may show: it is dismissed first and checked gone,
 * unless the state is that toast (opts.toast, its text).
 */
async function capture(state, prepare = settle, opts = {}) {
  const now = await live("state");
  if (opts.toast) check(now.toast === opts.toast, `${state}: its toast shows`, { toast: opts.toast });
  else if (opts.feedback) check(now.feedback === opts.feedback && now.toast === (opts.toast ?? null), `${state}: the control confirms it${opts.toast ? ", with its Undo" : ", no toast"}`, { feedback: now.feedback, toast: now.toast });
  else {
    await live("dismissToast");
    const after = await live("state");
    check(after.toast === null && after.feedback === null, `${state}: no toast or confirmation from an earlier step`);
  }
  for (const [w, h] of WIDTHS) {
    for (const scheme of SCHEMES) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.waitForTimeout(150);
      await prepare();
      const shoot = async (name) => {
        const a = await lookAudit(page, scheme);
        const file = `${name}-${scheme}-${w}.png`;
        await page.screenshot({ path: join(SHOTS, file) });
        results.push({ state: name, scheme, width: w, ...a, file });
      };
      await shoot(state);
      // Down the scroll, one screen at a time.
      const start = await page.evaluate(() => {
        const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
        const all = [...document.querySelectorAll("body *")].filter((el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1 && visible(el));
        const el = all.find((x) => x.matches(".sheet-body")) ?? all.sort((a, b) => b.clientHeight - a.clientHeight)[0];
        if (!el) return null;
        document.querySelectorAll("[data-gate-scroll]").forEach((x) => x.removeAttribute("data-gate-scroll"));
        el.setAttribute("data-gate-scroll", "1");
        return el.scrollTop;
      });
      if (start === null) continue;
      for (let step = 1; step < 12; step++) {
        const moved = await page.evaluate(() => {
          const el = document.querySelector("[data-gate-scroll]");
          const before = el.scrollTop;
          el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, before + Math.floor(el.clientHeight * 0.85));
          return { moved: el.scrollTop > before + 1, end: el.scrollTop >= el.scrollHeight - el.clientHeight - 1 };
        });
        if (!moved.moved) break;
        await page.waitForTimeout(200);
        await shoot(moved.end ? `${state}-end` : step === 1 ? `${state}-mid` : `${state}-mid${step}`);
        if (moved.end) break;
      }
      await page.evaluate((top) => {
        const el = document.querySelector("[data-gate-scroll]");
        if (el) el.scrollTop = top;
      }, start);
    }
  }
}

/** Fixes every 3 s at 1.4 m/s along a line from metre a to metre b, heights from the page's terrain. */
async function walk(line, a, b, t0) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i];
    const dLat = (q[1] - p[1]) * 111_195;
    const dLon = (q[0] - p[0]) * 111_195 * Math.cos((p[1] * Math.PI) / 180);
    cum.push(cum[i - 1] + Math.hypot(dLat, dLon));
  }
  const at = (d) => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const f = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
    return [line[i - 1][0] + f * (line[i][0] - line[i - 1][0]), line[i - 1][1] + f * (line[i][1] - line[i - 1][1])];
  };
  const pts = [];
  for (let d = a; d <= b; d += 4.2) pts.push(at(d));
  return fixesAt(pts, t0);
}

/** Heading from one point to the next, degrees from north, as the phone reports it when moving. */
const bearing = (p, q) => {
  const r = Math.PI / 180;
  const y = Math.sin((q[0] - p[0]) * r) * Math.cos(q[1] * r);
  const x = Math.cos(p[1] * r) * Math.sin(q[1] * r) - Math.sin(p[1] * r) * Math.cos(q[1] * r) * Math.cos((q[0] - p[0]) * r);
  return ((Math.atan2(y, x) / r) % 360 + 360) % 360;
};

async function fixesAt(pts, t0, acc = 5) {
  const { heights } = await live("terrainAt", pts);
  return pts.map((p, i) => {
    const e = heights[i] ?? 50;
    const q = pts[Math.min(i + 1, pts.length - 1)];
    const brg = i + 1 < pts.length ? +bearing(p, q).toFixed(1) : null;
    return { t: t0 + i * 3000, lon: p[0], lat: p[1], acc, spd: 1.4, brg, alt: e + 32, hPa: +(1013.25 * Math.pow(1 - e / 44330.77, 1 / 0.190263)).toFixed(3) };
  });
}

/** Heights of elements, for the same-height checks on names in any script. */
const heightOf = (sel) => page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height * 100) / 100), sel);

const tab = (id) => page.click(`#tab-${id}`);

// ---- the run ----------------------------------------------------------------------------------
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 900_000 });
await page.waitForFunction(() => window.__sb.live && window.__sb.live.state, null, { timeout: 30_000 });
await page.evaluate(() => localStorage.setItem("sb.record.activity", "hike"));

// 1. Idle, no route: Follow a route, the activity, Start at the foot.
await tab("record");
await capture("record-idle");

// 2. Follow a route: empty, then two imported routes, then one picked.
await live("openRouteList");
check((await live("state")).sheet === "routes", "Follow a route opens its sheet");
await capture("routes-empty");
await live("closeSheet");
const plannedHike = await live("followHike", HIKE);
const line = (await live("plannedRoute")).line;
numbers.followHike = plannedHike;
const imported = [
  { routeId: "r-20261128-a", name: "Rodeo Valley loop from my GPX", importFile: "rodeo.gpx", importFormat: "gpx", importedAt: Date.UTC(2026, 10, 28, 20), points: 120, lengthM: 6400, line: line.slice(0, Math.floor(line.length / 2)) },
  { routeId: "r-20261128-b", name: "Hill 88 and back", importFile: "hill-88.kml", importFormat: "kml", importedAt: Date.UTC(2026, 10, 27, 20), points: 80, lengthM: 4100, line: line.slice(Math.floor(line.length / 3)) },
];
await page.evaluate((r) => window.__stand.setRoutes(r), imported);
await live("openRouteList");
await capture("routes-full");
await page.click('[data-route="r-20261128-a"]');
await page.waitForFunction(() => window.__sb.live.state().routeKind === "route" && window.__sb.live.plannedRoute()?.junctions, null, { timeout: 30_000 });
await page.waitForFunction(() => !document.querySelector(".rec-route-meta")?.textContent.includes("finding"), null, { timeout: 30_000 });
numbers.importedRoute = await live("state");
check(numbers.importedRoute.routeName === imported[0].name, "an imported route becomes the route to follow", { junctions: numbers.importedRoute.junctions });
await capture("record-idle-route");
const startNoRoute = await page.evaluate(() => document.querySelector(".rec-idle .rec-button").getBoundingClientRect().top);

// 3. A curated hike from its trail page flow: the plan with its junctions; Start stays put.
const plan = await live("followHike", HIKE);
check(plan && plan.junctions > 0, "Start this hike plans the route with junctions from the graph", plan);
await capture("record-idle-hike");
const startWithRoute = await page.evaluate(() => document.querySelector(".rec-idle .rec-button").getBoundingClientRect().top);
check(Math.abs(startWithRoute - startNoRoute) < 0.5, "Start recording sits in the same place with or without a route", { startNoRoute, startWithRoute });
const ascii = { card: await heightOf(".rec-route-name"), cardBox: await heightOf(".rec-route") };

// 4. Live, following the hike, moving (heading cone), a junction ahead, over an hour in.
const t0 = Date.now() - 75 * 60_000;
const lenM = plan.lengthM;
const first = await walk(line, 0, lenM * 0.35, t0);
const rep = await live("replay", { hikeId: "gate3-follow", fixes: first, speed: 10 });
check(rep?.hikeId === "gate3-follow", "replay starts a recording through the planned route");
await page.waitForFunction(() => window.__sb.live.state().recording && window.__sb.live.state().next, null, { timeout: 30_000 });
const following = await live("state");
numbers.following = following;
check(following.routeKind === "hike" && following.next && !following.offRoute, "following: the next junction shows, on route", { next: following.next });
check(await page.evaluate(() => !document.querySelector(".me-cone")?.hidden), "moving: the dot shows its heading");
check(/^\d+:\d{2}:\d{2}$/.test(await page.evaluate(() => document.querySelector(".live-time").textContent)), "over an hour in, the timer reads hours");
await capture("live-following");
ascii.title = await heightOf(".live-strip-title");

// A fix 50 m out: its accuracy ring.
let last = first[first.length - 1];
const loose = (await fixesAt([[last.lon, last.lat]], last.t + 3000, 50))[0];
await page.evaluate((f) => window.__stand.feed(f), [loose]);
await page.waitForTimeout(300);
await capture("live-accuracy-50");

// 5. A waypoint here, a photo further on, then on again: pins clear of the start and the finish.
const wp = await live("waypoint");
check(wp.marks === 1 && wp.feedback === "Waypoint 1" && wp.toast === "Waypoint 1 saved", "a waypoint saves at your position, confirmed on its control with an Undo (design plan B4)", wp);
await capture("live-waypoint", settle, { feedback: "Waypoint 1", toast: "Waypoint 1 saved" });
await live("dismissToast");
let leg = await walk(line, lenM * 0.35, lenM * 0.42, loose.t + 3000);
await page.evaluate((f) => window.__stand.feed(f), leg);
const jpeg = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
const ph = await live("photo", jpeg);
check(ph.marks === 2 && ph.feedback === "Photo 1" && ph.toast === null, "a photo saves with its time and position, confirmed on its control", ph);
await capture("live-photo-saved", settle, { feedback: "Photo 1" });
await live("dismissToast");
const cancel = await live("photo");
check(cancel.marks === 2 && cancel.toast === null && cancel.feedback === null, "leaving the camera without a photo says nothing", cancel);
await capture("live-photo-cancelled");
leg = await walk(line, lenM * 0.42, lenM * 0.48, leg[leg.length - 1].t + 3000);
await page.evaluate((f) => window.__stand.feed(f), leg);
last = leg[leg.length - 1];

// 6. A wrong turn: 200 m off to the left ("0.12 mi from the route"), then back.
const prev = leg[leg.length - 6];
const kx = 111_195 * Math.cos((last.lat * Math.PI) / 180);
const [ex, ey] = [(last.lon - prev.lon) * kx, (last.lat - prev.lat) * 111_195];
const norm = Math.hypot(ex, ey) || 1;
const [lx, ly] = [-ey / norm, ex / norm]; // a metre to the left of travel
const outPts = Array.from({ length: 48 }, (_, i) => [last.lon + (lx * 4.2 * (i + 1)) / kx, last.lat + (ly * 4.2 * (i + 1)) / 111_195]);
const detour = await fixesAt(outPts, last.t + 3000);
await page.evaluate((f) => window.__stand.feed(f), detour);
await page.waitForFunction(() => window.__sb.live.state().offRoute && window.__sb.live.state().banner, null, { timeout: 10_000 });
numbers.offRoute = await live("state");
const plain = (t) => (t ?? "").replace(/[\u00a0\u202f]/g, " ");
check(plain(numbers.offRoute.banner) === "Off route, 0.12 mi from the route", "off route: the banner names the distance", { banner: numbers.offRoute.banner });
await capture("live-offroute");
const back = await fixesAt(outPts.slice().reverse(), detour[detour.length - 1].t + 3000);
const onward = await walk(line, lenM * 0.48, lenM * 0.5, back[back.length - 1].t + 3000);
await page.evaluate((f) => window.__stand.feed(f), [...back, ...onward]);
await page.waitForFunction(() => !window.__sb.live.state().offRoute, null, { timeout: 10_000 });
await page.waitForFunction(() => !window.__sb.live.state().banner, null, { timeout: 5_000 }).catch(() => {});
check(!(await live("state")).banner, "back on the route: the banner goes");
last = onward[onward.length - 1];

// 7. The activity sheet, the stop confirm, nearby hikes and a switch with Undo.
check((await live("openActivity")).sheet === "activity", "the activity sheet opens");
await capture("live-activity-sheet");
await page.click('.sheet [data-activity="run"]');
await page.waitForTimeout(250);
check((await live("state")).activity === "run", "picking Run changes the activity");
check((await live("confirmStop")).sheet === "stop", "Stop asks first");
await capture("live-stop-confirm");
await page.click(".live-confirm-keep");
await page.waitForTimeout(250);
check((await live("state")).recording, "Keep recording keeps recording");
check((await live("openNearby")).sheet === "nearby", "nearby hikes open");
await page.waitForFunction(() => document.querySelectorAll(".live-row").length > 0 && document.querySelector(".live-row-name")?.textContent, null, { timeout: 30_000 });
numbers.nearbyRows = await page.evaluate(() => document.querySelectorAll(".live-row").length);
const nearby = await page.evaluate(() => [...document.querySelectorAll(".live-row")].map((r) => ({ name: r.querySelector(".live-row-name").getAttribute("aria-label") ?? r.querySelector(".live-row-name").textContent, away: r.querySelector(".live-row-meta span:last-child").textContent })));
const awayM = (t) => {
  const [v, u] = t.replace(" away", "").split(/\s+/);
  return parseFloat(v.replace(/,/g, "")) * (u === "mi" ? 1609.344 : u === "ft" ? 0.3048 : u === "km" ? 1000 : 1);
};
check(numbers.nearbyRows > 0 && !nearby.some((r) => r.name === "Gerbode Valley Loop Trail"), "nearby hikes leave out the hike being followed", { first: nearby[0] });
check(nearby.every((r, i) => i === 0 || awayM(r.away) >= awayM(nearby[i - 1].away) - 1e-6), "nearby hikes sorted by distance to their nearest point", { aways: nearby.map((r) => r.away) });
await page.waitForFunction(() => document.querySelector(".live-row-name")?.textContent, null, { timeout: 5_000 });
check((await page.evaluate(() => document.querySelector(".live-sheet-head")?.textContent)) === "Now following Gerbode Valley Loop Trail", "the sheet says what is followed now");
await capture("live-nearby-sheet");
await page.click('.live-row[data-i="0"]');
await page.waitForFunction((n) => window.__sb.live.state().routeName === n, nearby[0].name, { timeout: 60_000 });
await page.waitForFunction(() => window.__sb.live.state().toast, null, { timeout: 10_000 });
const switched = await live("state");
check(switched.toast === `Following ${nearby[0].name}`, "a switch says what is followed now, with Undo", { toast: switched.toast });
await capture("live-nearby-switched", settle, { toast: `Following ${nearby[0].name}` });
await page.click(".live-toast-undo");
await page.waitForFunction(() => window.__sb.live.state().routeName === "Gerbode Valley Loop Trail", null, { timeout: 10_000 });
check(true, "Undo puts the route followed before back");

// 8. The way back to the start, walking back to its first junction, then back to the hike.
const wb = await live("wayBack");
check(wb.routeKind === "wayback", "way back follows your own track to the start", wb);
await capture("live-wayback");
const wbLine = line; // walk back along the hike's own line, the way the track came
const backWalk = await walk(wbLine.slice().reverse(), lenM * 0.5, lenM * 0.5 + 900, last.t + 3000);
for (let i = 0; i < backWalk.length; i += 20) {
  await page.evaluate((f) => window.__stand.feed(f), backWalk.slice(i, i + 20));
  await page.waitForTimeout(80);
  if ((await live("state")).next) break;
}
await page.waitForFunction(() => window.__sb.live.state().next, null, { timeout: 10_000 }).catch(() => {});
check((await live("state")).next, "on the way back, the next junction shows", { next: (await live("state")).next });
await capture("live-wayback-junction");
const unwb = await live("wayBack");
check(unwb.routeKind === "hike", "pressing Way back again returns to the hike", unwb);

// 9. A metric pass of the live screen.
await live("openSettings");
await page.click('.you-seg-option:has(input[value="metric"])');
await page.waitForTimeout(300);
await tab("record");
await page.waitForTimeout(400);
check(/ km| m /.test(await page.evaluate(() => document.querySelector(".live-ahead").innerText.replace(/\u00a0/g, " ") + " ")), "metric: the live screen reads kilometres and metres");
await capture("live-following-metric");
await live("openSettings");
await page.click('.you-seg-option:has(input[value="imperial"])');
await page.waitForTimeout(300);
await tab("record");

// 10. Stop in one call, then the numbers (decision 9 on the page).
numbers.liveStats = await live("liveStats");
await live("stop");
check(!(await live("state")).recording, "Stop and save ends the recording");
await capture("record-saved");
const sf = await live("statsFor", "gate3-follow");
const sp = await live("statsPreloaded", "gate3-follow");
numbers.statsFor = sf;
numbers.statsPreloaded = sp;
check(sf && sp && Math.abs(sf.distanceM - sp.distanceM) < 1e-9 && Math.abs(sf.climbM - sp.climbM) < 1e-9 && sf.elevationSource === "barometer+terrain", "hike page stats equal computeStats with every fix's terrain preloaded", { sf, sp });
check(sf && Math.abs(sf.distanceM - numbers.liveStats.distanceM) <= 0.01 && Math.abs(sf.climbM - numbers.liveStats.climbM) <= 0.1, "the Record tab's live numbers equal the hike page's", { live: numbers.liveStats });

// 11. A recording without a route.
const free = await walk(line, 0, lenM * 0.2, Date.now() - 20 * 60_000);
await live("replay", { hikeId: "gate3-free", fixes: free, speed: 10, route: null });
await page.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 10_000 });
await page.waitForTimeout(500);
check((await live("state")).routeKind === null, "a recording without a route shows the way back and its climb");
await capture("live-noroute");
await live("stop");

// 12. Long names: the longest junction trail name, the longest hike name.
async function followAndWalk(id, hikeId, fromM, toM) {
  const p = await live("followHike", id);
  const l = (await live("plannedRoute")).line;
  const fx = await walk(l, fromM, toM, Date.now() - 30 * 60_000);
  return { p, l, fx };
}
{
  const { fx } = await followAndWalk("c-eldorado-carson-pass-to-lake-winnemucca-trail", "gate3-carson", 3400, 3700);
  await live("replay", { hikeId: "gate3-carson", fixes: fx, speed: 10 });
  await page.waitForFunction(() => window.__sb.live.state().next, null, { timeout: 30_000 });
  numbers.longJunction = (await live("state")).next;
  check(numbers.longJunction?.includes("Carson Pass to Lake Winnemucca Trail"), "a long junction trail name: two lines at most", { next: numbers.longJunction });
  await capture("live-long-junction");
  await live("stop");
}
{
  const p = await live("followHike", LONGEST);
  check(p && p.name.length >= 100, "the longest hike name in the pack is planned", { length: p?.name.length });
  await capture("record-idle-longname");
  const l = (await live("plannedRoute")).line;
  const fx = await walk(l, 0, 120, Date.now() - 10 * 60_000);
  await live("replay", { hikeId: "gate3-long", fixes: fx, speed: 10 });
  await page.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 30_000 });
  await page.waitForTimeout(500);
  await capture("live-longname");
  await live("stop");
}

// 13. Names outside ASCII: the same heights as a plain name, on the card, the strip and the rows.
{
  const p = await live("followHike", NON_ASCII);
  check(p && /[^\x00-\x7f]/.test(p.name), "a hike name outside ASCII is planned", { name: p?.name });
  await capture("record-idle-nonascii");
  const card = await heightOf(".rec-route-name");
  const cardBox = await heightOf(".rec-route");
  check(card[0] === ascii.card[0] && cardBox[0] === ascii.cardBox[0], "the Following card is as tall as for a plain name", { ascii: ascii.card, cardBox: ascii.cardBox, now: card, nowBox: cardBox });
  const l = (await live("plannedRoute")).line;
  const fx = await walk(l, 0, 150, Date.now() - 10 * 60_000);
  await live("replay", { hikeId: "gate3-nonascii", fixes: fx, speed: 10 });
  await page.waitForFunction(() => window.__sb.live.state().recording, null, { timeout: 30_000 });
  await page.waitForTimeout(500);
  const title = await heightOf(".live-strip-title");
  check(title[0] === ascii.title[0], "the strip title is as tall as for a plain name", { ascii: ascii.title, now: title });
  await live("openNearby");
  await page.waitForFunction(() => document.querySelectorAll(".live-row").length > 0 && document.querySelector(".live-row-name")?.textContent, null, { timeout: 30_000 });
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll(".live-row")].map((r) => ({ name: r.querySelector(".live-row-name").getAttribute("aria-label") ?? r.querySelector(".live-row-name").textContent, h: Math.round(r.getBoundingClientRect().height * 100) / 100 })),
  );
  const odd = rows.filter((r) => /[^\x00-\x7f]/.test(r.name));
  const plain = rows.filter((r) => !/[^\x00-\x7f]/.test(r.name));
  check(odd.length >= 1 && plain.length >= 1 && rows.every((r) => r.h === rows[0].h), "Nearby rows with names outside ASCII are as tall as plain ones", { odd: odd.slice(0, 3), plain: plain.slice(0, 2) });
  await capture("live-nearby-nonascii");
  await live("closeSheet");
  await live("stop");
}

// 14. Settings with the voice switch, the You list, a hike page with its pins, the longest date.
// The longest date the hike page can show: a Wednesday in September. In the library before the
// You tab shows again, so its list reads it.
const sept = new Date(2026, 8, 30, 10, 0, 0).getTime();
const septFixes = free.map((f, i) => ({ ...f, t: sept + i * 3000 }));
await page.evaluate(([fx, t]) => window.__stand.addTrack({ hikeId: "gate3-longdate", startedAt: t, stoppedAt: t + fx.length * 3000, activity: "hike", route: null }, fx), [septFixes, sept]);
const set = await live("openSettings");
check(set.voice === false, "Settings shows Spoken updates, off by default", set);
await capture("settings-voice", async () => {
  await page.evaluate(() => document.querySelector('.you-switch[data-setting="voice"]')?.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(150);
});
const savedVoice = async () => (await page.evaluate(() => window.__sbRecorderStandIn.getUserData())).data.settings?.voice;
await page.click('.you-switch[data-setting="voice"]');
await page.waitForTimeout(300);
check((await savedVoice()) === true, "turning Spoken updates on saves it");
await page.click('.you-switch[data-setting="voice"]');
await page.waitForTimeout(300);
check((await savedVoice()) === false, "turning Spoken updates off again saves it");
await page.click(".you-back");
await page.waitForFunction(() => document.querySelector("#panel-you")?.dataset.ready === "true", null, { timeout: 60_000 });
await capture("you-list", async () => {
  await page.evaluate(async () => window.__sbYou && (await window.__sbYou.idle()));
  await settle();
});
const hp = await live("openHikePage", "gate3-follow");
check(hp.open && hp.pins === 2, "the hike page draws its waypoint and photo as pins", hp);
await capture("you-hike-pins");
const ld = await live("openHikePage", "gate3-longdate");
const when = plain(await page.evaluate(() => document.querySelector(".you-when")?.textContent));
check(ld.open && when === "September 30, 2026 at 10:00 AM", "a hike page's date, without the weekday", { when });
await capture("you-hike-longdate");

// ---- the report -------------------------------------------------------------------------------
await ctx.close();
server.kill();
const fails = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const byScheme = Object.fromEntries(SCHEMES.map((s) => [s, Math.min(...results.filter((r) => r.scheme === s).map((r) => r.min))]));
const summary = {
  captures: results.length,
  states: [...new Set(results.map((r) => r.state))].length,
  contrastChecks: results.reduce((n, r) => n + r.checked, 0),
  lowestContrast: byScheme,
  failingCaptures: fails.length,
  checks: { passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length },
  numbers,
  logs: logs.filter((l) => /JUNCTIONS|ERROR|PAGEERROR|START|STOP/.test(l)).slice(0, 40),
};
writeFileSync(join(OUT, "gate-3.json"), JSON.stringify({ summary, checks, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of fails) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }));
process.exit(fails.length || checks.some((c) => !c.ok) ? 1 : 0);
