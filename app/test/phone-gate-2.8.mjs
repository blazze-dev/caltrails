// Phone half of job 2.8's gate, for the overseer's batched phone session. Unattended.
//
//   node app/test/phone-gate-2.8.mjs <out dir>
//
// Assumes: the app is installed from main, the packs are pushed (app/test/push-packs.mjs), the
// phone is unlocked and on the cable. Refuses to run unless the Mac routes over Wi-Fi (en0),
// because airplane mode cuts a Mac that is online through the phone's tethering (rule 12).
// Every phone setting it changes (screen stay-on, dark mode, airplane mode) is put back by an
// exit trap. It never uninstalls, clears data, or records a track.
//
// Measures: first-run copy into OPFS (time, bytes, OPFS used), airplane-mode cold start to the
// Map tab drawing trails and contours at z14 over Mount Tamalpais, a 30 s pan's frame rate with
// trails, terrain and contours on (kill line 1), and screenshots of every tab, light and dark.
import { spawnSync } from "node:child_process";
import { PKG, adb, phoneSession, restoreOwner, sleep, snapshotOwner } from "./phone-cdp.mjs";
import { requireFocus } from "../../native/phone/lib.mjs";

const MOUNT_TAM = { center: [-122.5776, 37.9293], zoom: 14 };
const session = phoneSession(process.argv[2], "phone-gate-2.8");
const { OUT, result, save, connect, shot, launch } = session;
let snap = null;

const mapIdle = `(async () => {
  const h = await window.__sb.mapReady;
  const m = h.map;
  if (!m.loaded() || !m.areTilesLoaded()) await new Promise((r) => m.once("idle", r));
  await new Promise((r) => setTimeout(r, 500));
  if (!m.areTilesLoaded()) await new Promise((r) => m.once("idle", r));
  return { ms: Math.round(performance.now()), zoom: +m.getZoom().toFixed(2), center: m.getCenter().toArray().map((n) => +n.toFixed(4)), ...h.rendered() };
})()`;
const storage = `(async () => { const e = await navigator.storage.estimate(); return { usage: e.usage, quota: e.quota }; })()`;

// --- 1. online: first run copies the packs into OPFS ------------------------------------------
{
  result.firstLaunch = await launch();
  const cdp = await connect();
  await cdp.until("window.__sb && window.__sb.packs.state.phase !== 'checking'", 60_000);
  const phase = await cdp.evaluate("window.__sb.packs.state.phase");
  if (phase === "copying") {
    await cdp.until("window.__sb.packs.state.phase !== 'copying' || window.__sb.packs.state.done > 0.2 * window.__sb.packs.state.total", 600_000, 1000);
    shot("explore-copying-light");
  }
  await cdp.until("['ready','missing','failed','space'].includes(window.__sb.packs.state.phase)", 1_800_000, 1000);
  result.copy = await cdp.evaluate(
    "(() => { const s = window.__sb.packs.state; return { phase: s.phase, ms: s.ms, copiedBytes: s.copiedBytes, usage: s.usage, message: s.message, file: s.file && s.file.name }; })()",
  );
  save();
  if (result.copy.phase !== "ready") throw new Error(`packs did not load: ${JSON.stringify(result.copy)}`);
  result.storageAfterCopy = await cdp.evaluate(storage);
  result.opfsOnDisk = spawnSync("adb", ["shell", "run-as", PKG, "du", "-sk", "app_webview"], { encoding: "utf8" }).stdout.trim();
  shot("explore-ready-light");
  // The owner's remembered map view is kept (owner-before.json) and put back at the end.
  snap = await snapshotOwner(cdp, OUT);
  // The cold start below starts from Mount Tamalpais at z14.
  await cdp.evaluate(`localStorage.setItem("sb.map.camera", ${JSON.stringify(JSON.stringify(MOUNT_TAM))})`);
  cdp.close();
}

// --- 2. airplane mode, cold start, Map tab, 30 s pan -----------------------------------------
{
  adb("shell", "cmd connectivity airplane-mode enable");
  await sleep(3000);
  result.airplane = adb("shell", "settings get global airplane_mode_on") === "1";
  result.coldLaunch = await launch();
  const cdp = await connect();
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 60_000, 100);
  result.coldPacksMs = await cdp.evaluate("window.__sb.packs.state.ms");
  await cdp.evaluate("window.__sb.frame.show('map')");
  result.coldMap = await cdp.evaluate(mapIdle, 120_000);
  shot("map-airplane-light");
  // The map restyles on every scheme change: wait for the page to see it, then for the map to
  // settle, so the dark shot is whole and the pan below never measures a restyle.
  const scheme = async (dark) => {
    adb("shell", `cmd uimode night ${dark ? "yes" : "no"}`);
    await cdp.until(`${dark ? "" : "!"}matchMedia("(prefers-color-scheme: dark)").matches`, 10_000, 100);
    await sleep(500);
    await cdp.evaluate(mapIdle, 60_000);
  };
  await scheme(true);
  shot("map-airplane-dark");
  await scheme(false);

  // Pan for 30 s with real touch swipes while the page counts frames.
  const size = adb("shell", "wm size");
  const [w, h] = (size.match(/Override size:\s*(\d+)x(\d+)/) ?? size.match(/Physical size:\s*(\d+)x(\d+)/)).slice(1).map(Number);
  const pan = cdp.evaluate("window.__sb.measurePan(30000)", 60_000);
  const moves = [
    [0.75, 0.55, 0.25, 0.45],
    [0.5, 0.7, 0.5, 0.3],
    [0.25, 0.45, 0.75, 0.55],
    [0.5, 0.3, 0.5, 0.7],
  ];
  const end = Date.now() + 30_000;
  for (let i = 0; Date.now() < end; i++) {
    const [x1, y1, x2, y2] = moves[i % moves.length];
    try {
      requireFocus("a pan swipe"); // never a swipe into another app (2026-11-29)
    } catch (e) {
      // Stop panning and let the gate finish, so the owner's map view and recents are put back.
      result.panInterrupted = e.message;
      break;
    }
    spawnSync("adb", ["shell", "input", "swipe", String(Math.round(x1 * w)), String(Math.round(y1 * h)), String(Math.round(x2 * w)), String(Math.round(y2 * h)), "450"]);
  }
  result.pan = await pan;
  result.panPassesKillLine1 = result.pan.avgFps >= 30;
  result.storageAirplane = await cdp.evaluate(storage);
  cdp.close();
  adb("shell", "cmd connectivity airplane-mode disable");
  await sleep(3000);
}

// --- 3. every tab, light and dark -------------------------------------------------------------
{
  result.relaunch = await launch();
  const cdp = await connect();
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 60_000, 100);
  for (const night of ["no", "yes"]) {
    adb("shell", `cmd uimode night ${night}`);
    await sleep(1500);
    const scheme = night === "yes" ? "dark" : "light";
    result[`prefersDark_${scheme}`] = await cdp.evaluate("matchMedia('(prefers-color-scheme: dark)').matches");
    for (const tab of ["explore", "map", "record", "you"]) {
      await cdp.evaluate(`window.__sb.frame.show('${tab}')`);
      if (tab === "map") {
        await cdp.evaluate(`(async () => { const { map } = await window.__sb.mapReady; map.jumpTo(${JSON.stringify(MOUNT_TAM)}); })()`);
        await cdp.evaluate(mapIdle, 120_000);
      }
      await sleep(600);
      shot(`${tab}-${scheme}`);
    }
    // Location: tap the button and wait for a fix (indoors it may be coarse).
    await cdp.evaluate("window.__sb.frame.show('map')");
    await cdp.evaluate("document.querySelector('.map-locate').click()");
    const fix = await cdp
      .until("document.querySelector('.me-dot') || document.querySelector('.map-banner:not([hidden])')", 30_000)
      .then(() => cdp.evaluate("document.querySelector('.me-dot') ? 'dot' : document.querySelector('.map-banner').dataset.kind"))
      .catch(() => "none");
    result[`location_${scheme}`] = fix;
    await sleep(1500);
    shot(`map-location-${scheme}`);
  }
  cdp.close();
}

if (snap) {
  try {
    result.restored = await restoreOwner(session, snap);
  } catch (e) {
    result.restoreError = String(e);
  }
}
result.pass =
  result.restored?.userData === true &&
  result.restored?.local === true &&
  result.copy?.phase === "ready" &&
  result.airplane === true &&
  result.coldMap?.zoom === 14 &&
  result.coldMap?.trails > 0 &&
  result.coldMap?.contours > 0 &&
  result.panPassesKillLine1 === true;
result.finished = new Date().toISOString();
save();
console.log(JSON.stringify({ ...result, shots: `${result.shots.length} in ${OUT}` }, null, 2));
process.exit(result.pass ? 0 : 1);
