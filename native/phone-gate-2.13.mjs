#!/usr/bin/env node
// Job 2.13 phone gate (the You tab), for the overseer's batched phone session. Assumes the app is
// installed from main, the phone unlocked with the app in front, and the screen kept on.
// Unattended: the document picker is driven through uiautomator.
//
//   node apps/caltrails/native/phone-gate-2.13.mjs [--out <dir for screenshots>]
//
// 1. The You tab lists the owner's two tracks.
// 2. The hike page for 20261128-120158: distance and fix count within 1% of track-report.mjs
//    (run here on the same track, pulled read only).
// 3. Import then export gives the same file: 20261128-120158 exported as GPX into Downloads,
//    imported from the You tab's Import button, the new track exported again; both files hashed.
// 4. On that imported test track only: trim changes the stats, reset; delete with undo; then it
//    goes to the trash so it never counts in the owner's totals.
// 5. Screenshots of the list, the hike page, its profile and splits, trim and the undo message,
//    light and dark. Night mode is switched for the dark set and put back as it was on exit.
// The owner's files are hashed before and after and must not change.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OWNER_TRACKS,
  REMOTE_FILES,
  adb,
  checkReady,
  connectPage,
  guardOwnerData,
  nightMode,
  pause,
  pickInPicker,
  screenshot,
  setNightMode,
  sha256OnPhone,
} from "./phone/lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(tmpdir(), "switchback-phone-2.13");
mkdirSync(out, { recursive: true });
const OWNER = OWNER_TRACKS[0];
let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};

checkReady();
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${REMOTE_FILES}/tracks/${id}.jsonl`, `${REMOTE_FILES}/tracks/${id}.meta.json`]);
const hashesBefore = ownerFiles.map((f) => sha256OnPhone(f));
const night0 = nightMode();
let nightChanged = false;
const restoreNight = () => {
  if (nightChanged) {
    try {
      adb("shell", "cmd", "uimode", "night", night0);
    } catch {}
    nightChanged = false;
  }
};
process.on("exit", restoreNight);

// track-report.mjs on the owner's track, pulled read only into a temporary folder.
const local = join(out, "track");
mkdirSync(local, { recursive: true });
adb("pull", `${REMOTE_FILES}/tracks/${OWNER}.jsonl`, join(local, `${OWNER}.jsonl`));
adb("pull", `${REMOTE_FILES}/tracks/${OWNER}.meta.json`, join(local, `${OWNER}.meta.json`));
const report = execFileSync(process.execPath, [join(HERE, "track-report.mjs"), "--file", join(local, `${OWNER}.jsonl`)], { encoding: "utf8" });
const reportFixes = Number(/Fixes\s+([\d,]+) written/.exec(report)[1].replace(/,/g, ""));
const [, reportSteadyKm] = [...report.matchAll(/([\d.]+) km (?:joining|also skipping)/g)].map((m) => Number(m[1]));

// The owner's user data and settings mirror go to files first; on any exit (Ctrl-C, a dead page,
// an error) night mode goes back, the test track goes to the trash, and both are put back over a
// fresh connection and confirmed. Opening a matched hike fills Completed, so this matters.
const guard = await guardOwnerData(out, "phone gate 2.13");
const made = { downloads: [], testTrack: null };
guard.onCleanup(async (p) => {
  if (made.testTrack) {
    const r = await p.plugin("deleteTrack", { hikeId: made.testTrack });
    console.log(`note  test track ${made.testTrack} to the trash: ${r.ok ? "done" : r.code}`);
    made.testTrack = null;
  }
  for (const d of made.downloads.splice(0)) {
    try {
      adb("shell", "content", "delete", "--uri", d.uri);
    } catch {
      try {
        adb("shell", `rm -f '/sdcard/Download/${d.fileName}'`);
      } catch {}
    }
  }
});
guard.onCleanup(async () => restoreNight());
const page = await connectPage();
const shot = (name) => screenshot(out, `2.13-${name}.png`);
// The same state in dark, then back to light, for states the gate passes through only once.
const shotDark = (name) => {
  nightChanged = true;
  setNightMode("yes");
  shot(`${name}-dark`);
  setNightMode("no");
};
const js = (expr, timeout) => page.evaluate(expr, timeout);
const settle = async () => {
  await js(`(async () => { for (let i = 0; i < 300 && document.querySelector(".panel-you")?.dataset.ready !== "true"; i++) await new Promise((r) => setTimeout(r, 100)); await window.__sbYou?.idle(); await window.__sbYouMapsIdle?.(); })()`, 60_000);
  pause(500);
};
const waitFor = (cond, label, ms = 30_000) =>
  js(`(async () => { for (let i = 0; i < ${ms / 100}; i++) { if (${cond}) return true; await new Promise((r) => setTimeout(r, 100)); } throw new Error(${JSON.stringify(`timed out: ${label}`)}); })()`, ms + 5000);
const stats = () => js(`({ ...document.querySelector(".you-stats")?.dataset })`);
const scrollTo = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "start" }), 1`);

try {
  // Light first, whatever the owner runs: a shot named light must be light (found 2026-11-29).
  nightChanged = true;
  setNightMode("no");

  // ---- 1. the list ------------------------------------------------------------------------
  await js(`document.querySelector("#tab-you").click(), 1`);
  await settle();
  const st = await js(`window.__sbYou.state()`);
  for (const id of OWNER_TRACKS) {
    const h = st.hikes.find((x) => x.hikeId === id);
    check(!!h?.facts, `the You tab lists the owner's track ${id}`, h?.facts ? `${(h.facts.distanceM / 1000).toFixed(3)} km, ${h.facts.fixes} fixes, climb ${h.facts.climbM.toFixed(0)} m (${h.facts.elevationSource})` : "missing");
  }
  shot("list-light");
  await js(`document.querySelector(".panel-you").scrollTo(0, 99999), 1`);
  pause(400);
  shot("list-rows-light");
  shotDark("list-rows");

  // ---- 2. the owner's hike page against track-report.mjs ---------------------------------------
  await js(`window.__sbYou.open(${JSON.stringify(OWNER)})`);
  await settle();
  const s = await stats();
  const km = Number(s.distanceM) / 1000;
  check(Math.abs(km / reportSteadyKm - 1) <= 0.01, `hike page ${OWNER}: distance within 1% of track-report.mjs`, `${km.toFixed(3)} km against ${reportSteadyKm} km (${((km / reportSteadyKm - 1) * 100).toFixed(3)}%)`);
  check(Math.abs(Number(s.fixes) / reportFixes - 1) <= 0.01, "fix count within 1% of track-report.mjs", `${s.fixes} against ${reportFixes}`);
  console.log(`note  climb ${Number(s.climbM).toFixed(1)} m from ${s.source}, moving ${s.movingS} s`);
  shot("hike-light");
  await scrollTo(".you-profile-section");
  pause(400);
  shot("hike-profile-light");
  await scrollTo(".you-splits");
  pause(300);
  shot("hike-splits-light");
  await js(`window.__sbYou.back(), 1`);

  // ---- 3. import then export gives the same file ---------------------------------------------------
  const a = await page.plugin("exportGpx", { hikeId: OWNER, to: "downloads" });
  if (!a.ok) throw new Error(`exportGpx: ${a.code} ${a.message}`);
  made.downloads.push(a.value);
  await js(`document.querySelector(".you-import").click(), 1`);
  pickInPicker([a.value.fileName], (n) => shot(`import-${n}`));
  await waitFor(`/Imported/.test(document.querySelector(".you-snack-text")?.textContent ?? "")`, "the import message");
  const snackText = await js(`document.querySelector(".you-snack-text").textContent`);
  shot("imported-light");
  shotDark("imported");
  await settle();
  const after = await js(`window.__sbYou.state()`);
  const fresh = after.hikes.filter((h) => h.source === "import" && !st.hikes.some((o) => o.hikeId === h.hikeId));
  made.testTrack = fresh[0]?.hikeId ?? null;
  check(fresh.length === 1 && snackText === "Imported 1 hike", "Import on the You tab adds one hike", `${made.testTrack}, "${snackText}"`);
  if (made.testTrack) {
    const b = await page.plugin("exportGpx", { hikeId: made.testTrack, to: "downloads" });
    if (!b.ok) throw new Error(`exportGpx: ${b.code} ${b.message}`);
    made.downloads.push(b.value);
    const ha = sha256OnPhone(`/sdcard/Download/${a.value.fileName}`);
    const hb = sha256OnPhone(`/sdcard/Download/${b.value.fileName}`);
    check(ha === hb && a.value.bytes === b.value.bytes, "import then export gives the same file", `${a.value.bytes} and ${b.value.bytes} bytes, sha256 ${ha.slice(0, 12)} and ${hb.slice(0, 12)}`);

    // ---- 4. trim, reset, delete with undo: the test track only ---------------------------------
    await js(`window.__sbYou.open(${JSON.stringify(made.testTrack)})`);
    await settle();
    const before = await stats();
    await js(`document.querySelector(".you-trim").click(), 1`);
    await js(`(() => { const s = document.querySelector(".you-r-start"), e = document.querySelector(".you-r-end");
      s.value = String(Math.round(Number(s.max) * 0.25)); s.dispatchEvent(new Event("input"));
      e.value = String(Math.round(Number(e.max) * 0.75)); e.dispatchEvent(new Event("input")); return 1; })()`);
    pause(500);
    shot("trim-light");
    shotDark("trim");
    await js(`document.querySelector(".you-scrim .you-save").click(), 1`);
    await waitFor(`document.querySelector(".you-stats")?.dataset.distanceM !== ${JSON.stringify(before.distanceM)}`, "trimmed stats");
    await settle();
    const trimmed = await stats();
    check(Number(trimmed.distanceM) < Number(before.distanceM), "trim changes the stats, on the test track", `${(before.distanceM / 1000).toFixed(3)} km to ${(trimmed.distanceM / 1000).toFixed(3)} km, ${before.fixes} to ${trimmed.fixes} fixes`);
    await js(`document.querySelector(".you-trim").click(), 1`);
    await js(`document.querySelector(".you-scrim .you-reset").click(), 1`);
    await waitFor(`document.querySelector(".you-stats")?.dataset.distanceM === ${JSON.stringify(before.distanceM)}`, "the full track back");
    await settle();
    check(true, "reset puts the full test track back", `${(before.distanceM / 1000).toFixed(3)} km`);

    await js(`document.querySelector(".you-delete").click(), 1`);
    await waitFor(`!document.querySelector(".you-snack").hidden && !document.querySelector('.you-row[data-hike=${JSON.stringify(made.testTrack)}]')`, "the deleted message");
    shot("deleted-light");
    shotDark("deleted");
    await js(`document.querySelector(".you-snack button").click(), 1`);
    await waitFor(`!!document.querySelector('.you-row[data-hike=${JSON.stringify(made.testTrack)}]')`, "the restored row");
    check(true, "delete then undo, on the test track", "row gone with Hike deleted and Undo, then back");
  }

  // ---- 5. dark ------------------------------------------------------------------------------
  nightChanged = true;
  setNightMode("yes");
  await settle();
  await js(`window.__sbYou.back(), document.querySelector(".panel-you").scrollTo(0, 0), 1`);
  pause(800);
  shot("list-dark");
  await js(`window.__sbYou.open(${JSON.stringify(OWNER)})`);
  await settle();
  shot("hike-dark");
  await scrollTo(".you-profile-section");
  pause(400);
  shot("hike-profile-dark");
  await scrollTo(".you-splits");
  pause(300);
  shot("hike-splits-dark");
  await js(`window.__sbYou.back(), 1`);
  restoreNight();
} catch (e) {
  failed++;
  console.log(`FAIL  ${e.message}`);
  try {
    shot("failure");
  } catch {}
} finally {
  page.close();
}
// Night mode back, test track to the trash, Downloads files gone, user data and mirror put back.
if (!(await guard.restore())) failed++;

const hashesAfter = ownerFiles.map((f) => sha256OnPhone(f));
check(hashesAfter.every((h, i) => h === hashesBefore[i]), "the owner's two tracks and meta files are byte for byte unchanged", `${ownerFiles.length} files hashed before and after`);
console.log(`night mode back to: ${nightMode()} (was ${night0})`);
console.log(`screenshots: ${out}`);
console.log(failed ? `phone gate 2.13: ${failed} FAILED` : "phone gate 2.13: pass");
process.exit(failed ? 1 : 0);
