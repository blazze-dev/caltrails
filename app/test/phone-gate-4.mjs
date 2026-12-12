// Phase 4 phone gate for sharing a hike (lane S), run by the overseer in the phase's batched phone
// session from a debug build of main:
//
//   node app/test/set-share-key.mjs                       (once: the share pair from .env.local)
//   node app/test/phone-gate-4.mjs <out dir> [--hike c-goga-gerbode-valley-loop-trail] [--speed 10]
//
// Needs: the app open and the phone unlocked, the pack ready, `share` in the user data (set by
// set-share-key.mjs; the gate refuses without it), the deployed Worker answering at that endpoint,
// and the Mac on Wi-Fi (phone-cdp.mjs checks en0). It never switches radios: offline is the
// WebView's own network emulation over DevTools.
//
// 1. A test hike: the curated hike followed by the plugin's debug replay, two debug photos and a
//    waypoint on the way, stopped and saved. A replay never opens the summary by itself, so the
//    debug hook window.__sb.live.openSummary opens it.
// 2. Captured in light and dark, each audited in the phone's own WebView: the summary with Share,
//    the hike page with Share, then every share sheet state: ready, making (while it really runs),
//    done, already shared, the delete confirm, not set up, failed (a wrong key, in the page only)
//    and offline. Too large needs a track of some 300 km or more, so only the headless gate
//    (gate-4-share.mjs) reaches it.
// 3. A real link against the deployed Worker: hike.json's numbers equal the hike page's, Share to
//    apps opens Android's chooser (never captured: it shows the owner's contacts), Open shows the
//    recap in Chrome (captured once Chrome reports our link as its page), Delete link makes it 404.
// 4. The test hike goes to the trash through the app's own Delete; the owner's tracks are hashed
//    before and after; the owner's user data is saved first and put back (guardOwnerData, which
//    writes it to disk with the share secret blanked). On any exit the cleanup first closes the
//    share sheet and waits for it to settle, then deletes every link made for a test hike.
//
// Every input goes through requireFocus first, the DevTools clicks included: CalTrails (or the
// picker) in front and no call in progress. Other apps get no input, ever.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { phoneSession, sleep } from "./phone-cdp.mjs";
import { OWNER_TRACKS, PKG, REMOTE_FILES, adb as adbLib, bringAppToFront, currentFocus, guardOwnerData, requireFocus, sha256OnPhone } from "../../native/phone/lib.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const outArg = argv[0] && !argv[0].startsWith("--") ? argv[0] : null;
if (!outArg) {
  console.error("usage: phone-gate-4.mjs <out dir> [--hike c-goga-gerbode-valley-loop-trail] [--speed 10]");
  process.exit(2);
}
const HIKE = opt("--hike", "c-goga-gerbode-valley-loop-trail");
const SPEED = Number(opt("--speed", "10"));
const TRACKS = `${REMOTE_FILES}/tracks`;

const session = phoneSession(outArg, "phone-gate-4", { radios: false });
const { OUT, result, save } = session;
const checks = (result.checks = []);
const check = (ok, what, detail = "") => {
  checks.push({ ok: Boolean(ok), what, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
  save();
  return Boolean(ok);
};
const note = (msg) => console.log(`note  ${msg}`);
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
const R = 6371008.8;
const hav = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

// ---- owner safety --------------------------------------------------------------------------------
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${TRACKS}/${id}.jsonl`, `${TRACKS}/${id}.meta.json`]);
const hashOwner = () => Object.fromEntries(ownerFiles.map((f) => [f, exists(f) ? sha256OnPhone(f) : null]));
const ownerBefore = hashOwner();
result.ownerHashesBefore = ownerBefore;
check(Object.values(ownerBefore).every(Boolean), "the owner's two tracks and their meta files are on the phone", `${Object.keys(ownerBefore).length} files hashed`);

await session.launch();
let cdp = await session.connect();
await cdp.until("window.__sb && window.__sb.packs && window.__sb.packs.state.phase === 'ready' && window.__sb.live && window.__sbYou && window.__sbShare", 600_000);
const guard = await guardOwnerData(join(OUT, "owner"), "gate 4");
const testHikes = [];
const testLinks = [];
guard.onCleanup(async (p) => {
  // First the sheet closes, and the cleanup waits until any link it was making has stopped (or
  // finished), so nothing writes `shares` into the owner's data after the restore.
  await p.evaluate("(async () => { window.__sbShare?.close(); await window.__sbShare?.settled(); return 1; })()", 180_000).catch((e) => note(`cleanup: the share sheet did not settle (${e.message})`));
  // Every link made for a test hike goes, the ones the gate knows and any the user data names,
  // through the page and the user data's own pair.
  const named = await p
    .evaluate(`(async () => { const d = (await Capacitor.Plugins.Recorder.getUserData()).data; const ids = ${JSON.stringify(testHikes)}; return ids.map((h) => d.shares && d.shares[h] && d.shares[h].id).filter(Boolean); })()`)
    .catch(() => []);
  for (const id of new Set([...testLinks, ...named]))
    await p.evaluate(`(async () => { const s = (await Capacitor.Plugins.Recorder.getUserData()).data.share; if (!s) return 0; const r = await fetch(s.endpoint.replace(/\\/+$/, "") + "/api/r/${id}", { method: "DELETE", headers: { Authorization: "Bearer " + s.secret } }); return r.status; })()`).then((st) => note(`cleanup: link ${id} delete answered ${st}`), () => {});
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
const shareState = () => js("window.__sbShare.state()");
/** A click in the page, the app's own button, after the same focus check as any tap. */
const click = async (selector, what) => {
  requireFocus(what);
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  if (!ok) throw new Error(`${what}: ${selector} is not on screen`);
};
const waitView = async (view, ms = 180_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const s = await shareState();
    if (s.view === view) break;
    if (Date.now() > end) throw new Error(`timed out waiting for the ${view} state (now ${s.view})`);
    await sleep(500);
  }
  await js("window.__sbShare.idle().then(() => 1)", 60_000);
  await sleep(500);
};
const shot = async (name) => {
  for (let i = 0; i < 20 && !new RegExp(`${PKG}/`).test(currentFocus()); i++) await sleep(500);
  if (!new RegExp(`${PKG}/`).test(currentFocus())) {
    check(false, `capture ${name}: CalTrails was not in front, nothing captured`, currentFocus());
    return false;
  }
  session.shot(name);
  return true;
};
const audits = (result.audits = []);
const auditNow = async (label) => {
  const a = await js(`(${audit.toString()})()`);
  audits.push({ state: label, min: a.min, fails: a.fails, wraps: a.wraps, overflowX: a.overflowX, clipped: a.clipped, checked: a.checked });
  if (a.fails.length || a.wraps.length || a.overflowX || a.clipped.length) note(`audit ${label}: min ${a.min}, ${a.fails.length} under 7:1, ${a.wraps.length} short wraps, ${a.clipped.length} clipped, overflow ${a.overflowX}`);
};
/** A pair, light then dark, each audited; `still` says whether the state is still on screen. */
const shots = async (name, still = async () => true) => {
  for (const scheme of ["light", "dark"]) {
    await night(scheme === "dark");
    await sleep(500);
    if (!(await still())) {
      note(`${name}-${scheme}: the state had moved on, not captured`);
      continue;
    }
    if (!(await shot(`4-${name}-${scheme}`))) continue;
    await auditNow(`${name}-${scheme}`).catch((e) => audits.push({ state: `${name}-${scheme}`, min: 0, fails: [{ error: e.message }], wraps: [], overflowX: false, clipped: [], checked: 0 }));
  }
  await night(false);
};
const reconnect = async () => {
  cdp.close();
  cdp = await session.connect();
  await cdp.until("window.__sb && window.__sb.live && window.__sbShare", 60_000);
};
/** Node's own read of a recap file over the network, as anyone with the link reads it. */
const fetchStatus = async (url) => (await fetch(url, { redirect: "manual" })).status;

try {
  await night(false);
  // ---- 0. the share pair is on the phone ---------------------------------------------------------
  const endpoint = await js("(async () => { const s = (await Capacitor.Plugins.Recorder.getUserData()).data.share; return s && s.endpoint && s.secret ? s.endpoint : null; })()");
  if (!check(Boolean(endpoint), "the share pair is in the user data (set-share-key.mjs)", endpoint ?? "missing: run app/test/set-share-key.mjs first")) throw new Error("no share pair on the phone");
  check((await fetchStatus(`${endpoint.replace(/\/+$/, "")}/r/00000000000000000000000000000000/`)) === 404, "the deployed Worker answers at that endpoint", endpoint);

  // ---- 1. the test hike: a replay with two photos and a waypoint -------------------------------------
  const planned = await live(`followHike(${JSON.stringify(HIKE)})`, 180_000);
  check(planned && planned.lengthM > 1000, "the curated hike is planned", JSON.stringify(planned));
  const route = await live("plannedRoute()");
  // 1.5 km of the line at 1.3 m/s, a fix every 2 s, a small fixed wobble.
  const walk = [];
  let t = Date.now();
  let d = 0;
  let next = 0;
  for (let i = 1; i < route.line.length && d <= 1500; i++) {
    const a = { lon: route.line[i - 1][0], lat: route.line[i - 1][1] };
    const b = { lon: route.line[i][0], lat: route.line[i][1] };
    const seg = hav(a, b);
    while (next <= d + seg && next <= 1500) {
      const f = seg ? (next - d) / seg : 0;
      const wob = 1.2 * Math.sin(walk.length * 0.7);
      walk.push({ t, lat: +(a.lat + f * (b.lat - a.lat) + (wob / R) * (180 / Math.PI)).toFixed(7), lon: +(a.lon + f * (b.lon - a.lon)).toFixed(7), alt: null, acc: 5, spd: 1.3, brg: null, hPa: null });
      t += 2000;
      next += 2.6;
    }
    d += seg;
  }
  const T = stampId("share");
  testHikes.push(T);
  const replay = await live(`replay(${JSON.stringify({ hikeId: T, fixes: walk, speed: SPEED, route: null, activity: "hike", voice: false })})`, 60_000);
  check(replay && replay.fixes === walk.length, "the debug replay started", JSON.stringify(replay));
  const jpeg = readFileSync(join(HERE, "fixtures", "photo.jpg")).toString("base64");
  const total = ((replay?.durationS ?? 120) + 60) * 1000;
  const startAt = Date.now();
  const nav = async () => (await js("Capacitor.Plugins.Recorder.navState()")) ?? {};
  const waitFixes = async (n) => {
    while (((await nav()).stats?.fixes ?? 0) < n) {
      if (Date.now() - startAt > total) throw new Error("the replay stalled");
      await sleep(1000);
    }
  };
  await waitFixes(Math.floor(walk.length / 4));
  await live(`photo(${JSON.stringify(jpeg)})`);
  await waitFixes(Math.floor(walk.length / 2));
  await live("waypoint()");
  await waitFixes(Math.floor((walk.length * 3) / 4));
  await live(`photo(${JSON.stringify(jpeg)})`);
  for (;;) {
    const s = await nav();
    if (!s.recording || (s.stats?.fixes ?? 0) >= walk.length) break;
    if (Date.now() - startAt > total) throw new Error("the replay never finished");
    await sleep(1500);
  }
  await sleep(2000);
  await live("stop()", 60_000);
  const marks = (await js(`Capacitor.Plugins.Recorder.readMarks({ hikeId: ${JSON.stringify(T)} })`)).marks;
  check(marks.filter((m) => m.kind === "photo" && m.file).length === 2 && marks.filter((m) => m.kind === "waypoint").length === 1, "two photos and a waypoint saved on the test hike", JSON.stringify(marks.map((m) => m.name)));
  const view = await js("window.__sbYou.state().view");
  check(view !== "summary", "Stop and save on a replay did not open the summary by itself", view);

  // ---- 2. the summary and the hike page, each with Share ---------------------------------------------
  const sum = await live(`openSummary(${JSON.stringify(T)})`, 120_000);
  check(sum.open && sum.share, "the debug hook opens the test hike's summary, with Share", JSON.stringify(sum));
  await js("document.querySelector('.you-sum-actions')?.scrollIntoView({ block: 'center' }), 1");
  await shots("summary-share");
  const hp = await live(`openHikePage(${JSON.stringify(T)})`, 120_000);
  check(hp.open && hp.pins === 3, "the hike page draws two photos and a waypoint", JSON.stringify(hp));
  await js("document.querySelector('.you-actions')?.scrollIntoView({ block: 'center' }), 1");
  await shots("hike-share");
  const page = await js("(() => { const d = document.querySelector('.you-hike .you-stats[data-hike]').dataset; return { distanceM: Number(d.distanceM), movingS: Number(d.movingS), climbM: Number(d.climbM) }; })()");

  // ---- 3. ready, making, done ------------------------------------------------------------------------
  await click(".you-share", "Share on the hike page");
  await waitView("ready");
  const ready = await shareState();
  check(ready.facts?.photos === 2 && ready.facts?.waypoints === 1, "ready: two photos and one waypoint inside the trim", JSON.stringify(ready.facts));
  await shots("ready", async () => (await shareState()).view === "ready");
  await click(".share-make", "Make link");
  for (let i = 0; i < 240 && !["tiles", "preview", "upload"].includes((await shareState()).current ?? ""); i++) await sleep(250);
  await shots("making", async () => (await shareState()).view === "making");
  await waitView("done", 600_000);
  const done = await shareState();
  const url = done.link;
  testLinks.push(done.record.id);
  check(url && url.startsWith(endpoint.replace(/\/+$/, "")) && done.record.files > 10, "done: a link on the deployed Worker", `${url}, ${done.record.files} files, ${(done.record.bytes / 1e6).toFixed(1)} MB`);
  await shots("done", async () => (await shareState()).view === "done");
  const hike = await (await fetch(`${url}hike.json`)).json();
  const s = hike.stats;
  check(
    Math.abs(s.distanceM - page.distanceM) <= 0.05 && Math.abs(Math.round(s.movingS) - page.movingS) <= 1 && Math.abs(s.climbM - page.climbM) <= 0.05 && hike.photos.length === 2,
    "hike.json's distance, moving time, climb and photo count equal the hike page's",
    `${s.distanceM} / ${page.distanceM} m, ${Math.round(s.movingS)} / ${page.movingS} s, climb ${s.climbM} / ${page.climbM} m, ${hike.photos.length} photos`,
  );
  check((await fetchStatus(url)) === 200 && (await fetchStatus(`${url}og.png`)) === 200, "the link and its preview card serve to anyone");

  // Share to apps: Android's chooser comes up; it is never captured (it lists the owner's contacts).
  await click(".share-apps", "Share to apps");
  let chooser = "";
  for (let i = 0; i < 16 && !/chooser|intentresolver|ResolverActivity/i.test(chooser); i++) {
    await sleep(500);
    chooser = currentFocus();
  }
  check(/chooser|intentresolver|ResolverActivity/i.test(chooser), "Share to apps opens Android's share sheet", chooser);
  bringAppToFront();
  await sleep(1500);
  await reconnect();

  // Open: the app hands the link to the browser; Chrome shows it, captured once its own page list
  // names our link (read over Chrome's DevTools socket; nothing is sent to Chrome).
  await waitView("done", 10_000).catch(() => {});
  await click(".share-open", "Open");
  let focus = "";
  for (let i = 0; i < 20 && !/chrome|browser/i.test(focus); i++) {
    await sleep(500);
    focus = currentFocus();
  }
  if (new RegExp(`${PKG}/`).test(focus)) {
    // Still in the app: the WebView must not have loaded the recap itself.
    const here = await js("location.origin").catch(() => null);
    check(here !== new URL(url).origin, "Open hands the link to the browser and the app keeps its own page", `page origin ${here}`);
    if (here === new URL(url).origin) {
      await js("history.back(), 1").catch(() => {});
      await sleep(3000);
      await reconnect();
    }
  }
  if (!/com\.android\.chrome/.test(focus)) {
    note(`Open went to ${focus || "nothing"}; opening the link in Chrome directly`);
    bringAppToFront();
    await sleep(1500);
    requireFocus("opening the link in Chrome");
    adbLib("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", url, "-p", "com.android.chrome");
    await sleep(2500);
    focus = currentFocus();
  }
  let chromeUrl = null;
  if (/com\.android\.chrome/.test(focus)) {
    try {
      adbLib("forward", "tcp:9244", "localabstract:chrome_devtools_remote");
      for (let i = 0; i < 20 && chromeUrl !== url; i++) {
        const list = await (await fetch("http://127.0.0.1:9244/json")).json();
        chromeUrl = list.find((p) => p.type === "page" && p.url === url)?.url ?? null;
        if (chromeUrl !== url) await sleep(750);
      }
    } catch (e) {
      note(`Chrome's page list could not be read: ${e.message}`);
    } finally {
      spawnSync("adb", ["forward", "--remove", "tcp:9244"]);
    }
  }
  if (check(chromeUrl === url && /com\.android\.chrome/.test(currentFocus()), "Open shows the recap in Chrome on the phone", `${focus}; Chrome page ${chromeUrl ?? "not found"}`)) {
    await sleep(4000); // the page reads hike.json and draws its map
    session.shot("4-recap-chrome");
  }
  bringAppToFront();
  await sleep(1500);
  await reconnect();

  // ---- already shared, the confirm, Delete link ----------------------------------------------------------
  await js("window.__sbShare.close(), 1");
  await sleep(500);
  await click(".you-share", "Share again");
  await waitView("shared");
  const shared = await shareState();
  check(shared.link === url && shared.trimChanged === false, "opened again: the link already made", JSON.stringify({ view: shared.view, link: shared.link }));
  await shots("shared", async () => (await shareState()).view === "shared");
  await click(".share-delete", "Delete link");
  await waitView("confirm");
  await shots("confirm", async () => (await shareState()).view === "confirm");
  await click(".share-delete-yes", "Delete link, confirmed");
  await waitView("ready", 120_000);
  const gone = await fetchStatus(url);
  if (check(gone === 404, "Delete link: the recap is 404", String(gone))) testLinks.splice(testLinks.indexOf(done.record.id), 1);

  // ---- not set up, failed and offline, each in the page only ------------------------------------------------
  // The pair is held in a page variable while the user data goes without it, and put back after.
  await js("window.__sbShare.close(), 1");
  await sleep(500);
  await js(`(async () => { const R = Capacitor.Plugins.Recorder; const doc = await R.getUserData(); window.__sbGateShare = doc.data.share; const data = { ...doc.data }; delete data.share; await R.setUserData({ data, expectRevision: doc.revision }); return 1; })()`);
  const putBack = () => js(`(async () => { const R = Capacitor.Plugins.Recorder; const doc = await R.getUserData(); if (!window.__sbGateShare) return 0; await R.setUserData({ data: { ...doc.data, share: window.__sbGateShare }, expectRevision: doc.revision }); return 1; })()`);
  try {
    await click(".you-share", "Share without a pair");
    await waitView("setup");
    await shots("setup", async () => (await shareState()).view === "setup");
    // A wrong key: the server refuses the first file, and the sheet says why.
    await js(`(async () => { const R = Capacitor.Plugins.Recorder; const doc = await R.getUserData(); await R.setUserData({ data: { ...doc.data, share: { endpoint: window.__sbGateShare.endpoint, secret: "wrong-key-from-phone-gate-4" } }, expectRevision: doc.revision }); return 1; })()`);
    await click(".share-check", "Check again");
    await waitView("ready");
    await click(".share-make", "Make link with a wrong key");
    await waitView("failed", 600_000);
    const failed = await shareState();
    check(/share key on this phone does not match/.test(failed.reason ?? ""), "a wrong key: the failed state says so", failed.reason);
    await shots("failed", async () => (await shareState()).view === "failed");
  } finally {
    await putBack();
  }
  // Offline through the WebView's own network emulation: navigator.onLine goes false, no radio moves.
  await js("window.__sbShare.close(), 1");
  await sleep(500);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  try {
    await click(".you-share", "Share offline");
    await waitView("offline");
    await shots("offline", async () => (await shareState()).view === "offline");
  } finally {
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  await js("window.__sbShare.close(), 1");

  // ---- the test hike to the trash, through the app's own Delete ------------------------------------------
  await live(`openHikePage(${JSON.stringify(T)})`, 120_000);
  await click(".you-delete", "Delete the test hike");
  await sleep(2000);
  const after = (await js("Capacitor.Plugins.Recorder.listTracks()")).tracks.map((x) => x.hikeId);
  if (check(!after.includes(T), "the test hike went to the trash through the app")) testHikes.splice(testHikes.indexOf(T), 1);

  const bad = audits.filter((a) => a.fails.length || a.wraps.length || a.overflowX || a.clipped.length);
  const lowest = Math.min(...audits.map((a) => a.min));
  check(audits.length >= 16 && bad.length === 0, "every captured state passes 7:1, wraps, clipping and overflow in the phone's own WebView", `${audits.length} audits, lowest ${lowest.toFixed(2)}:1, ${bad.length} with a failure${bad.length ? `: ${bad.map((a) => a.state).join(", ")}` : ""}`);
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
  console.log(`gate 4 share: ${checks.length - failed} of ${checks.length} checks pass`);
  process.exit(failed ? 1 : 0);
}
