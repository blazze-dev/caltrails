// Phone half of job 2.11's gate, for the overseer's batched phone session. Unattended.
//
//   node app/test/phone-gate-2.11.mjs <out dir> [apk path]
//
// Assumes the app is installed from main and the pack is in OPFS. It keeps a copy of the owner's
// user-data document first and writes it back at the end, so the owner's lists and settings are
// as they were. In between it saves and unsaves a hike from a card and from the trail page, makes
// a test list with a hike in it, force-stops the app and checks the list is there, reinstalls the
// same APK with `adb install -r` (never an uninstall) and checks again, with screenshots.
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, phoneSession, restoreOwner, sleep, snapshotOwner } from "./phone-cdp.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2);
const apk = resolve(args[1] ?? join(HERE, "..", "..", "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk"));
const TEST_LIST = "Phone gate test list";
const session = phoneSession(args[0], "phone-gate-2.11");
const { OUT, result, save, connect, shot, launch } = session;
const plugin = "window.Capacitor.Plugins.Recorder";

const ready = async (cdp) => {
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 120_000, 100);
  await cdp.until("document.querySelector('.list-results .card')", 60_000);
};
const sheetToggle = (cdp, name) =>
  cdp.evaluate(`(async () => { const row = [...document.querySelectorAll('.sheet .save-row')].find((r) => r.textContent.includes(${JSON.stringify(name)})); row.click(); await new Promise((r) => setTimeout(r, 600)); })()`);
const sheetDone = (cdp) => cdp.evaluate("(async () => { document.querySelector('.sheet [data-act=\"done\"]').click(); await new Promise((r) => setTimeout(r, 400)); })()");
const listNames = (cdp) => cdp.evaluate(`${plugin}.getUserData().then((d) => (d.data.lists || []).map((l) => l.name + ':' + l.hikes.length))`);

let snap = null;
let cdp = null;
try {
  await launch();
  cdp = await connect();
  await ready(cdp);
  // The owner's document and app state, on disk before anything changes (owner-before.json).
  snap = await snapshotOwner(cdp, OUT);
  result.originalRevision = snap.userData.revision;

  // From a card: save, unsave, then into a new test list.
  await cdp.evaluate("document.querySelector('.list-results .card .card-save').click()");
  await cdp.until("document.querySelector('.sheet .save-row')", 10_000);
  await sheetToggle(cdp, "Saved");
  await sheetDone(cdp);
  result.cardSaved = await cdp.evaluate("document.querySelector('.list-results .card .card-save').getAttribute('aria-pressed') === 'true'");
  await cdp.evaluate("document.querySelector('.list-results .card .card-save').click()");
  await cdp.until("document.querySelector('.sheet .save-row')", 10_000);
  await sheetToggle(cdp, "Saved");
  await cdp.evaluate(`(async () => { const i = document.querySelector('.sheet .new-list .field-input'); i.value = ${JSON.stringify(TEST_LIST)}; document.querySelector('.sheet .new-list button[type="submit"]').click(); await new Promise((r) => setTimeout(r, 800)); })()`);
  await sheetDone(cdp);
  // The card's hike left Saved and sits in the test list.
  result.cardMoved = await cdp.evaluate(`(async () => {
    const name = document.querySelector('.list-results .card .card-name').textContent;
    const d = await ${plugin}.getUserData();
    const saved = d.data.lists.find((l) => l.id === 'saved');
    const test = d.data.lists.find((l) => l.name === ${JSON.stringify(TEST_LIST)});
    return !saved.hikes.some((h) => h.name === name) && Boolean(test && test.hikes.some((h) => h.name === name));
  })()`);

  // From the trail page: save, then unsave.
  await cdp.evaluate("document.querySelectorAll('.list-results .card .card-open')[1].click()");
  await cdp.until("document.querySelector('.trail-layer .trail-actions')", 30_000);
  await cdp.evaluate("document.querySelector('[data-trail=\"save\"]').click()");
  await cdp.until("document.querySelector('.sheet .save-row')", 10_000);
  await sheetToggle(cdp, "Saved");
  await sheetDone(cdp);
  result.trailSaved = await cdp.evaluate("document.querySelector('[data-trail=\"save\"]').getAttribute('aria-pressed') === 'true'");
  await cdp.evaluate("document.querySelector('[data-trail=\"save\"]').click()");
  await cdp.until("document.querySelector('.sheet .save-row')", 10_000);
  await sheetToggle(cdp, "Saved");
  await sheetDone(cdp);
  result.trailUnsaved = await cdp.evaluate("document.querySelector('[data-trail=\"save\"]').getAttribute('aria-pressed') === 'false'");
  await cdp.evaluate("document.querySelector('[data-trail=\"back\"]').click()");
  result.listsBefore = await listNames(cdp);
  await cdp.evaluate("window.__sb.openLists()");
  await sleep(1200);
  shot("lists-index-light");
  adb("shell", "cmd uimode night yes");
  await sleep(1200);
  shot("lists-index-dark");
  adb("shell", "cmd uimode night no");
  await sleep(800);
  cdp.close();

  // A force stop, then a reinstall with -r: the test list is still there.
  await launch();
  cdp = await connect();
  await ready(cdp);
  result.listsAfterForceStop = await listNames(cdp);
  cdp.close();
  const install = adb("install", "-r", apk);
  result.reinstall = /Success/.test(install);
  await launch();
  cdp = await connect();
  await ready(cdp);
  result.listsAfterReinstall = await listNames(cdp);
  await cdp.evaluate("window.__sb.openLists()");
  await sleep(1200);
  shot("lists-index-after-reinstall-light");
  adb("shell", "cmd uimode night yes");
  await sleep(1500);
  shot("lists-index-after-reinstall-dark");
  adb("shell", "cmd uimode night no");
  result.pass =
    result.cardSaved &&
    result.cardMoved &&
    result.trailSaved &&
    result.trailUnsaved &&
    result.reinstall &&
    result.listsBefore.some((l) => l.startsWith(`${TEST_LIST}:1`)) &&
    result.listsAfterForceStop.some((l) => l.startsWith(`${TEST_LIST}:1`)) &&
    result.listsAfterReinstall.some((l) => l.startsWith(`${TEST_LIST}:1`));
} finally {
  // Put everything back over a fresh launch and connection, and confirm it by reading it back.
  cdp?.close();
  if (snap) {
    try {
      result.restored = await restoreOwner(session, snap);
    } catch (e) {
      result.restoreError = String(e);
    }
  }
  result.finished = new Date().toISOString();
  save();
  console.log(JSON.stringify({ ...result, shots: `${result.shots.length} in ${OUT}` }, null, 2));
}
const restored = result.restored?.userData === true && result.restored?.local === true;
if (!restored) console.log(`phone gate 2.11: the owner's data was NOT confirmed restored; ${OUT}/owner-before.json holds it`);
process.exit(result.pass && restored ? 0 : 1);
