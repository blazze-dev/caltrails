#!/usr/bin/env node
// Headless gate for Phase 4 lane S: sharing a hike outward (PARITY row 48), the share sheet on the
// hike page and the summary, against lane R's Worker run locally.
//
//   node apps/caltrails/app/test/gate-4-share.mjs [--out <dir>] [--playwright <dir>] [--port 4631]
//
// The real built app with a stand-in recorder holding one test track, walked here along curated
// hike c-goga-gerbode-valley-loop-trail with two photos (app/test/fixtures/photo.jpg) and a
// waypoint (never the owner's tracks, never native/tracks), and the real NorCal pack through the
// page's own OPFS copy. The Worker runs under wrangler dev with R2 simulated (as recap/test does).
//
// 1. Every share sheet state (not set up, ready, making, done, failed, offline, already shared,
//    shared after a new trim, the delete confirm, and too large on a second test track, a 600 km
//    drive, which the phone gate cannot reach), the summary with Share and the hike page with
//    Share, at 360, 390 and 412 px in every look of looks.mjs (SB_LOOKS, all thirteen by default),
//    audited by audit.mjs: 7:1 text, no wrapped line of four words or fewer, no clipping, no
//    sideways scroll.
// 2. The uploaded hike.json's distance, moving time, climb and photo count equal the hike page's;
//    the link opens in a fresh browser with no app state; Copy, Share to apps and Open carry the
//    link; Cancel leaves nothing served; a failed upload deletes its id; Make a new link after a
//    trim replaces the old one; Delete link makes the recap 404; offline shows the offline state.
// 3. The review findings of 2026-11-29, one check each: a replaced link stays in pendingDeletes
//    while its delete fails and goes when the sheet next opens online; a link the phone could not
//    keep comes down; a double tap makes one link; the owner-data helpers blank the share secret;
//    closing mid-upload settles with nothing written or served; hike.json's `hike` holds only
//    id, name and park; a delete whose list write fails says so; Share to apps falls back to Copy;
//    a hike without facts sets no record; a failed read is retried. Then lane R's: an upload that
//    failed or was cancelled stays queued in pendingDeletes until its delete goes through.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

process.env.SB_LOOKS ??= "all";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const OUT = resolve(opt("--out", "/tmp/switchback-gate-4-share"));
const PLAYWRIGHT = opt("--playwright", process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
const PORT = Number(opt("--port", "4631"));
const WPORT = PORT + 170; // the Worker
const SITE = join(OUT, "app");
const SHOTS = join(OUT, "shots");
const PACK = join(APP, "pipeline/out/norcal");
const W = `http://127.0.0.1:${WPORT}`;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const HIKE = "c-goga-gerbode-valley-loop-trail";
const TEST_ID = "g4s-gerbode";
const TITLE = "Gerbode Valley, share test";
const OWNER = ["20261128-120158", "20261128-135940"];
if (OWNER.includes(TEST_ID)) throw new Error("the test hike must never be one of the owner's tracks");

rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
for (const need of [join(PACK, "norcal-search.json"), join(APP, "recap/dist/index.html"), join(APP, "worker/node_modules/wrangler/bin/wrangler.js")])
  if (!existsSync(need)) {
    console.error(`gate-4-share: ${need} is missing`);
    process.exit(2);
  }

const { LOOKS, applyLook, lookAudit } = await import("./looks.mjs");

let failed = 0;
const checks = [];
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  checks.push({ ok: !!ok, label, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};
const note = (s) => console.log(`note  ${s}`);
const numbers = {};
const plain = (s) => (s ?? "").replace(/ /g, " ").replace(/\s+/g, " ").trim();

// ---- the test hike's line, from the pack -----------------------------------------------------------
function decode(s) {
  const out = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let b;
    do {
      b = s.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < s.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}
const search = JSON.parse(readFileSync(join(PACK, "norcal-search.json"), "utf8"));
const entry = search.hikes.find((h) => h.id === HIKE);
const geometry = readFileSync(join(PACK, "norcal-geometry.jsonl"));
const line = JSON.parse(geometry.subarray(entry.detail[0], entry.detail[0] + entry.detail[1]).toString("utf8")).lines.flatMap(decode);
const R = 6371008.8;
const RAD = Math.PI / 180;
const hav = (a, b) => {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};
/** Points every 5.2 m along the line (a fix every 4 s at 1.3 m/s). */
const walkPoints = () => {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + hav(line[i - 1], line[i]));
  const pts = [];
  for (let d = 0, i = 1; d <= cum.at(-1); d += 5.2) {
    while (i < cum.length - 1 && cum[i] < d) i++;
    const f = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
    pts.push([line[i - 1][0] + f * (line[i][0] - line[i - 1][0]), line[i - 1][1] + f * (line[i][1] - line[i - 1][1])]);
  }
  return pts;
};

// ---- the app, the Worker, the browser ------------------------------------------------------------
execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "--config", join(APP, "vite.config.ts"), "--outDir", SITE, "--emptyOutDir", "--logLevel", "warn"], { cwd: APP, stdio: ["ignore", "ignore", "inherit"] });
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), SITE, String(PORT), PACK], { stdio: "ignore" });

const SECRET = randomBytes(24).toString("hex");
const envFile = join(OUT, "gate.env");
writeFileSync(envFile, `SHARE_SECRET="${SECRET}"\n`);
rmSync(join(OUT, "worker-state"), { recursive: true, force: true });
const wranglerLog = [];
const wrangler = spawn(
  process.execPath,
  [join(APP, "worker/node_modules/wrangler/bin/wrangler.js"), "dev", "--config", join(APP, "worker/wrangler.jsonc"), "--port", String(WPORT), "--ip", "127.0.0.1", "--persist-to", join(OUT, "worker-state"), "--env-file", envFile, "--show-interactive-dev-session=false"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
wrangler.stdout.on("data", (b) => wranglerLog.push(String(b)));
wrangler.stderr.on("data", (b) => wranglerLog.push(String(b)));
const stopAll = () => {
  server.kill();
  wrangler.kill();
  rmSync(envFile, { force: true });
};
process.on("exit", stopAll);
for (let i = 0; i < 120 && !wranglerLog.join("").includes("Ready on"); i++) await new Promise((r) => setTimeout(r, 500));
if (!check(wranglerLog.join("").includes("Ready on"), "the Worker runs locally under wrangler dev")) {
  console.log(wranglerLog.join("").slice(-1500));
  process.exit(1);
}

// Review 4: the phone gates' owner-data helpers write the user data to disk with the share secret blanked.
{
  const { blankSecret } = await import("../../native/phone/lib.mjs");
  const doc = { data: { share: { endpoint: "https://recap.example.dev", secret: "s3cret-from-the-gate" }, lists: [{ id: "saved" }] }, revision: 7, savedAt: 1 };
  const out = blankSecret(doc);
  const libSrc = readFileSync(join(APP, "native/phone/lib.mjs"), "utf8");
  const cdpSrc = readFileSync(join(HERE, "phone-cdp.mjs"), "utf8");
  check(
    !JSON.stringify(out).includes("s3cret-from-the-gate") && doc.data.share.secret === "s3cret-from-the-gate" && out.data.share.endpoint === doc.data.share.endpoint && out.revision === 7 && out.data.lists[0].id === "saved" &&
      /writeFileSync\(docFile, JSON\.stringify\(blankSecret\(doc\)/.test(libSrc) && /blankSecret\(userData\)/.test(cdpSrc),
    "review 4: guardOwnerData and snapshotOwner write the user data with the share secret blanked, the rest as it was",
  );
}

const { chromium } = await import(join(PLAYWRIGHT, "index.mjs"));
const PROFILE = join(OUT, "profile"); // kept between runs, so the pack is copied into OPFS once
const ctx = await chromium.launchPersistentContext(PROFILE, {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  timezoneId: "America/Los_Angeles",
});
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_ORIGIN });

// The stand-in recorder (recorder.ts and library.ts contracts), with marks, trim and shareText.
await ctx.addInitScript(() => {
  const listeners = { fix: [], nav: [] };
  const fail = (code, message) => Object.assign(new Error(message ?? code), { code });
  const lib = new Map();
  const trashed = new Map();
  let userData = { data: {}, revision: 0, savedAt: null };
  const shared = [];
  // Switches for the review checks: the next setUserData fails, reads of a track fail, shareText fails.
  const faults = { failNextSet: false, failReads: new Map(), brokenTracks: new Set(), shareFails: false };
  const line = (f) => JSON.stringify({ t: f.t, lat: f.lat, lon: f.lon, alt: f.alt ?? null, acc: f.acc ?? 5, spd: f.spd ?? 1.3, brg: f.brg ?? null, hPa: f.hPa ?? null }) + "\n";
  const navState = () => ({ recording: false, hikeId: null, route: null, progressM: null, offM: null, offRoute: false, next: null, stats: null, activity: "hike", voice: true, units: "imperial" });
  window.__stand = {
    addTrack(summary, fixes, marks = []) {
      const text = fixes.map(line).join("");
      lib.set(summary.hikeId, { summary: { source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, recording: false, fixes: fixes.length, bytes: text.length, ...summary }, text, marks });
    },
    shared: () => shared.slice(),
    setUserData: (data) => {
      userData = { data: structuredClone(data), revision: userData.revision + 1, savedAt: Date.now() };
    },
    userData: () => structuredClone(userData),
    faults,
  };
  // Android's WebView has no Web Share API; without it here too, Share to apps falls back to Copy as on the phone.
  try {
    delete Navigator.prototype.share;
  } catch {}
  window.__sbRecorderStandIn = {
    async start() {
      throw fail("DENIED");
    },
    async stop() {
      throw fail("NOT_RECORDING");
    },
    async status() {
      return { recording: false, hikeId: null, startedAt: null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 4000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset, hikeId }) {
      if (faults.brokenTracks.has(hikeId)) throw fail("READ_FAILED", "the track file could not be read");
      const left = faults.failReads.get(hikeId) ?? 0;
      if (left > 0) {
        faults.failReads.set(hikeId, left - 1);
        throw fail("READ_FAILED", "the track file could not be read");
      }
      const text = lib.get(hikeId)?.text ?? "";
      const chunk = text.slice(byteOffset);
      return { hikeId, text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    async addListener(name, fn) {
      listeners[name]?.push(fn);
      return { remove: async () => {} };
    },
    async navState() {
      return navState();
    },
    async routeLine() {
      return { route: null };
    },
    async readMarks({ hikeId }) {
      return { marks: structuredClone(lib.get(hikeId)?.marks ?? []) };
    },
    async readEvents() {
      return { events: [] };
    },
    async listTracks() {
      return { tracks: [...lib.values()].map((x) => ({ ...x.summary })).sort((a, b) => b.startedAt - a.startedAt), trash: [] };
    },
    async setTrackInfo(o) {
      const t = lib.get(o.hikeId);
      if (!t) throw fail("NOT_FOUND");
      for (const k of ["title", "notes", "trimStart", "trimEnd"]) if (k in o) t.summary[k] = o[k];
      t.summary.editedAt = Date.now();
      return { ...t.summary };
    },
    async restoreTrack({ hikeId }) {
      if (trashed.has(hikeId)) lib.set(hikeId, trashed.get(hikeId));
      return { ...lib.get(hikeId).summary };
    },
    async deleteTrack({ hikeId }) {
      trashed.set(hikeId, lib.get(hikeId));
      lib.delete(hikeId);
      return { hikeId, deletedAt: Date.now(), purgeAt: Date.now() + 30 * 864e5 };
    },
    async listRoutes() {
      return { routes: [] };
    },
    async importTrack() {
      return { cancelled: true, results: [] };
    },
    async shareText(o) {
      if (faults.shareFails) throw fail("UNAVAILABLE", "The share sheet did not open");
      shared.push(o);
      return { shared: true };
    },
    async getUserData() {
      return structuredClone(userData);
    },
    async setUserData({ data, expectRevision }) {
      if (faults.failNextSet) {
        faults.failNextSet = false;
        throw fail("WRITE_FAILED", "the user data could not be written");
      }
      if (expectRevision != null && expectRevision !== userData.revision) throw fail("CONFLICT");
      userData = { data: structuredClone(data), revision: userData.revision + 1, savedAt: Date.now() };
      return structuredClone(userData);
    },
  };
  // Photos on the phone are read through Capacitor's file server; here the gate serves them.
  window.Capacitor = { convertFileSrc: (p) => `${location.origin}/_capacitor_file_${p.replace(/^file:\/\//, "")}` };
});
const PHOTO = readFileSync(join(HERE, "fixtures/photo.jpg"));
const photoReads = [];
await ctx.route(`${APP_ORIGIN}/_capacitor_file_/**`, (route) => {
  photoReads.push(new URL(route.request().url()).pathname);
  route.fulfill({ status: 200, contentType: "image/jpeg", body: PHOTO });
});

// Uploads to the Worker pass through here: counted, and held when a state must stay on screen.
let hold = null;
const puts = [];
const deletes = [];
const blockDeletes = new Set(); // ids whose DELETE fails as if the phone were offline
await ctx.route(`${W}/api/**`, async (route) => {
  const req = route.request();
  const m = /\/api\/r\/([0-9a-f]{32})(?:\/(.*))?$/.exec(new URL(req.url()).pathname);
  if (req.method() === "DELETE" && m) {
    deletes.push(m[1]);
    if (blockDeletes.has(m[1])) return route.abort("internetdisconnected").catch(() => {});
  }
  if (req.method() !== "PUT" || !m?.[2]) return route.continue().catch(() => {});
  if (hold) {
    hold.seen++;
    if (hold.seen > hold.after) {
      const decision = await new Promise((r) => hold.queue.push(r));
      if (decision === "abort") return route.abort("failed").catch(() => {});
    }
  }
  // Sent on from here, so the gate knows which files the Worker took.
  try {
    const res = await route.fetch();
    puts.push({ id: m[1], path: m[2], status: res.status() });
    await route.fulfill({ response: res });
  } catch {
    await route.abort("failed").catch(() => {});
  }
});
const holdAfter = (after) => (hold = { after, seen: 0, queue: [] });
const release = (decision = "continue") => {
  const h = hold;
  hold = null;
  for (const r of h?.queue ?? []) r(decision);
};

const page = ctx.pages()[0] ?? (await ctx.newPage());
const logs = [];
page.on("console", (m) => m.text().startsWith("SB_") && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(`PAGEERROR ${e.message}`));
const live = (fn, ...a) => page.evaluate(([f, x]) => window.__sb.live[f](...x), [fn, a]);
const share = () => page.evaluate(() => window.__sbShare.state());
const userData = () => page.evaluate(() => window.__stand.userData().data);
const settle = async () => {
  await page.evaluate(async () => {
    await window.__sbYou?.idle();
    await window.__sbShare?.idle();
    await window.__sbYouMapsIdle?.();
  });
  await page.waitForTimeout(250);
};
const waitView = async (view, ms = 120_000) => {
  await page.waitForFunction((v) => window.__sbShare.state().view === v, view, { timeout: ms });
  await page.waitForTimeout(350); // the sheet's rise
  await settle();
};
const get = async (path) => {
  const res = await fetch(`${W}${path}`);
  return { status: res.status, text: res.status === 200 ? await res.text() : "" };
};

const t0Run = Date.now();
await page.goto(`${APP_ORIGIN}/`);
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 1_200_000 });
await page.waitForFunction(() => window.__sb.live && window.__sbYou, null, { timeout: 60_000 });
note(`the app and its pack are ready after ${Math.round((Date.now() - t0Run) / 1000)} s`);

// The test track: a Saturday morning on the Gerbode Valley loop, heights from the page's terrain.
const pts = walkPoints();
const { heights } = await live("terrainAt", pts);
const T0 = Date.UTC(2026, 10, 28, 17, 30, 0); // 9:30 AM in Los Angeles, the browser's zone
const fixes = pts.map((p, i) => {
  const e = heights[i] ?? 50;
  return { t: T0 + i * 4000, lon: +p[0].toFixed(7), lat: +p[1].toFixed(7), acc: 5, spd: 1.3, brg: null, alt: +(e + 32).toFixed(1), hPa: +(1013.25 * Math.pow(1 - e / 44330.77, 1 / 0.190263)).toFixed(3) };
});
const at = (f) => fixes[Math.floor(fixes.length * f)];
const markAt = (kind, n, f, file) => ({ kind, t: at(f).t, lat: at(f).lat, lon: at(f).lon, acc: 5, alt: null, name: `${kind === "photo" ? "Photo" : "Waypoint"} ${n}`, ...(file ? { file } : {}) });
const photoPath = (f) => `/storage/emulated/0/Android/data/com.reductivist.switchback/files/tracks/photos/${TEST_ID}/${new Date(at(f).t).toISOString().replace(/\D/g, "").slice(0, 14)}.jpg`;
const marks = [markAt("photo", 1, 1 / 3, photoPath(1 / 3)), markAt("waypoint", 1, 1 / 2), markAt("photo", 2, 2 / 3, photoPath(2 / 3))];
numbers.track = { id: TEST_ID, fixes: fixes.length, lengthM: Math.round(pts.length * 5.2), marks: marks.map((m) => m.name) };
await page.evaluate(([s, f, m]) => window.__stand.addTrack(s, f, m), [{ hikeId: TEST_ID, title: TITLE, startedAt: T0, stoppedAt: fixes.at(-1).t + 4000, activity: "hike", intervalMs: 4000 }, fixes, marks]);
note(`test track ${TEST_ID}: ${fixes.length} fixes along ${HIKE}, two photos and a waypoint`);

// ---- capture -------------------------------------------------------------------------------------
const WIDTHS = [
  [360, 780],
  [390, 844],
  [412, 915],
];
const results = [];
const shoot = async (name, look, w) => {
  const a = await lookAudit(page, look);
  const file = `${name}-${look}-${w}.png`;
  await page.screenshot({ path: join(SHOTS, file) });
  results.push({ state: name, scheme: look, width: w, ...a, file });
};
/** Every width and look; down the sheet's own scroll when it has one, else at `at` (a selector scrolled into view). */
async function capture(state, { at = null } = {}) {
  for (const [w, h] of WIDTHS)
    for (const look of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, look);
      await page.waitForTimeout(220);
      if (at) await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: "center" }), at);
      await settle();
      await shoot(state, look, w);
      for (let step = 1; step < 6; step++) {
        const moved = await page.evaluate(() => {
          const el = document.querySelector(".sheet-layer .sheet-body");
          if (!el || el.scrollHeight <= el.clientHeight + 1) return { moved: false };
          const before = el.scrollTop;
          el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, before + Math.floor(el.clientHeight * 0.85));
          return { moved: el.scrollTop > before + 1, end: el.scrollTop >= el.scrollHeight - el.clientHeight - 1 };
        });
        if (!moved.moved) break;
        await page.waitForTimeout(150);
        await shoot(moved.end ? `${state}-end` : `${state}-mid${step}`, look, w);
        if (moved.end) break;
      }
      await page.evaluate(() => {
        const el = document.querySelector(".sheet-layer .sheet-body");
        if (el) el.scrollTop = 0;
      });
    }
  await page.setViewportSize({ width: 412, height: 915 });
  await applyLook(page, "light");
}
const closeSheet = async () => {
  await page.evaluate(() => window.__sbShare.close());
  await page.waitForTimeout(400);
};
const openShareFromPage = async () => {
  await page.evaluate(() => document.querySelector(".you-share").scrollIntoView({ block: "center" }));
  await page.click(".you-share");
  await page.waitForFunction(() => window.__sbShare.state().open && window.__sbShare.state().view !== "loading", null, { timeout: 120_000 });
  await page.waitForTimeout(350);
  await settle();
};
const fault = (name, value) => page.evaluate(([n, v]) => {
  const f = window.__stand.faults;
  if (n === "failReads") f.failReads.set(v[0], v[1]);
  else if (n === "brokenTracks") f.brokenTracks.add(v);
  else f[n] = v;
}, [name, value]);
const logCount = (prefix) => logs.filter((l) => l.startsWith(prefix)).length;
const setShare = (share) => page.evaluate((s) => window.__stand.setUserData({ ...window.__stand.userData().data, share: s }), share);
const hikePage = () =>
  page.evaluate(() => {
    const dl = document.querySelector(".you-hike .you-stats[data-hike]");
    return dl && { hikeId: dl.dataset.hike, distanceM: Number(dl.dataset.distanceM), movingS: Number(dl.dataset.movingS), climbM: Number(dl.dataset.climbM) };
  });
const recapOf = async (url) => JSON.parse((await get(`${new URL(url).pathname}hike.json`)).text || "null");
const compare = async (label, url, expectPhotos) => {
  const hp = await hikePage();
  const h = await recapOf(url);
  const s = h?.stats;
  const ok =
    !!s &&
    Math.abs(s.distanceM - hp.distanceM) <= 0.05 &&
    Math.abs(Math.round(s.movingS) - hp.movingS) <= 1 &&
    Math.abs(s.climbM - hp.climbM) <= 0.05 &&
    h.photos.length === expectPhotos &&
    h.waypoints.length === 1;
  check(h && Object.keys(h.hike ?? {}).sort().join() === "id,name,park", `${label}: hike.json's hike holds only id, name and park (review 6)`, JSON.stringify(h?.hike));
  check(ok, `${label}: hike.json's distance, moving time, climb and photo count equal the hike page's`, s ? `${s.distanceM} m / ${hp.distanceM} m, ${Math.round(s.movingS)} s / ${hp.movingS} s, climb ${s.climbM} m / ${hp.climbM} m, ${h.photos.length} photos / ${expectPhotos}, ${h.waypoints.length} waypoint` : "no hike.json");
  return h;
};

try {
  // ---- the summary and the hike page, each with Share ------------------------------------------
  const sum = await live("openSummary", TEST_ID);
  check(sum.open && sum.share, "the summary of a test hike opens through the debug hook, with a Share button", JSON.stringify(sum));
  await settle();
  await capture("summary-share", { at: ".you-sum-actions" });
  await page.click(".you-sum-share");
  await page.waitForFunction(() => window.__sbShare.state().open && window.__sbShare.state().view !== "loading", null, { timeout: 120_000 });
  check((await share()).view === "setup" && (await share()).hikeId === TEST_ID, "Share on the summary opens the share sheet for that hike");
  await closeSheet();

  const hp0 = await live("openHikePage", TEST_ID);
  check(hp0.open && hp0.pins === 3, "the hike page draws the two photos and the waypoint as pins", JSON.stringify(hp0));
  check(await page.evaluate(() => !!document.querySelector(".you-actions .you-share")), "the hike page has a Share button");
  await capture("hike-share", { at: ".you-actions" });

  // ---- not set up ---------------------------------------------------------------------------------
  await openShareFromPage();
  check((await share()).view === "setup", "no share key in the user data: the not set up state");
  await capture("share-setup");

  // ---- failed: a wrong key ------------------------------------------------------------------------
  await setShare({ endpoint: W, secret: "wrong-" + SECRET.slice(6) });
  await page.click(".share-check");
  await waitView("ready");
  const ready = await share();
  numbers.ready = ready.facts;
  const readyText = await page.evaluate(() => ({ photos: document.querySelector(".share-photos")?.textContent, waypoints: document.querySelector(".share-waypoints")?.textContent, distance: document.querySelector(".share-distance")?.textContent, span: document.querySelector(".share-span")?.textContent }));
  const pageDistance = await page.evaluate(() => document.querySelector(".you-hike .you-stats dd")?.textContent);
  check(readyText.photos === "2" && readyText.waypoints === "1" && plain(readyText.distance) === plain(pageDistance) && /^9:30\sAM to /.test(plain(readyText.span)), "ready: two photos, one waypoint, the hike page's distance and the time span", JSON.stringify(readyText));
  await page.click(".share-make");
  await waitView("failed", 300_000);
  const bad = await share();
  const badId = /"id":"([0-9a-f]{32})"/.exec(logs.filter((l) => l.startsWith("SB_SHARE_FAILED")).at(-1) ?? "")?.[1] ?? null;
  await settle();
  check(/share key on this phone does not match/.test(bad.reason ?? ""), "a wrong key: the failed state says so in plain words", bad.reason);
  check(!!badId && deletes.includes(badId), "the failed upload's id is deleted from the server", `id ${badId}, deletes ${deletes.filter((d) => d === badId).length}`);
  await capture("share-failed");

  // ---- offline ------------------------------------------------------------------------------------
  await setShare({ endpoint: W, secret: SECRET });
  await closeSheet();
  await ctx.setOffline(true);
  await openShareFromPage();
  check((await share()).view === "offline", "offline: the offline state", (await share()).view);
  await capture("share-offline");
  await ctx.setOffline(false);
  await page.click(".share-retry");
  await waitView("ready");
  check(true, "back online, Try again shows the ready state");
  await capture("share-ready");

  // ---- Cancel leaves nothing served ------------------------------------------------------------------
  holdAfter(8);
  await page.click(".share-make");
  await page.waitForFunction(() => window.__sbShare.state().current === "upload", null, { timeout: 300_000 });
  await page.waitForFunction(() => (window.__sbShare.state().steps?.upload?.done ?? 0) >= 4, null, { timeout: 60_000 });
  const cancelId = puts.at(-1)?.id;
  // The cancelled upload's own delete fails, as if the phone went offline: the id must stay queued.
  blockDeletes.add(cancelId);
  await page.click(".share-cancel");
  release("abort");
  await waitView("ready", 60_000);
  await page.evaluate(() => window.__sbShare.idle());
  const queued = (await userData()).pendingDeletes ?? [];
  check(!!cancelId && queued.includes(cancelId), "a cancelled upload whose delete fails stays queued in pendingDeletes", JSON.stringify(queued));
  blockDeletes.delete(cancelId);
  await closeSheet();
  await openShareFromPage();
  await page.evaluate(() => window.__sbShare.idle());
  const cleared = (await userData()).pendingDeletes ?? [];
  check(!cleared.includes(cancelId), "opened again online, the queued id is deleted and leaves pendingDeletes", JSON.stringify(cleared));
  const stored = puts.filter((p) => p.id === cancelId && p.status >= 200 && p.status < 300).map((p) => p.path);
  // Proof that nothing of the cancelled recap is left: mark it done by hand, then ask for what it sent.
  const markDone = await fetch(`${W}/api/r/${cancelId}/done`, { method: "PUT", headers: { Authorization: `Bearer ${SECRET}` }, body: "" });
  const left = [];
  for (const p of stored.slice(0, 12)) if ((await get(`/r/${cancelId}/${p}`)).status !== 404) left.push(p);
  await fetch(`${W}/api/r/${cancelId}`, { method: "DELETE", headers: { Authorization: `Bearer ${SECRET}` } });
  check(!!cancelId && stored.length >= 4 && markDone.ok && left.length === 0 && deletes.includes(cancelId) && (await get(`/r/${cancelId}/`)).status === 404, "Cancel stops the upload and deletes what reached the server: nothing is served", `id ${cancelId}, ${stored.length} files had landed, ${left.length} left after the delete`);

  // ---- review 5: the sheet closed mid-upload; settled() waits until it has stopped -------------------
  holdAfter(6);
  await page.click(".share-make");
  await page.waitForFunction(() => window.__sbShare.state().current === "upload", null, { timeout: 300_000 });
  await page.waitForFunction(() => (window.__sbShare.state().steps?.upload?.done ?? 0) >= 4, null, { timeout: 60_000 });
  const closeId = puts.at(-1)?.id;
  await page.evaluate(() => window.__sbShare.close());
  release("abort");
  await page.evaluate(() => window.__sbShare.settled());
  check(
    !!closeId && !(await share()).open && !(await userData()).shares?.[TEST_ID] && deletes.includes(closeId) && (await get(`/r/${closeId}/`)).status === 404,
    "review 5: closing the sheet mid-upload stops it; once settled, no record is written and nothing serves",
    `id ${closeId}`,
  );
  await openShareFromPage();

  // ---- review 2: the link is made but the phone cannot keep it --------------------------------------------
  const recBefore = logCount("SB_SHARE_RECORD_ERROR");
  await fault("failNextSet", true);
  await page.click(".share-make");
  await waitView("failed", 300_000);
  const unkept = await share();
  const unkeptId = /"id":"([0-9a-f]{32})"/.exec(logs.filter((l) => l.startsWith("SB_SHARE_RECORD_ERROR")).at(-1) ?? "")?.[1] ?? null;
  check(
    logCount("SB_SHARE_RECORD_ERROR") === recBefore + 1 && /could not save the link, so it was taken down/.test(unkept.reason ?? "") && !!unkeptId && (await get(`/r/${unkeptId}/`)).status === 404 && !(await userData()).shares?.[TEST_ID],
    "review 2: a link the phone could not keep is taken down again, and the sheet says so",
    unkept.reason,
  );
  await closeSheet();
  await openShareFromPage();

  // ---- making, held mid-upload; then done --------------------------------------------------------------
  holdAfter(24);
  const putsBefore = puts.length;
  const madeBefore = logCount("SB_SHARE_MADE");
  // Review 3: a double tap starts one link.
  await page.evaluate(() => {
    const b = document.querySelector(".share-make");
    b.click();
    b.click();
  });
  await page.waitForFunction(() => window.__sbShare.state().current === "upload", null, { timeout: 300_000 });
  await page.waitForFunction(() => (window.__sbShare.state().steps?.upload?.done ?? 0) >= 20, null, { timeout: 60_000 });
  await page.waitForTimeout(400);
  const making = await share();
  numbers.making = making.steps;
  check(["track", "photos", "tiles", "preview"].every((s) => making.steps[s]) && making.steps.photos.total === 2 && making.steps.tiles.total > 50, "making: a line per step, two photos and the tile count", JSON.stringify(making.steps));
  await capture("share-making");
  release();
  await waitView("done", 300_000);
  const done = await share();
  const url = done.link;
  check(new Set(puts.slice(putsBefore).map((p) => p.id)).size === 1 && logCount("SB_SHARE_MADE") === madeBefore + 1, "review 3: a double tap on Make link makes one link", `${new Set(puts.slice(putsBefore).map((p) => p.id)).size} ids uploaded`);
  numbers.link = { url, files: done.record.files, bytes: done.record.bytes };
  check(url?.startsWith(`${W}/r/`) && (await userData()).shares?.[TEST_ID]?.id === done.record.id, "done: the link is kept in the user data as shares[hikeId]", url);
  const h1 = await compare("first link", url, 2);
  check(h1?.title === TITLE && h1?.hike?.id === HIKE, "hike.json carries the hike's title and its You did match", `${h1?.title}; ${h1?.hike?.id}`);
  check(photoReads.length >= 2, "the photos were read through Capacitor's file path", `${photoReads.length} reads`);
  await capture("share-done");
  // Copy, Share to apps, Open.
  await page.click(".share-copy");
  await page.waitForFunction(() => document.querySelector(".share-copy")?.dataset.copied === "true", null, { timeout: 5000 }).catch(() => {});
  const clip = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => `error ${e.message}`);
  check(clip === url, "Copy link puts the link on the clipboard", clip);
  await page.click(".share-apps");
  await page.waitForTimeout(300);
  const sent = await page.evaluate(() => window.__stand.shared());
  check(sent.at(-1)?.text === url && sent.at(-1)?.title === TITLE, "Share to apps hands the link and the title to Android's share sheet (shareText)", JSON.stringify(sent.at(-1)));
  check((await page.evaluate(() => document.querySelector(".share-open")?.getAttribute("href"))) === url, "Open is a link to the recap");
  // Review 9: when Android's share sheet does not open, the link is copied instead.
  await fault("shareFails", true);
  await page.evaluate(() => navigator.clipboard.writeText("cleared by the gate"));
  await page.click(".share-apps");
  await page.waitForFunction(() => document.querySelector(".share-copy")?.dataset.copied, null, { timeout: 5000 }).catch(() => {});
  const clip2 = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => `error ${e.message}`);
  await fault("shareFails", false);
  check(clip2 === url, "review 9: when Android's share sheet fails, Share to apps copies the link instead", clip2);
  // A fresh browser that never had the app.
  {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const fresh = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const p = await fresh.newPage();
    const res = await p.goto(url);
    await p.waitForFunction(() => ["ready", "missing", "error"].includes(document.getElementById("app")?.dataset.state), null, { timeout: 90_000 }).catch(() => {});
    await p.waitForTimeout(1500);
    const seen = await p.evaluate((t) => ({ state: document.getElementById("app")?.dataset.state, title: document.title, named: document.body.innerText.includes(t), origin: location.origin }), TITLE);
    await p.screenshot({ path: join(SHOTS, "recap-fresh-390.png") });
    await browser.close();
    check(res?.status() === 200 && seen.state === "ready" && seen.named, "the link opens in a fresh browser with no app state, the hike's title on the page", JSON.stringify(seen));
  }

  // ---- already shared -------------------------------------------------------------------------------
  await closeSheet();
  await openShareFromPage();
  const sh = await share();
  check(sh.view === "shared" && sh.link === url && sh.trimChanged === false, "opened again: the link already made, with Delete link", JSON.stringify({ view: sh.view, trimChanged: sh.trimChanged }));
  check(await page.evaluate(() => document.querySelector(".share-og")?.naturalWidth === 1200), "its preview card loads from the server");
  await capture("share-shared");

  // ---- a new trim, then a new link ----------------------------------------------------------------------
  await closeSheet();
  const before = (await hikePage()).distanceM;
  await page.evaluate(() => document.querySelector(".you-trim").scrollIntoView({ block: "center" }));
  await page.click(".you-trim");
  await page.waitForSelector(".you-r-start");
  const startIdx = Math.floor(fixes.length * 0.1);
  await page.evaluate((i) => {
    const r = document.querySelector(".you-r-start");
    r.value = String(i);
    r.dispatchEvent(new Event("input", { bubbles: true }));
  }, startIdx);
  await page.waitForTimeout(200);
  await page.click(".you-sheet .you-save");
  await page.waitForFunction((t) => window.__sbYou.state().view === "hike" && document.querySelector(".you-hike .you-stats[data-hike]") && Number(document.querySelector(".you-hike .you-stats").dataset.distanceM) < t, before, { timeout: 120_000 });
  await settle();
  // From the summary this time, where the sheet reads the track itself (no hike page behind it).
  const sum2 = await live("openSummary", TEST_ID);
  await page.click(".you-sum-share");
  await waitView("shared");
  const st = await share();
  check(sum2.open && st.view === "shared" && st.trimChanged === true, "after a new trim: the old link, and a way to make a new one", JSON.stringify({ view: st.view, trimChanged: st.trimChanged }));
  await capture("share-shared-trimmed");
  // Review 11: the first read of the track fails; Try again must read it again.
  // Review 1: the old link's delete fails as if offline; it must stay listed in pendingDeletes.
  const oldId = done.record.id;
  blockDeletes.add(oldId);
  await fault("failReads", [TEST_ID, 1]);
  await page.click(".share-new");
  await waitView("failed", 120_000);
  const readFail = await share();
  await page.click(".share-retry");
  await waitView("done", 300_000);
  check(readFail.view === "failed", "review 11: a failed read shows failed, and Try again reads the track again and makes the link", readFail.reason);
  await page.evaluate(() => window.__sbShare.idle());
  const url2 = (await share()).link;
  const ud2 = await userData();
  const rec2 = ud2.shares?.[TEST_ID];
  check(url2 && url2 !== url && rec2?.url === url2 && rec2.trimStart === fixes[startIdx].t, "Make a new link replaces the record with the trimmed one", `${url2}; trimStart ${rec2?.trimStart}`);
  check(
    (ud2.pendingDeletes ?? []).includes(oldId) && (await get(new URL(url).pathname)).status === 200,
    "review 1: while the old link's delete fails it stays listed in pendingDeletes (and still serves)",
    JSON.stringify(ud2.pendingDeletes),
  );
  blockDeletes.delete(oldId);
  await closeSheet();
  await live("openHikePage", TEST_ID);
  await openShareFromPage();
  await page.evaluate(() => window.__sbShare.idle());
  const ud3 = await userData();
  check(
    !(ud3.pendingDeletes ?? []).length && (await get(new URL(url).pathname)).status === 404 && (await get(new URL(url2).pathname)).status === 200 && ud3.shares?.[TEST_ID]?.url === url2,
    "review 1: the sheet opened online deletes it, then drops it from pendingDeletes; the new link serves",
    `old ${(await get(new URL(url).pathname)).status}, new ${(await get(new URL(url2).pathname)).status}, pending ${JSON.stringify(ud3.pendingDeletes ?? [])}`,
  );
  await compare("trimmed link", url2, 2);

  // ---- Delete link ---------------------------------------------------------------------------------------
  await closeSheet();
  await openShareFromPage();
  await page.click(".share-delete");
  await waitView("confirm");
  await capture("share-confirm");
  // Review 8: the server delete goes through but the list write fails; the sheet says what is true.
  await fault("failNextSet", true);
  await page.click(".share-delete-yes");
  await waitView("failed", 120_000);
  const half = await share();
  check(
    half.reason === "The link is down, but this phone could not take it off its list." && (await get(new URL(url2).pathname)).status === 404 && (await userData()).shares?.[TEST_ID]?.url === url2,
    "review 8: a delete whose list write fails says the link is down and the list still names it",
    half.reason,
  );
  await page.click(".share-retry");
  await waitView("ready", 120_000);
  const gone = await get(new URL(url2).pathname);
  check(gone.status === 404 && !(await userData()).shares?.[TEST_ID], "Delete link: the recap is 404 and the record is gone (after Try again)", `${gone.status}`);
  await closeSheet();

  // ---- too large: a 600 km drive north through the Valley, refused before anything is built ----------
  {
    const BIG = "g4s-toolarge";
    const T1 = Date.UTC(2026, 10, 29, 16, 0, 0);
    const big = [];
    for (let i = 0, lat = 36.2; lat <= 41.6; i++, lat += 0.0011)
      big.push({ t: T1 + i * 5000, lat: +lat.toFixed(6), lon: +(-121.5 + 0.02 * Math.sin(lat * 40)).toFixed(6), acc: 5, spd: 24.5, brg: 0, alt: null, hPa: null });
    await page.evaluate(([s, f]) => window.__stand.addTrack(s, f, []), [{ hikeId: BIG, title: "Valley drive, share test", startedAt: T1, stoppedAt: big.at(-1).t + 5000, activity: "ride", intervalMs: 5000 }, big]);
    // The You tab reads the track list again each time it shows.
    await page.evaluate(() => (window.__sb.frame.show("explore"), window.__sb.frame.show("you")));
    await page.waitForFunction((id) => window.__sbYou.state().hikes.some((h) => h.hikeId === id), BIG, { timeout: 60_000 });
    const before = puts.length;
    const made = logs.filter((l) => l.startsWith("SB_SHARE_MADE")).length;
    const opened = await live("openHikePage", BIG);
    check(opened.open, "the 600 km test track opens on its hike page", `${big.length} fixes`);
    await openShareFromPage();
    const tl = await share();
    const text = await page.evaluate(() => document.querySelector(".share-reason")?.textContent);
    check(tl.view === "toolarge" && text === "This hike covers too much ground to share as one recap.", "a hike too large for one recap: the too large state, said plainly, before any build", text);
    check(puts.length === before && logs.filter((l) => l.startsWith("SB_SHARE_MADE")).length === made && !(await page.evaluate(() => document.querySelector(".share-retry"))), "too large: nothing uploaded, no Try again, Trim and Back offered", `${puts.length - before} uploads`);
    await capture("share-toolarge");
    await page.click(".share-back");
    await page.waitForTimeout(400);
    check(!(await share()).open, "Back closes the sheet onto the hike page");
  }

  // ---- review 10: a hike whose facts cannot be read sets no record ---------------------------------------
  {
    const BROKEN = "g4s-unread";
    const Tb = T0 - 7 * 864e5;
    await page.evaluate(([s, f]) => window.__stand.addTrack(s, f, []), [{ hikeId: BROKEN, title: "Unreadable walk, share test", startedAt: Tb, stoppedAt: Tb + 3_600_000, activity: "walk", intervalMs: 4000 }, fixes.slice(0, 60).map((f, i) => ({ ...f, t: Tb + i * 4000 }))]);
    await fault("brokenTracks", BROKEN);
    await page.evaluate(() => (window.__sb.frame.show("explore"), window.__sb.frame.show("you")));
    await page.waitForFunction((id) => window.__sbYou.state().hikes.some((h) => h.hikeId === id), BROKEN, { timeout: 60_000 });
    await page.evaluate(() => window.__sbYou.idle());
    const sum3 = await live("openSummary", TEST_ID);
    const recs = await page.evaluate(() => [...document.querySelectorAll('.you-summary:not([hidden]) .you-earned-item[data-kind="record"]')].map((e) => e.textContent.trim()));
    const facts = await page.evaluate((id) => window.__sbYou.state().hikes.find((h) => h.hikeId === id)?.facts ?? null, BROKEN);
    check(sum3.open && facts === null && recs.length === 0, "review 10: an earlier hike whose facts cannot be read sets no record, so nothing reads up from 0", JSON.stringify(recs));
  }

  // ---- deleting a hike takes its link down; Undo keeps it ---------------------------------------------
  {
    await page.evaluate(() => (window.__sb.frame.show("explore"), window.__sb.frame.show("you")));
    await live("openHikePage", TEST_ID);
    await openShareFromPage();
    if ((await share()).view === "ready") await page.click(".share-make");
    await page.waitForFunction(() => ["done", "shared"].includes(window.__sbShare.state().view), null, { timeout: 300_000 });
    const link = (await userData()).shares?.[TEST_ID];
    const served = async () => (await get(new URL(link.url).pathname)).status;
    await closeSheet();
    await page.click(".you-delete");
    await page.getByRole("button", { name: "Undo" }).click();
    await page.waitForTimeout(12_000);
    check((await served()) === 200 && (await userData()).shares?.[TEST_ID]?.id === link.id && !(await userData()).pendingDeletes?.includes(link.id), "delete then Undo: the link stays listed and served");
    await live("openHikePage", TEST_ID);
    await page.click(".you-delete");
    await page.waitForTimeout(13_000);
    const after = await userData();
    check((await served()) === 404 && !after.shares?.[TEST_ID] && !after.pendingDeletes?.includes(link.id), "delete a shared hike: its link is 404 and off the list", `${await served()}`);
  }
} catch (err) {
  check(false, "the gate ran to the end", String(err?.stack ?? err).split("\n").slice(0, 4).join(" | "));
  await page.screenshot({ path: join(OUT, "error.png") }).catch(() => {});
} finally {
  release("abort");
}

await ctx.close();

// ---- the audit -------------------------------------------------------------------------------------
const badCaps = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const states = [...new Set(results.map((r) => r.state))];
const lowest = Object.fromEntries([...new Set(results.map((r) => r.scheme))].map((l) => [l, Math.min(...results.filter((r) => r.scheme === l).map((r) => r.min))]));
const worst = Object.entries(lowest).sort((a, b) => a[1] - b[1])[0] ?? ["none", 0];
numbers.audit = { captures: results.length, states: states.length, lowest, colourPairs: results.reduce((a, r) => a + r.checked, 0), wraps: results.reduce((a, r) => a + r.wraps.length, 0), clipped: results.reduce((a, r) => a + r.clipped.length, 0), overflow: results.filter((r) => r.overflowX).length };
check(results.length > 0 && !badCaps.length, `audit: ${states.length} states, ${results.length} captures at 360, 390 and 412 px in ${LOOKS.length} looks`, `lowest contrast ${Number(worst[1]).toFixed(2)}:1 (${worst[0]}); ${numbers.audit.wraps} short wraps, ${numbers.audit.clipped} clipped, ${numbers.audit.overflow} sideways scrolls; ${numbers.audit.colourPairs} colour pairs`);
for (const r of badCaps.slice(0, 16)) console.log(`      ${r.file}: ${JSON.stringify({ fails: r.fails.slice(0, 2), wraps: r.wraps.slice(0, 2), clipped: r.clipped.slice(0, 2), overflowX: r.overflowX })}`);
// Expected on purpose: one RECORD_ERROR (review 2) and the unreadable track's FACTS_ERROR (review 10).
const errors = logs.filter((l) => /PAGEERROR|SB_SHARE_(ERROR|LOAD_ERROR|READ_ERROR)|SB_YOU_.*_ERROR/.test(l) && !l.includes("g4s-unread"));
check(!errors.length, "no page errors", errors.slice(0, 3).join(" | "));
writeFileSync(join(OUT, "gate-4-share.json"), JSON.stringify({ numbers, checks, results: results.map(({ fails, wraps, clipped, ...r }) => ({ ...r, fails: fails.slice(0, 5), wraps: wraps.slice(0, 5), clipped: clipped.slice(0, 5) })), logs: logs.slice(0, 300) }, null, 2));
console.log(`note  lowest contrast by look: ${Object.entries(lowest).map(([k, v]) => `${k} ${Number(v).toFixed(2)}`).join(", ")}`);
console.log(`screenshots: ${SHOTS}`);
console.log(failed ? `gate 4 share: ${failed} FAILED` : "gate 4 share: pass");
stopAll();
process.exit(failed ? 1 : 0);
