// Dev only: a stand-in for the phone's Recorder plugin, so the You and Record tabs work in a
// desktop browser under `npm run dev`. vite.config.ts loads this module before main.ts, and only
// in serve mode, so it never reaches a build. It is on by default in every dev preview (Jon,
// 2026-12-10); ?phone=0 turns it off (remembered in localStorage), ?phone turns it back on, and
// ?phone=reset starts the sample over. Headless gates install their own stand-in first and win.
//
// The library lives in localStorage under sb.dev.phone.v1: four sample hikes in the Marin
// Headlands on first run, plus anything you record. While recording, a fix arrives every second
// walking a loop, so the Record tab moves as it would on a walk.
export {};

const OFF = "sb.dev.phone.off";
const STORE = "sb.dev.phone.v1";

const param = new URLSearchParams(location.search).get("phone");
if (param === "0" || param === "off") localStorage.setItem(OFF, "1");
else if (param !== null) localStorage.removeItem(OFF);
if (param === "reset") localStorage.removeItem(STORE);

type Fix = { t: number; lat: number; lon: number; alt: number | null; acc: number; spd: number; brg: number | null; hPa: number | null };
type Entry = { summary: Record<string, unknown> & { hikeId: string; startedAt: number }; text: string };
type Store = { tracks: Entry[]; userData: { data: unknown; revision: number; savedAt: number | null } };

const gateStandIn = Boolean((globalThis as { __sbRecorderStandIn?: unknown }).__sbRecorderStandIn);
if (!localStorage.getItem(OFF) && !gateStandIn) install();

function line(f: Fix) {
  return JSON.stringify(f) + "\n";
}

/** A noisy loop around a centre, one fix every 5 s, with hills from a couple of sine waves. */
function walk(seed: number, centre: [number, number], radiusM: number, startedAt: number, minutes: number): Fix[] {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const n = Math.round((minutes * 60) / 5);
  const mLat = 1 / 111_320;
  const mLon = 1 / (111_320 * Math.cos((centre[1] * Math.PI) / 180));
  const out: Fix[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = radiusM * (1 + 0.25 * Math.sin(a * 3 + seed));
    const alt = 120 + 90 * Math.sin(a + seed) + 25 * Math.sin(a * 5);
    out.push({
      t: startedAt + i * 5000,
      lat: centre[1] + (Math.sin(a) * r + rnd() * 6) * mLat,
      lon: centre[0] + (Math.cos(a) * r - r + rnd() * 6) * mLon,
      alt: Math.round(alt * 10) / 10,
      acc: 4 + Math.round(Math.abs(rnd()) * 8),
      spd: 1.2 + rnd() * 0.4,
      brg: null,
      hPa: Math.round((1013.25 - alt * 0.12) * 100) / 100,
    });
  }
  return out;
}

function sample(): Store {
  const day = 86_400_000;
  const now = Date.now();
  const hikes: Array<[string, string | null, [number, number], number, number, number]> = [
    ["dev-gerbode", "Gerbode Valley loop", [-122.523, 37.838], 900, 3 * day, 95],
    ["dev-tennessee", "Tennessee Valley to the beach", [-122.545, 37.845], 1200, 10 * day, 120],
    ["dev-muir", null, [-122.58, 37.895], 700, 24 * day, 70],
    ["dev-dipsea", "Dipsea with fog", [-122.6, 37.89], 1500, 45 * day, 160],
  ];
  const tracks = hikes.map(([hikeId, title, centre, r, ago, minutes], i) => {
    const start = new Date(now - ago);
    start.setHours(8 + i, 15, 0, 0);
    const fixes = walk(7 + i * 13, centre, r, start.getTime(), minutes);
    const text = fixes.map(line).join("");
    return {
      summary: { hikeId, source: "recorded", title, notes: null, trimStart: null, trimEnd: null, startedAt: fixes[0].t, stoppedAt: fixes[fixes.length - 1].t, fixes: fixes.length, bytes: text.length, recording: false, activity: "hike", route: null },
      text,
    };
  });
  return { tracks, userData: { data: {}, revision: 0, savedAt: null } };
}

function install() {
  const load = (): Store => {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) ?? "null");
      if (s?.tracks) return s;
    } catch {}
    return sample();
  };
  const db = load();
  const save = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify(db));
    } catch (e) {
      console.warn("dev phone: could not save the library", e);
    }
  };
  save();

  const fail = (code: string) => Object.assign(new Error(code), { code });
  const find = (id?: string | null) => db.tracks.find((t) => t.summary.hikeId === id);
  const listeners: Record<string, Array<(d: unknown) => void>> = { fix: [], nav: [] };
  const emit = (name: string, d: unknown) => listeners[name]?.forEach((fn) => fn(d));
  let rec: { hikeId: string; activity: string; timer: number; i: number } | null = null;
  const navState = () => ({ recording: !!rec, hikeId: rec?.hikeId ?? null, route: null, progressM: null, offM: null, offRoute: false, next: null, stats: null, activity: rec?.activity ?? "hike", voice: true, units: "imperial" });

  // A live walk: one fix a second along a 600 m loop by the Rodeo Lagoon.
  const liveLoop = walk(99, [-122.53, 37.832], 600, 0, 40);
  const tick = () => {
    if (!rec) return;
    const e = find(rec.hikeId)!;
    const f = { ...liveLoop[rec.i++ % liveLoop.length], t: Date.now() };
    const l = line(f);
    const start = e.text.length;
    e.text += l;
    e.summary.fixes = (e.summary.fixes as number) + 1;
    e.summary.bytes = e.text.length;
    save();
    emit("fix", { ...f, hikeId: rec.hikeId, fixes: e.summary.fixes, start, bytes: e.text.length, nav: null });
  };

  const summaryOf = (e: Entry) => ({ ...e.summary });
  const plugin = {
    async start(o: { hikeId: string; activity?: string }) {
      if (rec) throw fail("BUSY");
      const summary = { hikeId: o.hikeId, source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, startedAt: Date.now(), stoppedAt: null, fixes: 0, bytes: 0, recording: true, activity: o.activity ?? "hike", route: null };
      db.tracks.push({ summary, text: "" });
      rec = { hikeId: o.hikeId, activity: summary.activity, timer: window.setInterval(tick, 1000), i: 0 };
      save();
      return { hikeId: o.hikeId, path: "", batteryExempt: true };
    },
    async stop() {
      if (!rec) throw fail("NOT_RECORDING");
      clearInterval(rec.timer);
      const e = find(rec.hikeId)!;
      e.summary.recording = false;
      e.summary.stoppedAt = Date.now();
      rec = null;
      save();
      return { hikeId: e.summary.hikeId, startedAt: e.summary.startedAt, fixes: e.summary.fixes, bytes: e.text.length };
    },
    async status() {
      const e = rec && find(rec.hikeId);
      return { recording: !!rec, hikeId: rec?.hikeId ?? null, startedAt: e?.summary.startedAt ?? null, fixes: e?.summary.fixes ?? 0, bytes: e?.text.length ?? 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 1000, barometer: null, batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset, hikeId }: { byteOffset: number; hikeId?: string }) {
      const text = find(hikeId ?? rec?.hikeId)?.text ?? "";
      const chunk = text.slice(byteOffset);
      return { hikeId, text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    async addListener(name: string, fn: (d: unknown) => void) {
      (listeners[name] ??= []).push(fn);
      return { remove: async () => void (listeners[name] = listeners[name].filter((x) => x !== fn)) };
    },
    async setRoute() {
      if (!rec) throw fail("NOT_RECORDING");
      return navState();
    },
    async setActivity({ activity }: { activity: string }) {
      if (!rec) throw fail("NOT_RECORDING");
      rec.activity = activity;
      find(rec.hikeId)!.summary.activity = activity;
      return navState();
    },
    async setNavOptions() {
      return navState();
    },
    async navState() {
      return navState();
    },
    async routeLine() {
      return { route: null };
    },
    async addWaypoint() {
      throw fail("NO_FIX");
    },
    async removeWaypoint() {
      return { removed: false };
    },
    async takePhoto() {
      return { cancelled: true };
    },
    async readMarks() {
      return { marks: [] };
    },
    async readEvents() {
      return { events: [] };
    },
    async listTracks() {
      return { tracks: db.tracks.map(summaryOf).sort((a, b) => b.startedAt - a.startedAt), trash: [] };
    },
    async deleteTrack({ hikeId }: { hikeId: string }) {
      if (rec?.hikeId === hikeId) throw fail("BUSY");
      db.tracks = db.tracks.filter((t) => t.summary.hikeId !== hikeId);
      save();
      return { hikeId, deletedAt: Date.now(), purgeAt: Date.now() + 30 * 86_400_000 };
    },
    async restoreTrack({ hikeId }: { hikeId: string }) {
      throw fail(`NOT_FOUND ${hikeId}`);
    },
    async setTrackInfo({ hikeId, ...info }: { hikeId: string } & Record<string, unknown>) {
      const e = find(hikeId);
      if (!e) throw fail("NOT_FOUND");
      for (const [k, v] of Object.entries(info)) if (v !== undefined) e.summary[k] = v;
      e.summary.editedAt = Date.now();
      save();
      return summaryOf(e);
    },
    async importTrack() {
      return { cancelled: true, results: [] };
    },
    async listRoutes() {
      return { routes: [] };
    },
    async readRoute() {
      throw fail("NOT_FOUND");
    },
    async deleteRoute({ routeId }: { routeId: string }) {
      return { routeId };
    },
    async shareText({ text }: { text: string }) {
      console.log("dev phone: shareText", text);
      return { shared: true };
    },
    async getUserData() {
      return structuredClone(db.userData);
    },
    async setUserData({ data, expectRevision }: { data: unknown; expectRevision?: number }) {
      if (expectRevision != null && expectRevision !== db.userData.revision) throw fail("CONFLICT");
      db.userData = { data: structuredClone(data), revision: db.userData.revision + 1, savedAt: Date.now() };
      save();
      return structuredClone(db.userData);
    },
  };
  (globalThis as { __sbRecorderStandIn?: unknown }).__sbRecorderStandIn = plugin;
  console.log(`dev phone: stand-in on, ${db.tracks.length} hikes (?phone=0 to turn off, ?phone=reset for fresh samples)`);
}
