// Simplicity drive group: following a curated hike live, as gate-3 does, and its nearby sheet, its
// stop confirm sheet and the off route state, plus the Record tab idle with the hike planned, for
// simplicity.mjs --drive.
// From gate-3.mjs: its stand-in recorder (copied below as is, lines 44 to 248), its toast and
// feedback hold (120 s, so a toast never times out mid-measure), its live() hook caller, walk(),
// fixesAt() and bearing() (taking the page as their first argument here), its start (pack ready,
// window.__sb.live up, activity Hike, #tab-record), step 3 (followHike on Gerbode Valley Loop
// Trail), step 4 (replay the first 35% of the route, until recording with a next junction), step 6
// (fixes 4.2 m apart walking left off the route until the off route banner shows), step 7
// (openNearby until its rows have names, confirmStop), and capture()'s dismissToast and mapIdle
// before every shot.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/live.mjs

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

export async function setup(ctx) {
  await ctx.addInitScript(standIn);
  await ctx.addInitScript(() => {
    window.__sbToastMs = 120_000;
    window.__sbFeedbackMs = 120_000;
  });
  await ctx.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
}

const HIKE = "c-goga-gerbode-valley-loop-trail";
const live = (page, fn, ...args) => page.evaluate(([f, a]) => window.__sb.live[f](...a), [fn, args]);

/** Fixes every 3 s at 1.4 m/s along a line from metre a to metre b, heights from the page's terrain. */
async function walk(page, line, a, b, t0) {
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
  return fixesAt(page, pts, t0);
}

/** Heading from one point to the next, degrees from north, as the phone reports it when moving. */
const bearing = (p, q) => {
  const r = Math.PI / 180;
  const y = Math.sin((q[0] - p[0]) * r) * Math.cos(q[1] * r);
  const x = Math.cos(p[1] * r) * Math.sin(q[1] * r) - Math.sin(p[1] * r) * Math.cos(q[1] * r) * Math.cos((q[0] - p[0]) * r);
  return ((Math.atan2(y, x) / r) % 360 + 360) % 360;
};

async function fixesAt(page, pts, t0, acc = 5) {
  const { heights } = await live(page, "terrainAt", pts);
  return pts.map((p, i) => {
    const e = heights[i] ?? 50;
    const q = pts[Math.min(i + 1, pts.length - 1)];
    const brg = i + 1 < pts.length ? +bearing(p, q).toFixed(1) : null;
    return { t: t0 + i * 3000, lon: p[0], lat: p[1], acc, spd: 1.4, brg, alt: e + 32, hPa: +(1013.25 * Math.pow(1 - e / 44330.77, 1 / 0.190263)).toFixed(3) };
  });
}

async function planned(page, env) {
  await page.goto(env.url());
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 900_000 });
  await page.waitForFunction(() => window.__sb.live && window.__sb.live.state, null, { timeout: 30_000 });
  await page.evaluate(() => localStorage.setItem("sb.record.activity", "hike"));
  await page.click("#tab-record");
  const plan = await live(page, "followHike", HIKE);
  if (!plan) throw new Error(`${HIKE} is not in the pack`);
  return { plan, line: (await live(page, "plannedRoute")).line };
}
async function following(page, env) {
  const { plan, line } = await planned(page, env);
  const first = await walk(page, line, 0, plan.lengthM * 0.35, Date.now() - 75 * 60_000);
  await live(page, "replay", { hikeId: "simplicity-follow", fixes: first, speed: 10 });
  await page.waitForFunction(() => window.__sb.live.state().recording && window.__sb.live.state().next, null, { timeout: 30_000 });
  return { plan, line, first };
}
const prepare = async (page) => {
  await live(page, "dismissToast");
  await page.evaluate(() => window.__sb.live.mapIdle());
};

export const views = [
  {
    name: "record-idle-hike",
    run: async (page, env) => {
      await planned(page, env);
      await page.waitForTimeout(400);
    },
    prepare,
  },
  {
    name: "live-following",
    run: async (page, env) => {
      await following(page, env);
      await page.waitForTimeout(300);
    },
    prepare,
  },
  {
    name: "live-nearby-sheet",
    run: async (page, env) => {
      await following(page, env);
      await live(page, "openNearby");
      await page.waitForFunction(() => document.querySelectorAll(".live-row").length > 0 && document.querySelector(".live-row-name")?.textContent, null, { timeout: 30_000 });
      await page.waitForTimeout(300);
    },
    prepare,
  },
  {
    name: "live-stop-confirm",
    run: async (page, env) => {
      await following(page, env);
      const s = await live(page, "confirmStop");
      if (s?.sheet !== "stop") throw new Error("Stop did not ask first");
      await page.waitForTimeout(300);
    },
    prepare,
  },
  {
    name: "live-offroute",
    run: async (page, env) => {
      const { first } = await following(page, env);
      const last = first[first.length - 1];
      const prev = first[first.length - 6];
      const kx = 111_195 * Math.cos((last.lat * Math.PI) / 180);
      const [ex, ey] = [(last.lon - prev.lon) * kx, (last.lat - prev.lat) * 111_195];
      const norm = Math.hypot(ex, ey) || 1;
      const [lx, ly] = [-ey / norm, ex / norm]; // a metre to the left of travel
      const outPts = Array.from({ length: 48 }, (_, i) => [last.lon + (lx * 4.2 * (i + 1)) / kx, last.lat + (ly * 4.2 * (i + 1)) / 111_195]);
      const detour = await fixesAt(page, outPts, last.t + 3000);
      await page.evaluate((f) => window.__stand.feed(f), detour);
      await page.waitForFunction(() => window.__sb.live.state().offRoute && window.__sb.live.state().banner, null, { timeout: 10_000 });
      await page.waitForTimeout(300);
    },
    prepare,
  },
];
