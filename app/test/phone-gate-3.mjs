// Phase 3 phone gate, run by the overseer in the phase's batched phone session:
//
//   node app/test/phone-gate-3.mjs <out dir> --hike <curated hike id> [--source 20261128-120158] [--speed 10] [--from follow]
//
// 1. Parity: Kotlin terrain heights against the page's at 40 points of the owner's track, then
//    the Kotlin stats against the page's hike-page stats over that whole track (decision 9).
// 2. Smoke gate (PLAN.md phase table): the owner's track, read only, replayed through the
//    plugin's debug replay with a wrong turn injected 150 m off at right angles. The page is sent
//    to the background over the wrong turn, so the alert has to come from the service. Pass:
//    no gap over 30 s that the recording itself lacks (the replay keeps its spacing), distance
//    within 3% of track-report.mjs on the replayed file, the off-route alert within 60 m of the
//    turn, written while the app was away, and spoken.
// 3. A curated hike followed by replay, page in front: every live state in light and dark
//    (junction ahead, off route, activity and nearby sheets, waypoint, photo, way back), the
//    camera opened and left without a tap, the recording notification cropped from the shade,
//    the hike page with its pins, then the idle states.
//
// Test hikes go to the trash through the plugin at the end, pass or fail; the owner's two tracks
// are hashed before and after; the owner's user data and settings mirror are saved first and put
// back (native/phone/lib.mjs guardOwnerData). Every input to the phone goes through requireFocus:
// CalTrails or the picker must have focus. Other apps get no input, ever.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { phoneSession, sleep } from "./phone-cdp.mjs";
import {
  OWNER_TRACKS,
  REMOTE_FILES,
  adb as adbLib,
  bringAppToFront,
  currentFocus,
  dumpUi,
  guardOwnerData,
  parseLines,
  requireFocus,
  sha256OnPhone,
} from "../../native/phone/lib.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP = resolve(HERE, "..", "..");
const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const outArg = argv[0] && !argv[0].startsWith("--") ? argv[0] : null;
if (!outArg || !opt("--hike")) {
  console.error("usage: phone-gate-3.mjs <out dir> --hike <curated hike id> [--source 20261128-120158] [--speed 10] [--from follow]");
  process.exit(2);
}
const SOURCE = opt("--source", OWNER_TRACKS[0]);
const HIKE = opt("--hike");
const SPEED = Number(opt("--speed", "10"));
const TRACKS = `${REMOTE_FILES}/tracks`;
// --from follow reruns only section 3 and the idle states, after parity and smoke passed on the
// same build in an earlier run of the same session.
const FROM = opt("--from", "parity");

const session = phoneSession(outArg, "phone-gate-3", { radios: false }); // gate 3 never switches radios
const { OUT, result, save } = session;
const appInFront = async () => {
  for (let i = 0; i < 20; i++) {
    if (/com\.reductivist\.switchback\//.test(currentFocus())) return true;
    await sleep(500);
  }
  return false;
};
const shot = async (name) => {
  // Only CalTrails is ever captured: a call screen or the camera that came up instead is not.
  if (!(await appInFront())) {
    check(false, `capture ${name}: CalTrails was not in front, nothing captured`, currentFocus());
    return false;
  }
  session.shot(name);
  return true;
};
const checks = (result.checks = []);
const check = (ok, what, detail = "") => {
  checks.push({ ok: Boolean(ok), what, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
  save();
  return Boolean(ok);
};
const note = (msg) => console.log(`note  ${msg}`);

const R = 6371008.8;
const hav = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};
const cat = (path) => execFileSync("adb", ["exec-out", `cat '${path.replace(/'/g, "'\\''")}'`], { encoding: "utf8", maxBuffer: 1 << 28 });
const exists = (path) => spawnSync("adb", ["shell", `test -f '${path}' && echo yes`], { encoding: "utf8" }).stdout.trim() === "yes";
const stampId = (tag) => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${tag}`;
};
const night = (on) => {
  adbLib("shell", "cmd", "uimode", "night", on ? "yes" : "no");
  return sleep(1800);
};

// ---- owner safety --------------------------------------------------------------------------------
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${TRACKS}/${id}.jsonl`, `${TRACKS}/${id}.meta.json`]);
const hashOwner = () => Object.fromEntries(ownerFiles.map((f) => [f, exists(f) ? sha256OnPhone(f) : null]));
const ownerBefore = hashOwner();
result.ownerHashesBefore = ownerBefore;
check(Object.values(ownerBefore).every(Boolean), "the owner's two tracks and their meta files are on the phone", Object.keys(ownerBefore).length + " files hashed");

await session.launch();
let cdp = await session.connect();
await cdp.until("window.__sb && window.__sb.packs && window.__sb.packs.state.phase === 'ready' && window.__sb.live", 600_000);
const guard = await guardOwnerData(join(OUT, "owner"), "gate 3");
const testHikes = [];
guard.onCleanup(async (p) => {
  // Any test hike still outside the trash goes there through the plugin, never rm (HANDOFF).
  const list = await p.plugin("listTracks");
  const live = list.ok ? list.value.tracks.map((t) => t.hikeId) : [];
  for (const id of testHikes) {
    if (!live.includes(id)) continue;
    const st = await p.plugin("status");
    if (st.ok && st.value.recording && st.value.hikeId === id) await p.plugin("stop");
    const del = await p.plugin("deleteTrack", { hikeId: id });
    note(`cleanup: ${id} to the trash: ${del.ok ? "done" : `${del.code} ${del.message}`}`);
  }
});

const js = (expr, ms) => cdp.evaluate(expr, ms);
const live = (call, ms) => js(`(async () => window.__sb.live.${call})()`, ms);
const rec = (method, options = {}, ms) =>
  js(`(async () => { try { return { ok: true, value: await Capacitor.Plugins.Recorder.${method}(${JSON.stringify(options)}) }; } catch (e) { return { ok: false, code: e.code ?? null, message: e.message ?? String(e) }; } })()`, ms);
const must = (r, what) => {
  if (!r.ok) throw new Error(`${what}: ${r.code} ${r.message}`);
  return r.value;
};
const units = (await js("(() => { try { return JSON.parse(localStorage.getItem('sb.settings.v1') || '{}').units || 'imperial'; } catch { return 'imperial'; } })()")) || "imperial";
const audits = (result.audits = []);
const auditNow = async (label) => {
  // The headless gates measure in the Mac's fonts; this measures in the phone's WebView and
  // Roboto at the phone's own width (design board, Wichary seat R1).
  const a = await js(`(${audit.toString()})()`);
  audits.push({ state: label, min: a.min, fails: a.fails, wraps: a.wraps, overflowX: a.overflowX, clipped: a.clipped, checked: a.checked });
  if (a.fails.length || a.wraps.length || a.overflowX) note(`audit ${label}: min ${a.min}, ${a.fails.length} under 7:1, ${a.wraps.length} short wraps, overflow ${a.overflowX}`);
};
const shots = async (name, prepare) => {
  // A pair: light then dark, the page redrawn in each. The session started in light.
  for (const scheme of ["light", "dark"]) {
    await night(scheme === "dark");
    if (prepare) await prepare(scheme);
    await sleep(700);
    if (!(await shot(`3-${name}-${scheme}`))) continue;
    await auditNow(`${name}-${scheme}`).catch((e) => {
      audits.push({ state: `${name}-${scheme}`, min: 0, fails: [{ error: e.message }], wraps: [], overflowX: false, clipped: [], checked: 0 });
      note(`audit ${name}-${scheme} failed: ${e.message}`);
    });
  }
  await night(false);
};
const bgOf = () => js("getComputedStyle(document.body).backgroundColor");

try {
  // ---- theme follows the phone -------------------------------------------------------------------
  await night(false);
  const lightBg = await bgOf();
  await night(true);
  const darkBg = await bgOf();
  await night(false);
  if (!check(lightBg !== darkBg, "the app follows the phone's light and dark mode, so light and dark shots differ", `${lightBg} / ${darkBg}`)) throw new Error("theme setting is not the phone's; shots would be wrong");

  if (FROM !== "follow") {
  // ---- 1. parity -----------------------------------------------------------------------------------
  const sourceText = cat(`${TRACKS}/${SOURCE}.jsonl`);
  writeFileSync(join(OUT, `${SOURCE}.jsonl`), sourceText);
  const sourceFixes = parseLines(sourceText);
  const good = sourceFixes.filter((f) => typeof f.acc === "number" && f.acc <= 30);
  const points = Array.from({ length: 40 }, (_, i) => good[Math.floor((i * (good.length - 1)) / 39)]).map((f) => [f.lon, f.lat]);
  const kt = must(await rec("terrainAt", { points }, 120_000), "terrainAt");
  const pt = (await live(`terrainAt(${JSON.stringify(points)})`, 120_000))?.heights ?? [];
  const diffs = points.map((_, i) => (kt.heights[i] == null || pt[i] == null ? (kt.heights[i] == pt[i] ? 0 : Infinity) : Math.abs(kt.heights[i] - pt[i])));
  result.terrainParity = { file: kt.file, kotlin: kt.heights, page: pt, maxDiffM: Math.max(...diffs) };
  check(Math.max(...diffs) <= 0.01 && kt.heights.filter((h) => h != null).length >= 36, "Kotlin terrain heights equal the page's at 40 points of the owner's track", `max difference ${Math.max(...diffs).toFixed(4)} m, ${kt.heights.filter((h) => h != null).length} of 40 with terrain, file ${kt.file}`);

  const ks = must(await rec("trackStats", { hikeId: SOURCE }, 300_000), "trackStats");
  const ps = await live(`statsFor(${JSON.stringify(SOURCE)})`, 300_000);
  result.statsParity = { kotlin: ks, page: ps };
  check(Math.abs(ks.distanceM - ps.distanceM) <= 0.01 && ks.goodFixes === ps.goodFixes, "Kotlin distance equals the page's over the owner's whole track", `${ks.distanceM.toFixed(2)} m against ${ps.distanceM.toFixed(2)} m, good fixes ${ks.goodFixes} / ${ps.goodFixes}`);
  check(Math.abs(ks.climbM - ps.climbM) <= 0.1 && ks.elevationSource === ps.elevationSource, "Kotlin climb equals the page's over the owner's whole track", `${ks.climbM.toFixed(2)} m against ${ps.climbM.toFixed(2)} m (${ks.elevationSource})`);

  // ---- 2. smoke gate: replay with a wrong turn, page off screen over the turn -------------------
  // The wrong turn goes in the middle of the longest stretch at walking pace, 300 m from each end.
  const cum = [0];
  for (let i = 1; i < good.length; i++) cum.push(cum[i - 1] + hav(good[i - 1], good[i]));
  const total = cum[cum.length - 1];
  const walking = good.map((f, i) => {
    let a = i;
    let b = i;
    while (a > 0 && f.t - good[a - 1].t <= 60_000) a--;
    while (b < good.length - 1 && good[b + 1].t - f.t <= 60_000) b++;
    const v = (cum[b] - cum[a]) / Math.max(1, (good[b].t - good[a].t) / 1000);
    return v >= 0.7 && v <= 2.2 && f.acc <= 15 && cum[i] > 300 && total - cum[i] > 300;
  });
  let best = [0, -1];
  for (let i = 0, start = -1; i <= walking.length; i++) {
    if (i < walking.length && walking[i]) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start > best[1] - best[0]) best = [start, i - 1];
      start = -1;
    }
  }
  const atM = best[1] > best[0] ? Math.round(cum[Math.floor((best[0] + best[1]) / 2)]) : Math.round(total / 2);
  result.smoke = { source: SOURCE, speed: SPEED, atM, walkingStretch: best[1] > best[0] ? [Math.round(cum[best[0]]), Math.round(cum[best[1]])] : null };
  note(`wrong turn at ${atM} m of ${Math.round(total)} m along ${SOURCE}`);

  const T1 = stampId("smoke");
  testHikes.push(T1);
  await js("window.__sb.frame.show('record'), 1");
  const replay1 = await live(`replay(${JSON.stringify({ hikeId: T1, source: SOURCE, speed: SPEED, wrongTurn: { atM, outM: 150 }, route: "source", activity: "hike", voice: true, units })})`, 60_000);
  result.smoke.replay = replay1;
  check(replay1 && replay1.wrongTurn, "the debug replay started with a wrong turn injected", JSON.stringify(replay1?.wrongTurn ?? null));
  await sleep(4000);
  await shots("following-own-track");

  // Timed off the service's own files, never the page: the turn's wall time comes from the first
  // written fix (t and w both start at t0), and the app stays in the background until the
  // off-route line is in events.jsonl. Leaving and coming back are activity starts, not input.
  // (Timing off route progress brought the app back 0.6 s before the alert on 2026-11-29.)
  const nav = async () => must(await rec("navState"), "navState");
  const replayDeadline = Date.now() + ((replay1.durationS ?? 900) + 180) * 1000;
  const phoneNow = () => Number(adbLib("shell", "date", "+%s").trim()) * 1000;
  let first = null;
  for (let i = 0; i < 60 && !first; i++) {
    first = parseLines(exists(`${TRACKS}/${T1}.jsonl`) ? adbLib("shell", "head", "-n", "1", `${TRACKS}/${T1}.jsonl`) : "")[0] ?? null;
    if (!first) await sleep(500);
  }
  if (!first || typeof first.w !== "number") throw new Error("the replay wrote no first fix with a wall time");
  const turnWall = first.w + (replay1.wrongTurn.t - first.t) / SPEED;
  const clock = phoneNow() - Date.now();
  result.smoke.timing = { firstT: first.t, firstW: first.w, turnWall, phoneMinusMacMs: clock };
  note(`wrong turn due on the phone at ${new Date(turnWall).toISOString()}`);
  while (Date.now() + clock < turnWall - 20_000) {
    if (Date.now() > replayDeadline) throw new Error("the replay never reached the wrong turn");
    await sleep(1000);
  }
  requireFocus("sending the app to the background");
  const bgAt = Date.now();
  adbLib("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.HOME");
  const eventsPath = `${TRACKS}/${T1}.events.jsonl`;
  const alertDeadline = turnWall - clock + 120_000;
  let offSeen = null;
  while (!offSeen && Date.now() < alertDeadline) {
    await sleep(1000);
    if (!exists(eventsPath)) continue;
    offSeen = cat(eventsPath).split("\n").flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }).find((e) => e.type === "off-route" && e.t >= replay1.wrongTurn.t) ?? null;
  }
  await sleep(3000);
  note(`app in the background for ${Math.round((Date.now() - bgAt) / 1000)} s; off-route ${offSeen ? "written while away" : "not written before the deadline"}`);
  bringAppToFront();
  await sleep(1500);
  cdp.close();
  cdp = await session.connect();
  await cdp.until("window.__sb && window.__sb.live", 60_000);
  result.smoke.background = { from: new Date(bgAt).toISOString(), to: new Date().toISOString() };

  for (;;) {
    if (Date.now() > replayDeadline + 120_000) throw new Error("the replay never finished writing its fixes");
    const s = await nav();
    if (!s.recording || (s.stats?.fixes ?? 0) >= replay1.fixes) break;
    await sleep(2000);
  }
  await sleep(3000);
  const serviceEnd = await nav();
  const pageEnd = await live("liveStats()");
  await shot("3-replay-end-light");
  await live("stop()", 60_000);

  const replayText = cat(`${TRACKS}/${T1}.jsonl`);
  writeFileSync(join(OUT, `${T1}.jsonl`), replayText);
  const meta = JSON.parse(cat(`${TRACKS}/${T1}.meta.json`));
  writeFileSync(join(OUT, `${T1}.meta.json`), JSON.stringify(meta, null, 2));
  const events = must(await rec("readEvents", { hikeId: T1 }), "readEvents").events;
  writeFileSync(join(OUT, `${T1}.events.json`), JSON.stringify(events, null, 2));
  const fixes = parseLines(replayText);
  check(fixes.length === replay1.fixes, "every replayed fix was written", `${fixes.length} of ${replay1.fixes}`);
  // The replay keeps the source's spacing, so a gap the owner's recording already has comes
  // through as it is (20261128-120158 has one of 45.4 s, both fixes at 200 m). The gate fails
  // any gap over 30 s the source does not have, in fix times or in when the service wrote them.
  const sourceGaps = [];
  for (let i = 1; i < sourceFixes.length; i++) if (sourceFixes[i].t - sourceFixes[i - 1].t > 30_000) sourceGaps.push(sourceFixes[i].t - sourceFixes[i - 1].t);
  const inSource = (g) => sourceGaps.some((s) => Math.abs(s - g) <= 100);
  let gapT = 0;
  let gapW = 0;
  let lateW = 0;
  const newT = [];
  const newW = [];
  for (let i = 1; i < fixes.length; i++) {
    const tg = fixes[i].t - fixes[i - 1].t;
    gapT = Math.max(gapT, tg);
    if (tg > 30_000 && !inSource(tg)) newT.push(tg);
    if (typeof fixes[i].w === "number" && typeof fixes[i - 1].w === "number") {
      const wg = (fixes[i].w - fixes[i - 1].w) * SPEED;
      gapW = Math.max(gapW, wg);
      lateW = Math.max(lateW, wg - tg);
      if (wg > 30_000 && !(tg > 30_000 && inSource(tg))) newW.push(wg);
    }
  }
  const secs = (l) => (l.length ? l.map((g) => `${(g / 1000).toFixed(1)} s`).join(", ") : "none");
  result.smoke.gaps = { sourceOver30s: sourceGaps, longestT: gapT, longestW: gapW, newT, newW, latestWriteMs: lateW };
  check(newT.length === 0, "no gap over 30 s in the replayed track that the recording itself does not have", `longest ${(gapT / 1000).toFixed(1)} s; in the recording: ${secs(sourceGaps)}; added: ${secs(newT)}`);
  check(gapW > 0 && newW.length === 0, "no gap over 30 s in when the service wrote the fixes, scaled to track time, page off screen included", `longest ${(gapW / 1000).toFixed(1)} s; added: ${secs(newW)}; latest write ${(lateW / 1000).toFixed(2)} s behind its fix`);

  const report = spawnSync(process.execPath, [join(APP, "native", "track-report.mjs"), "--file", join(OUT, `${T1}.jsonl`)], { encoding: "utf8" }).stdout;
  writeFileSync(join(OUT, "track-report.txt"), report);
  const kms = [...report.matchAll(/([\d.]+) km/g)].map((m) => Number(m[1]) * 1000);
  const steady = kms[1];
  const svcD = serviceEnd.stats?.distanceM ?? NaN;
  const pageD = pageEnd?.distanceM ?? NaN;
  result.smoke.distance = { trackReportSteadyM: steady, trackReportAllM: kms[0], serviceM: svcD, pageM: pageD };
  check(Math.abs(svcD / steady - 1) <= 0.03, "the service's distance is within 3% of track-report.mjs on the replayed file", `${(svcD / 1000).toFixed(3)} km against ${(steady / 1000).toFixed(3)} km (${(100 * (svcD / steady - 1)).toFixed(2)}%)`);
  check(Math.abs(pageD - svcD) <= 0.01, "the live screen's distance equals the service's", `${pageD.toFixed(2)} m against ${svcD.toFixed(2)} m`);

  const turn = meta.replay?.wrongTurn ?? replay1.wrongTurn;
  const off = events.find((e) => e.type === "off-route" && e.t >= turn.t);
  const offAt = off && typeof off.lat === "number" ? hav(turn, off) : Infinity;
  result.smoke.alert = { turn, off, metresFromTurn: offAt };
  check(offAt <= 60, "the off-route alert fired within 60 m of the injected wrong turn", off ? `${offAt.toFixed(1)} m from the turn, ${((off.t - turn.t) / 1000).toFixed(0)} s after it` : "no alert");
  check(off?.pageOff === true, "the alert fired with the page off screen, so it came from the service", `pageOff ${off?.pageOff}`);
  const spoken = events.filter((e) => e.type === "spoken");
  // Wall time (w) when the events carry it; otherwise track time, where 20 s of wall is 20 s x speed.
  const after = (e) => (off && typeof e.w === "number" && typeof off.w === "number" ? e.w - off.w : off ? (e.t - off.t) / SPEED : -1);
  check(spoken.some((e) => after(e) >= 0 && after(e) < 20_000), "the alert was spoken by the phone's text to speech", `${spoken.length} cues spoken in all`);
  check(events.some((e) => e.type === "on-route" && off && e.t > off.t), "back on the route after the detour");

  const kr = must(await rec("trackStats", { hikeId: T1 }, 300_000), "trackStats replay");
  const pr = await live(`statsFor(${JSON.stringify(T1)})`, 300_000);
  check(Math.abs(kr.distanceM - pr.distanceM) <= 0.01 && Math.abs(kr.climbM - pr.climbM) <= 0.1, "Kotlin and page stats agree on the replayed file", `${kr.distanceM.toFixed(2)} / ${pr.distanceM.toFixed(2)} m, climb ${kr.climbM.toFixed(2)} / ${pr.climbM.toFixed(2)} m`);
  check(Math.abs(svcD - kr.distanceM) <= 0.01, "the lock-screen distance at the end equals the hike page's", `${svcD.toFixed(2)} / ${kr.distanceM.toFixed(2)} m`);
  const del1 = await rec("deleteTrack", { hikeId: T1 });
  check(del1.ok, "the smoke test hike went to the trash", del1.ok ? "" : `${del1.code} ${del1.message}`);

  } else note("parity and smoke skipped (--from follow): they passed on this build in an earlier run");

  // ---- 3. a curated hike followed, page in front -------------------------------------------------
  const planned = await live(`followHike(${JSON.stringify(HIKE)})`, 180_000);
  result.follow = { hike: HIKE, planned };
  check(planned && planned.junctions >= 1, "the curated hike's route has junctions from the trail graph", JSON.stringify(planned));
  await shots("idle-planned-route");
  const route = await live("plannedRoute()");
  // Walk the line at 1.3 m/s, a fix every 2 s, with a small fixed wobble, to 300 m past the second
  // turn that is not straight on (or 1.5 km), so the replay passes junctions and stays short.
  const turns = route.junctions.filter((j) => j.turn !== "straight");
  const stopAtM = Math.min(Math.max(1500, (turns[1]?.atM ?? turns[0]?.atM ?? 1200) + 300), route.line.reduce((s, p, i) => (i ? s + hav({ lon: route.line[i - 1][0], lat: route.line[i - 1][1] }, { lon: p[0], lat: p[1] }) : 0), 0));
  const walk = [];
  let t = Date.now();
  let d = 0;
  let next = 0;
  for (let i = 1; i < route.line.length && d <= stopAtM; i++) {
    const a = { lon: route.line[i - 1][0], lat: route.line[i - 1][1] };
    const b = { lon: route.line[i][0], lat: route.line[i][1] };
    const seg = hav(a, b);
    while (next <= d + seg && next <= stopAtM) {
      const f = seg ? (next - d) / seg : 0;
      const wob = 1.2 * Math.sin(walk.length * 0.7);
      const lat = a.lat + f * (b.lat - a.lat) + (wob / R) * (180 / Math.PI);
      const lon = a.lon + f * (b.lon - a.lon);
      walk.push({ t, lat: +lat.toFixed(7), lon: +lon.toFixed(7), alt: null, acc: 5, spd: 1.3, brg: null, hPa: null });
      t += 2000;
      next += 2.6;
    }
    d += seg;
  }
  const wrongAt = Math.round(Math.max(200, (turns[0]?.atM ?? 600) - 250));
  const T2 = stampId("follow");
  testHikes.push(T2);
  const replay2 = await live(`replay(${JSON.stringify({ hikeId: T2, fixes: walk, speed: 5, wrongTurn: { atM: wrongAt, outM: 220 }, activity: "hike", voice: true, units })})`, 60_000);
  result.follow.replay = { fixes: walk.length, wrongAt, result: replay2 };
  const state = () => live("state()");
  const waitState = async (pred, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
      const s = await state();
      if (pred(s)) return s;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s)}`);
      await sleep(500);
    }
  };
  // The waits follow the replay's own length: on Gerbode Valley the wrong turn is 3.4 km in,
  // about 520 s at 5x (a fixed 240 s timed out on 2026-11-29).
  const followEnd = Date.now() + ((replay2?.durationS ?? 900) + 120) * 1000;
  const left = () => Math.max(60_000, followEnd - Date.now());
  await waitState((s) => s.recording && s.stats && s.stats.distanceM > 30, 60_000, "the replay to move");
  await shots("following-hike");
  await waitState((s) => s.offRoute, left(), "the off-route banner");
  await shots("off-route");
  await waitState((s) => !s.offRoute, left(), "back on the route");
  await waitState((s) => s.next && /left|right/i.test(s.next), left(), "a turn ahead");
  await shots("junction-ahead");

  await shots("activity-sheet", async () => {
    await live("openActivity()");
  });
  await live("closeSheet()");
  await shots("nearby-sheet", async () => {
    await live("openNearby()");
  });
  await live("closeSheet()");
  await shots("waypoint-saved", async () => {
    await live("waypoint()");
  });
  const jpeg = readFileSync(join(HERE, "fixtures", "photo.jpg")).toString("base64");
  await shots("photo-saved", async () => {
    await live(`photo(${JSON.stringify(jpeg)})`);
  });

  // The real camera: opened by the page's Photo flow, then left by bringing CalTrails back to the
  // front (an activity start). The camera never gets a tap, a key or a screenshot.
  const photosBefore = must(await rec("readMarks", { hikeId: T2 }), "readMarks before camera").marks.filter((m) => m.kind === "photo").length;
  const camera = js("window.__sb.live.photo().then((r) => { window.__sbCam = r; return 1; })", 5_000).catch(() => null);
  let camFocus = "";
  for (let i = 0; i < 20 && !/camera/i.test(camFocus); i++) {
    await sleep(500);
    camFocus = currentFocus();
  }
  check(/camera/i.test(camFocus), "the Photo button opens Android's camera", camFocus);
  bringAppToFront();
  await sleep(1500);
  await camera;
  cdp.close();
  cdp = await session.connect();
  await cdp.until("window.__sb && window.__sb.live", 60_000);
  const photosAfter = must(await rec("readMarks", { hikeId: T2 }), "readMarks after camera").marks.filter((m) => m.kind === "photo").length;
  check(photosAfter === photosBefore, "leaving the camera without a photo saves nothing", `${photosBefore} photos before, ${photosAfter} after`);
  await shots("photo-cancelled");

  // The recording notification, cropped to its own row so no other app's notification is kept.
  // On Android 17 an ongoing low-importance notification is a compact row with no header and no
  // app name (seen 2026-11-29), so the row is found by our own title, read from the
  // notification list first, and taken as the smallest notification row that holds it.
  const ourTitle = () => {
    const dump = adbLib("shell", "dumpsys", "notification", "--noredact");
    const block = dump.split(/\n(?=\s*NotificationRecord)/).find((b) => b.includes("com.reductivist.switchback"));
    return /android\.title=String \((.*)\)/.exec(block ?? "")?.[1] ?? null;
  };
  // At 5x a fix lands every 0.4 s and redraws the notification, so the shade never goes idle
  // for uiautomator (2026-11-29): the shots wait for the replay's last fix, when it holds still.
  for (;;) {
    const s = must(await rec("navState"), "navState");
    if (!s.recording || (s.stats?.fixes ?? 0) >= (replay2?.fixes ?? 0)) break;
    if (Date.now() > followEnd + 60_000) throw new Error("the curated replay never finished");
    await sleep(2000);
  }
  await sleep(2500);
  // With the live screen behind it the shade never went idle for uiautomator, even with the
  // replay done (2026-11-29), so the shade opens over the home screen: an activity start, not
  // input, and only while the launcher we just brought up is in front and no call is going on.
  requireFocus("leaving for the home screen");
  adbLib("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.HOME");
  await sleep(1500);
  // The app's row as SystemUI lays it out: the row's left and right from its view line, its
  // top from translationY and its height from the actual height. Read from SystemUI's own dump,
  // which needs no idle screen (the notification's chronometer ticks every second, so
  // uiautomator never settles). Only the app's lines are parsed; nothing is kept.
  const rowFromSystemUi = () => {
    const lines = adbLib("shell", "dumpsys", "activity", "service", "com.android.systemui/.SystemUIService").split("\n");
    const at = lines.findIndex((l) => /^\s*Notification: \S*\|com\.reductivist\.switchback\|/.test(l));
    if (at < 0) return null;
    const near = lines.slice(at + 1, at + 8).join("\n");
    const view = /ExpandableNotificationRow\{[^}]*?\s(\d+),(\d+)-(\d+),(\d+)\s/.exec(near);
    const ty = /translationY: (-?[\d.]+)/.exec(near);
    const hh = /Heights: [^\n]*?actual=(\d+)/.exec(near);
    if (!view || !ty || !hh) return null;
    const left = Number(view[1]);
    const w = Number(view[3]) - left;
    const h = Number(hh[1]);
    const top = Math.round(Number(ty[1]));
    return { x: left + Math.floor(w / 2), y: top + Math.floor(h / 2), w, h };
  };
  const homeInFront = () => {
    const call = /mCallState=(\d)/.exec(adbLib("shell", "dumpsys", "telephony.registry"))?.[1] ?? "0";
    return call === "0" && /launcher/i.test(currentFocus());
  };
  for (const scheme of ["light", "dark"]) {
    await night(scheme === "dark");
    if (!homeInFront()) {
      check(false, `the recording notification found in the shade (${scheme}) and cropped to its own row`, `not opened: ${currentFocus()} in front`);
      continue;
    }
    // The full shade may hold other apps' notifications: it is written outside the session
    // folder (never copied into screens/), deleted and the shade closed on every path.
    const full = join(tmpdir(), `sb-shade-${process.pid}-${scheme}.png`);
    const dest = join(OUT, `3-notification-${scheme}.png`);
    let row = null;
    try {
      adbLib("shell", "cmd", "statusbar", "expand-notifications");
      await sleep(1500);
      row = rowFromSystemUi();
      let nodes = [];
      if (!row) {
        try {
          nodes = dumpUi().filter((n) => n.pkg === "com.android.systemui");
        } catch (e) {
          note(`shade: no row in SystemUI's dump, and uiautomator failed: ${String(e.message).split("\n")[0]}`);
        }
      }
      const title = ourTitle();
      const name =
        (title && nodes.find((n) => /android:id\/title/.test(n.id) && n.text === title)) ||
        // the title moves on with each fix, so it may have changed between the two reads
        nodes.find((n) => /android:id\/title/.test(n.id) && /^[\d.,]+ (mi|km), [\d,]+ (ft|m) climb$/.test(n.text)) ||
        nodes.find((n) => /app_name_text/.test(n.id) && /caltrails/i.test(n.text));
      const rows = nodes.filter((n) => /expandableNotificationRow/.test(n.id));
      row ??= name ? rows.filter((r) => Math.abs(r.x - name.x) <= r.w / 2 && Math.abs(r.y - name.y) <= r.h / 2).sort((a, b) => a.w * a.h - b.w * b.h)[0] ?? null : null;
      // What the search saw, the app's own title only, so a miss can be told apart from a
      // failed dump next time.
      (result.shade ??= []).push({ scheme, nodes: nodes.length, title, titleNodes: nodes.filter((n) => /android:id\/title/.test(n.id)).length, found: Boolean(name), rows: rows.length, row: row && { x: row.x, y: row.y, w: row.w, h: row.h } });
      if (row) {
        writeFileSync(full, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 27 }));
        const x = row.x - Math.floor(row.w / 2);
        const y = row.y - Math.floor(row.h / 2);
        spawnSync("sips", ["-c", String(row.h), String(row.w), "--cropOffset", String(y), String(x), full, "--out", dest], { encoding: "utf8" });
      }
    } finally {
      try {
        adbLib("shell", "cmd", "statusbar", "collapse");
      } catch {}
      rmSync(full, { force: true });
    }
    const cropped = Boolean(row) && existsSync(dest);
    if (cropped) result.shots.push(dest);
    check(cropped, `the recording notification found in the shade (${scheme}) and cropped to its own row`);
  }
  await night(false);
  bringAppToFront();
  await sleep(1500);
  cdp.close();
  cdp = await session.connect();
  await cdp.until("window.__sb && window.__sb.live", 60_000);
  const notif = adbLib("shell", "dumpsys", "notification", "--noredact");
  const ours = notif.split(/\n(?=\s*NotificationRecord)/).find((b) => b.includes("com.reductivist.switchback"));
  result.notification = ours ? ours.split("\n").filter((l) => /android\.(title|text|subText)=/.test(l)).map((l) => l.trim()) : null;
  check(result.notification && result.notification.some((l) => /android\.title=.*(mi|km)/.test(l)), "the notification carries distance and climb", JSON.stringify(result.notification));

  await shots("way-back", async (scheme) => {
    if (scheme === "light") await live("wayBack()");
  });
  const wb = await state();
  check(wb.routeKind === "wayback", "Way back follows your own track back to the start", `${wb.routeName}, ${wb.junctions} junctions`);

  await shots("stop-confirm", async () => {
    await live("confirmStop()");
  });
  await live("closeSheet()");
  await live("stop()", 60_000);
  const events2 = must(await rec("readEvents", { hikeId: T2 }), "readEvents follow").events;
  writeFileSync(join(OUT, `${T2}.events.json`), JSON.stringify(events2, null, 2));
  const marks = must(await rec("readMarks", { hikeId: T2 }), "readMarks").marks;
  result.follow.events = events2.reduce((m, e) => ((m[e.type] = (m[e.type] ?? 0) + 1), m), {});
  result.follow.marks = marks.map((m) => ({ kind: m.kind, name: m.name, t: m.t, hasFile: Boolean(m.file) }));
  check(events2.some((e) => e.type === "junction-cue"), "a junction cue was given ahead of a turn", JSON.stringify(result.follow.events));
  check(marks.filter((m) => m.kind === "waypoint").length === 2 && marks.filter((m) => m.kind === "photo").length === 2, "two waypoints and two photos saved with time and position", JSON.stringify(result.follow.marks));
  const turn2 = JSON.parse(cat(`${TRACKS}/${T2}.meta.json`)).replay?.wrongTurn ?? null;
  const off2 = events2.find((e) => e.type === "off-route" && turn2 && e.t >= turn2.t);
  check(turn2 && off2 && hav(turn2, off2) <= 60, "on the curated hike too, the alert fired within 60 m of the wrong turn", turn2 && off2 ? `${hav(turn2, off2).toFixed(1)} m` : "no wrong turn or no alert");

  await shots("hike-page-pins", async () => {
    await live(`openHikePage(${JSON.stringify(T2)})`, 60_000);
  });
  const del2 = await rec("deleteTrack", { hikeId: T2 });
  check(del2.ok, "the follow test hike went to the trash", del2.ok ? "" : `${del2.code} ${del2.message}`);

  // ---- idle states ----------------------------------------------------------------------------
  await js("window.__sb.frame.show('record'), 1");
  await shots("idle-planned-route-again");
  await shots("route-list", async () => {
    await live("openRouteList()");
  });
  await live("closeSheet()");
  await shots("settings-voice", async () => {
    await live("openSettings()");
  });
  const bad = audits.filter((a) => a.fails.length || a.wraps.length || a.overflowX);
  const lowest = Math.min(...audits.map((a) => a.min));
  check(audits.length >= 30 && bad.length === 0, "every captured state passes 7:1, wraps and overflow in the phone's own WebView", `${audits.length} audits, lowest ${lowest.toFixed(2)}:1, ${bad.length} with a failure${bad.length ? `: ${bad.map((a) => a.state).join(", ")}` : ""}`);
} catch (e) {
  check(false, "the gate ran to the end", String(e?.stack ?? e).split("\n").slice(0, 3).join(" | "));
} finally {
  try {
    cdp.close();
  } catch {}
  const restored = await guard.restore();
  const after = hashOwner();
  result.ownerHashesAfter = after;
  check(restored, "the owner's user data and settings mirror were put back");
  check(JSON.stringify(after) === JSON.stringify(ownerBefore), "the owner's two tracks and meta files are byte for byte as before");
  const failed = checks.filter((c) => !c.ok).length;
  result.finished = new Date().toISOString();
  result.passed = failed === 0;
  save();
  console.log(`gate 3: ${checks.length - failed} of ${checks.length} checks pass`);
  process.exit(failed ? 1 : 0);
}
