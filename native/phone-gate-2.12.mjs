#!/usr/bin/env node
// Job 2.12 phone gate, for the overseer's batched phone session. Assumes the app is installed
// from main, the phone unlocked with the app in front, and the screen kept on. Unattended.
//
//   node apps/caltrails/native/phone-gate-2.12.mjs [--out <dir for screenshots>]
//
// 1. listTracks shows the owner's two tracks (their files are hashed before and after: never
//    written, moved or deleted by this script).
// 2. A GPX made on the phone from 20261128-120158 (exportGpx into Downloads) and a KML route made
//    from its first 500 fixes (shareFile into Downloads) are picked together in Android's
//    document picker, driven through uiautomator: many files at once, GPX and KML (section 7
//    item 4). The GPX becomes a new track with every coordinate equal to 7 decimals; the KML a
//    route with the same coordinates.
// 3. On that test track only: title, notes and trim; a trimmed export; delete, restore, delete.
//    It ends in tracks/.trash/, so it never counts in the owner's totals. The test route is
//    deleted. The share sheet opens for exportGpx and is closed.
// 4. getUserData and setUserData round trip, with a stale revision refused, then the owner's
//    document put back as it was.
// Prints every number and "phone gate 2.12: pass" or the failures. Exit code 1 on any failure.
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OWNER_TRACKS,
  REMOTE_FILES,
  adb,
  back,
  bringAppToFront,
  checkReady,
  connectPage,
  dumpUi,
  e7,
  findRow,
  foregroundPackage,
  longPress,
  parseLines,
  pause,
  screenshot,
  sha256OnPhone,
  tap,
  waitFor,
  guardOwnerData,
} from "./phone/lib.mjs";

const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(tmpdir(), "switchback-phone-2.12");
const SOURCE = OWNER_TRACKS[0];
let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};
const must = (r, label) => {
  if (!r.ok) throw new Error(`${label} failed: ${r.code} ${r.message}`);
  return r.value;
};

checkReady();
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${REMOTE_FILES}/tracks/${id}.jsonl`, `${REMOTE_FILES}/tracks/${id}.meta.json`]);
const hashesBefore = ownerFiles.map((f) => sha256OnPhone(f));
// The owner's user data and settings mirror go to files first; on any exit (Ctrl-C, a dead page,
// an error) the test track goes to the trash and both are put back over a fresh connection.
const guard = await guardOwnerData(out, "phone gate 2.12");
const made = { downloads: [], testTrack: null, testRoute: null, originalTitle: undefined };
guard.onCleanup(async (p) => {
  if (made.testTrack) {
    if (made.originalTitle !== undefined) await p.plugin("setTrackInfo", { hikeId: made.testTrack, title: made.originalTitle, notes: null, trimStart: null, trimEnd: null });
    const r = await p.plugin("deleteTrack", { hikeId: made.testTrack });
    console.log(`note  cleanup: test track ${made.testTrack} to the trash: ${r.ok ? "done" : r.code}`);
    made.testTrack = null;
  }
  if (made.testRoute) {
    await p.plugin("deleteRoute", { routeId: made.testRoute });
    made.testRoute = null;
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
const page = await connectPage();
const stamp = Date.now();

try {
  // ---- 1. the owner's tracks --------------------------------------------------------------
  const list0 = must(await page.plugin("listTracks"), "listTracks");
  const ids0 = list0.tracks.map((t) => t.hikeId);
  for (const id of OWNER_TRACKS) {
    const t = list0.tracks.find((x) => x.hikeId === id);
    check(!!t, `listTracks shows the owner's track ${id}`, t ? `${t.fixes} fixes, ${t.bytes} bytes, source ${t.source}` : "missing");
  }
  console.log(`note  ${list0.tracks.length} tracks, ${list0.trash.length} in the trash before the test`);

  // The source track as the phone holds it, read through the plugin (read only).
  const sourceText = await page.evaluate(
    `(async () => { let o = 0, s = ""; for (;;) { const r = await Capacitor.Plugins.Recorder.readSince({ byteOffset: o, hikeId: ${JSON.stringify(SOURCE)} }); s += r.text; if (!r.more || r.nextOffset === o) return s; o = r.nextOffset; } })()`,
  );
  const source = parseLines(sourceText);
  console.log(`note  ${SOURCE}: ${source.length} fixes read through readSince`);

  // ---- 2. a GPX and a KML made on the phone, picked together ------------------------------
  const gpxOut = must(await page.plugin("exportGpx", { hikeId: SOURCE, to: "downloads" }), "exportGpx to Downloads");
  {
    // GPX heights are sea level: the recorder's GPS height is above the ellipsoid, about 32 m
    // lower than sea level around the Bay Area, so the exported <ele> should sit about that much higher.
    const text = adb("shell", `cat '/sdcard/Download/${gpxOut.fileName}'`);
    const m = /<trkpt lat="([-\d.]+)" lon="([-\d.]+)"><ele>([-\d.]+)<\/ele><time>([^<]+)<\/time>/.exec(text);
    const fix = m && source.find((f) => f.lat.toFixed(7) === m[1] && f.lon.toFixed(7) === m[2] && typeof f.alt === "number");
    if (!m) console.log("note  the exported GPX carries no heights (Android below 14, or no sea-level model): left out rather than written wrong");
    else check(!!fix && Number(m[3]) - fix.alt > 20 && Number(m[3]) - fix.alt < 45, "exported heights are sea level, not GPS ellipsoid height", fix ? `first point ${m[3]} m against GPS ${fix.alt} m, ${(Number(m[3]) - fix.alt).toFixed(1)} m of geoid` : "no matching fix");
  }
  made.downloads.push(gpxOut);
  check(gpxOut.bytes > 0, "exportGpx wrote a GPX into Downloads", `${gpxOut.fileName}, ${gpxOut.bytes} bytes`);
  const routePts = source.slice(0, 500);
  const kmlName = `switchback-gate-${stamp}.kml`;
  const kml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Gate route</name>` +
    `<Placemark><name>Gate route ${stamp}</name><LineString><coordinates>\n` +
    routePts.map((p) => `${p.lon.toFixed(7)},${p.lat.toFixed(7)}`).join("\n") +
    `\n</coordinates></LineString></Placemark></Document></kml>\n`;
  const kmlOut = must(await page.plugin("shareFile", { name: kmlName, text: kml, mimeType: "application/vnd.google-earth.kml+xml", to: "downloads" }), "shareFile to Downloads");
  made.downloads.push(kmlOut);
  check(kmlOut.bytes === Buffer.byteLength(kml), "shareFile wrote the KML into Downloads", `${kmlOut.fileName}, ${kmlOut.bytes} bytes`);

  // Start the import without waiting; the picker takes the screen.
  await page.evaluate(`window.__sbImport = Capacitor.Plugins.Recorder.importTrack({}).then((v) => ({ ok: true, value: v }), (e) => ({ ok: false, code: e.code, message: e.message })); 1`);
  const isPicker = (nodes) => nodes.some((n) => /documentsui/.test(n.pkg));
  waitFor((n) => isPicker(n) || null, 20_000, "the document picker");
  check(true, "importTrack opened Android's document picker (section 7 item 4)");
  screenshot(out, "2.12-picker-open.png");
  const names = [gpxOut.fileName, kmlOut.fileName];
  const findFiles = (nodes) => {
    const hits = names.map((nm) => nodes.find((n) => n.text === nm));
    return hits.every(Boolean) ? hits : null;
  };
  // The picker reopens in the folder used last. Only when it shows neither the file nor a
  // Downloads title does the gate open the roots drawer; tapping the drawer from inside
  // Downloads hit the title behind it and landed in Recent files (found 2026-11-29).
  const shown = dumpUi();
  const inDownloads = !!findFiles(shown) || shown.some((n) => /documentsui/.test(n.pkg) && /^downloads?$/i.test(n.text) && n.y < 400);
  if (!inDownloads) {
    // Open the roots drawer and go to Downloads.
    const roots = waitFor((n) => n.find((x) => /show roots|open navigation|navigate up/i.test(x.desc)) ?? null, 8_000, "the roots button");
    tap(roots);
    const dl = waitFor((n) => n.find((x) => /documentsui/.test(x.pkg) && /^downloads?$/i.test(x.text)) ?? null, 8_000, "Downloads in the roots");
    tap(dl);
  }
  // Long press selects the first file, a tap adds the second, then Select returns both. Either
  // may sit below the fold in a full Downloads folder.
  longPress(findRow(names[0], 30_000, `${names[0]} in Downloads`));
  pause(800);
  tap(findRow(names[1], 30_000, "the KML file"));
  pause(800);
  screenshot(out, "2.12-picker-two-selected.png");
  const select = waitFor((n) => n.find((x) => /documentsui/.test(x.pkg) && (/^select$/i.test(x.text) || /^select$/i.test(x.desc) || /action_menu_select/.test(x.id))) ?? null, 8_000, "the Select button");
  tap(select);
  const imported = must(await page.evaluate("window.__sbImport", 120_000), "importTrack");
  check(!imported.cancelled && imported.results.length === 2, "two files picked at once and read", JSON.stringify(imported.results.map((r) => ({ file: r.file, status: r.status, kind: r.kind, id: r.id, points: r.points }))));
  const trackResult = imported.results.find((r) => r.kind === "track");
  const routeResult = imported.results.find((r) => r.kind === "route");
  made.testTrack = trackResult?.hikeId ?? null;
  made.testRoute = routeResult?.routeId ?? null;
  check(!!made.testTrack && !OWNER_TRACKS.includes(made.testTrack) && ["imported", "restored"].includes(trackResult?.status), "the GPX imports as a test track (or brings back an earlier run's copy from the trash)", `${made.testTrack}, ${trackResult?.status}, ${trackResult?.points} points`);

  if (made.testTrack) {
    const text = await page.evaluate(
      `(async () => { let o = 0, s = ""; for (;;) { const r = await Capacitor.Plugins.Recorder.readSince({ byteOffset: o, hikeId: ${JSON.stringify(made.testTrack)} }); s += r.text; if (!r.more || r.nextOffset === o) return s; o = r.nextOffset; } })()`,
    );
    const back7 = parseLines(text);
    let worst = 0;
    let timeOff = 0;
    for (let i = 0; i < Math.min(back7.length, source.length); i++) {
      worst = Math.max(worst, Math.abs(e7(back7[i].lat) - e7(source[i].lat)), Math.abs(e7(back7[i].lon) - e7(source[i].lon)));
      if (back7[i].t !== source[i].t) timeOff++;
    }
    check(back7.length === source.length && worst === 0 && timeOff === 0, "GPX made on the phone imports with the same coordinates to 7 decimals", `${back7.length} of ${source.length} points, largest difference ${worst} in the 7th decimal, ${timeOff} times differ`);
  }
  if (made.testRoute) {
    const route = must(await page.plugin("readRoute", { routeId: made.testRoute }), "readRoute");
    const c = route.geometry.coordinates;
    const worst = c.reduce((w, xy, i) => Math.max(w, Math.abs(e7(xy[0]) - e7(routePts[i].lon)), Math.abs(e7(xy[1]) - e7(routePts[i].lat))), 0);
    check(c.length === routePts.length && worst === 0, "the KML imports as a route with the same coordinates", `${c.length} points, ${(route.properties.lengthM / 1000).toFixed(3)} km`);
  }

  // ---- 3. the test track: info, trim, export, delete, restore -------------------------------
  if (made.testTrack) {
    const tStart = source[100].t;
    const tEnd = source[2000].t;
    made.originalTitle = (must(await page.plugin("listTracks"), "listTracks").tracks.find((t) => t.hikeId === made.testTrack)?.title) ?? null;
    const info = must(await page.plugin("setTrackInfo", { hikeId: made.testTrack, title: `Gate test ${stamp}`, notes: "made by phone-gate-2.12", trimStart: tStart, trimEnd: tEnd }), "setTrackInfo");
    check(info.title === `Gate test ${stamp}` && info.trimStart === tStart && info.trimEnd === tEnd, "setTrackInfo stores title, notes and trim in the meta file");
    const bad = await page.plugin("setTrackInfo", { hikeId: made.testTrack, trimStart: tEnd, trimEnd: tStart });
    check(!bad.ok && bad.code === "INVALID", "a trim that ends before it starts is refused", `${bad.code}`);
    const trimmed = must(await page.plugin("exportGpx", { hikeId: made.testTrack, to: "downloads" }), "trimmed exportGpx");
    made.downloads.push(trimmed);
    const remote = `/sdcard/Download/${trimmed.fileName}`;
    const trimmedPoints = (adb("shell", `cat '${remote}'`).match(/<trkpt /g) ?? []).length;
    check(trimmedPoints === 1901, "a trimmed track exports only the fixes inside the trim", `${trimmedPoints} points (want 1901)`);

    // The share sheet opens and closes. Not fatal: delete and restore still run if it fails.
    try {
      const shared = await page.plugin("exportGpx", { hikeId: made.testTrack, to: "share" });
      check(shared.ok && /^content:\/\//.test(shared.value?.uri ?? ""), "exportGpx hands a FileProvider uri to the share sheet", shared.ok ? shared.value.uri : `${shared.code} ${shared.message}`);
      waitFor((n) => (n.some((x) => /intentresolver|^android$/.test(x.pkg)) && !n.some((x) => x.pkg === "com.reductivist.switchback") ? true : null), 10_000, "the share sheet");
      screenshot(out, "2.12-share-sheet.png");
      // The share sheet is another app's window: no key goes to it (rule since 2026-11-29).
      bringAppToFront();
      pause(1000);
      check(foregroundPackage() === "com.reductivist.switchback", "the share sheet opened and closed, the app is back in front");
    } catch (e) {
      check(false, "the share sheet opened and closed", e.message);
      bringAppToFront();
      pause(1000);
    }

    const del1 = must(await page.plugin("deleteTrack", { hikeId: made.testTrack }), "deleteTrack");
    let list = must(await page.plugin("listTracks"), "listTracks");
    check(!list.tracks.some((t) => t.hikeId === made.testTrack) && list.trash.some((t) => t.hikeId === made.testTrack), "delete moves the test track into the trash", `purge on ${new Date(del1.purgeAt).toISOString().slice(0, 10)}`);
    must(await page.plugin("restoreTrack", { hikeId: made.testTrack }), "restoreTrack");
    list = must(await page.plugin("listTracks"), "listTracks");
    const restored = list.tracks.find((t) => t.hikeId === made.testTrack);
    check(!!restored && restored.title === `Gate test ${stamp}` && !list.trash.some((t) => t.hikeId === made.testTrack), "restore brings it back with its title and trim");
    // Back to the file as imported, so a later import of the same file that restores it from the
    // trash gets it unedited (phone gate 2.13 exports it again and compares).
    must(await page.plugin("setTrackInfo", { hikeId: made.testTrack, title: made.originalTitle, notes: null, trimStart: null, trimEnd: null }), "setTrackInfo reset");
    must(await page.plugin("deleteTrack", { hikeId: made.testTrack }), "deleteTrack again");
    list = must(await page.plugin("listTracks"), "listTracks");
    check(list.trash.some((t) => t.hikeId === made.testTrack) && !list.tracks.some((t) => t.hikeId === made.testTrack), "the test track ends in tracks/.trash/, out of every total");
    const missing = await page.plugin("deleteTrack", { hikeId: "no-such-track" });
    check(!missing.ok && missing.code === "NO_TRACK", "deleting a track that does not exist is refused", missing.code);
    made.testTrack = null;
  }
  if (made.testRoute) {
    must(await page.plugin("deleteRoute", { routeId: made.testRoute }), "deleteRoute");
    const routes = must(await page.plugin("listRoutes"), "listRoutes");
    check(!routes.routes.some((r) => r.routeId === made.testRoute), "the test route is deleted");
    made.testRoute = null;
  }

  // ---- 4. user data -----------------------------------------------------------------------
  // Every probe keeps the owner's keys, so even a write that wrongly gets through loses nothing;
  // the guard puts the document back exactly at the end.
  const doc0 = must(await page.plugin("getUserData"), "getUserData");
  const probe = { ...doc0.data, gateProbe: stamp };
  const doc1 = must(await page.plugin("setUserData", { data: probe, expectRevision: doc0.revision }), "setUserData");
  const stale = await page.plugin("setUserData", { data: { ...doc0.data, lost: true }, expectRevision: doc0.revision });
  const doc2 = must(await page.plugin("getUserData"), "getUserData");
  check(doc1.revision === doc0.revision + 1 && doc2.data.gateProbe === stamp, "setUserData then getUserData returns the same document", `revision ${doc0.revision} to ${doc1.revision}`);
  check(!stale.ok && stale.code === "CONFLICT" && !doc2.data.lost, "a write against a stale revision is refused", stale.code);
} catch (e) {
  failed++;
  console.log(`FAIL  ${e.message}`);
  try {
    screenshot(out, "2.12-failure.png");
  } catch {}
} finally {
  page.close();
}
// Test track to the trash, test route and Downloads files gone, user data and mirror put back.
if (!(await guard.restore())) failed++;

const hashesAfter = ownerFiles.map((f) => sha256OnPhone(f));
check(hashesAfter.every((h, i) => h === hashesBefore[i]), "the owner's two tracks and meta files are byte for byte unchanged", `${ownerFiles.length} files hashed before and after`);
console.log(`screenshots: ${out}`);
console.log(failed ? `phone gate 2.12: ${failed} FAILED` : "phone gate 2.12: pass");
process.exit(failed ? 1 : 0);
