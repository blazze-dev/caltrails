#!/usr/bin/env node
// Pulls a recorded hike off the phone over adb and prints the job 0.4 gate numbers: fixes
// against expected, longest gap, distance, battery used, and whether pressure was recorded.
//
//   node apps/caltrails/native/track-report.mjs [hikeId] [--route-km 8.4] [--serial <id>]
//   node apps/caltrails/native/track-report.mjs --file path/to/<hikeId>.jsonl [--route-km 8.4]
//
// With no hikeId it takes the newest track on the phone. Tracks are copied into
// native/tracks/ (ignored by git: they hold your location). --route-km is the known length of
// the route walked; with it the report gives the distance error against kill line 2.
//
// Distance: fixes with accuracy worse than 30 m (or none) are dropped, the rule HANDOFF sets for
// Phase 3, and the rest are joined with haversine. A second figure also skips any step shorter
// than the fix's own accuracy (5 m at least), which removes GPS jitter while standing still.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "com.reductivist.switchback";
const REMOTE_DIR = `/sdcard/Android/data/${PACKAGE}/files/tracks`;
const HERE = dirname(fileURLToPath(import.meta.url));
const LOCAL_DIR = join(HERE, "tracks");
const MAX_ACCURACY_M = 30;
const MIN_STEP_M = 5;
const LOST_LIMIT = 0.01; // kill line 2: more than 1% of fixes lost
const DISTANCE_LIMIT = 0.03; // kill line 2: more than 3% off a known distance

function parseArgs(argv) {
  const args = { hikeId: null, routeKm: null, serial: null, file: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--route-km") args.routeKm = Number(argv[++i]);
    else if (a === "--serial") args.serial = argv[++i];
    else if (a === "--file") args.file = argv[++i];
    else if (a === "-h" || a === "--help") {
      console.log("usage: track-report.mjs [hikeId] [--route-km <km>] [--serial <id>] [--file <path.jsonl>]");
      process.exit(0);
    } else if (!a.startsWith("--")) args.hikeId = a;
    else throw new Error(`unknown option ${a}`);
  }
  if (args.routeKm !== null && !(args.routeKm > 0)) throw new Error("--route-km needs a distance in km");
  return args;
}

function adbPath() {
  const sdk = join(process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk"), "platform-tools/adb");
  return existsSync(sdk) ? sdk : "adb";
}

function adb(serial, ...args) {
  const full = serial ? ["-s", serial, ...args] : args;
  return execFileSync(adbPath(), full, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** Copies the track and its meta file off the phone; returns the local track path. */
function pull(serial, hikeId) {
  if (!hikeId) {
    const names = adb(serial, "shell", "ls", "-t", REMOTE_DIR)
      .split(/\s+/)
      .filter((n) => n.endsWith(".jsonl"));
    if (!names.length) throw new Error(`no tracks in ${REMOTE_DIR}`);
    hikeId = names[0].replace(/\.jsonl$/, "");
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(hikeId)) throw new Error(`not a hike id: ${hikeId}`);
  mkdirSync(LOCAL_DIR, { recursive: true });
  const track = join(LOCAL_DIR, `${hikeId}.jsonl`);
  adb(serial, "pull", `${REMOTE_DIR}/${hikeId}.jsonl`, track);
  try {
    adb(serial, "pull", `${REMOTE_DIR}/${hikeId}.meta.json`, join(LOCAL_DIR, `${hikeId}.meta.json`));
  } catch {
    // An older track may have no meta file; the report says what it cannot work out.
  }
  return track;
}

function haversine(a, b) {
  const R = 6371008.8; // mean Earth radius, metres
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const n0 = (n) => Math.round(n).toLocaleString("en-US");
const pct = (n, digits = 1) => `${(n * 100).toFixed(digits)}%`;
const clock = (ms) => new Date(ms).toTimeString().slice(0, 8);
const signed = (n) => `${n >= 0 ? "+" : ""}${pct(n)}`;

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function report(trackPath, routeKm) {
  const hikeId = basename(trackPath).replace(/\.jsonl$/, "");
  const metaPath = join(dirname(trackPath), `${hikeId}.meta.json`);
  const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : {};
  const interval = meta.intervalMs ?? 2000;

  const fixes = [];
  let malformed = 0;
  for (const line of readFileSync(trackPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      if (typeof f.t === "number" && typeof f.lat === "number" && typeof f.lon === "number") fixes.push(f);
      else malformed++;
    } catch {
      malformed++;
    }
  }
  if (!fixes.length) throw new Error(`${trackPath} holds no fixes`);

  const first = fixes[0];
  const last = fixes[fixes.length - 1];
  const start = meta.startedAt ?? first.t;
  const stop = meta.stoppedAt ?? last.t;
  const expected = Math.max(1, Math.floor((stop - start) / interval));
  const expectedInner = Math.floor((last.t - first.t) / interval) + 1;
  // Missing fixes are counted from the gaps, so extra or doubled fixes cannot hide a hole:
  // a gap of n intervals is n - 1 missing fixes. The stretches before the first fix and after
  // the last one count the same way.
  const missingIn = (gap) => Math.max(0, Math.round(gap / interval) - 1);
  let missing = missingIn(first.t - start) + missingIn(stop - last.t);

  let longest = 0;
  let longestAt = first.t;
  let over5 = 0;
  let over30 = 0;
  let backwards = 0;
  for (let i = 1; i < fixes.length; i++) {
    const gap = fixes[i].t - fixes[i - 1].t;
    missing += missingIn(gap);
    if (gap <= 0) backwards++;
    if (gap > 5000) over5++;
    if (gap > 30000) over30++;
    if (gap > longest) {
      longest = gap;
      longestAt = fixes[i - 1].t;
    }
  }

  const good = fixes.filter((f) => typeof f.acc === "number" && f.acc <= MAX_ACCURACY_M);
  let distance = 0;
  let distanceSteady = 0;
  for (let i = 1; i < good.length; i++) distance += haversine(good[i - 1], good[i]);
  let anchor = good[0];
  for (let i = 1; i < good.length; i++) {
    const step = haversine(anchor, good[i]);
    if (step >= Math.max(MIN_STEP_M, good[i].acc)) {
      distanceSteady += step;
      anchor = good[i];
    }
  }

  const lost = Math.min(1, missing / expected);
  const acc = fixes.map((f) => f.acc).filter((a) => typeof a === "number");
  const hPa = fixes.map((f) => f.hPa).filter((p) => typeof p === "number");
  const hours = (stop - start) / 3_600_000;

  const out = [];
  const row = (label, text) => out.push(`${label.padEnd(15)}${text}`);
  out.push(`Track ${hikeId}${meta.device ? ` (${meta.device}, Android SDK ${meta.sdk})` : ""}`);
  const shown = relative(process.cwd(), trackPath);
  out.push(`File ${shown.startsWith("..") ? trackPath : shown}, ${n0(statSync(trackPath).size)} bytes`);
  out.push("");
  row("Recorded", `${clock(start)} to ${clock(stop)}, ${hours.toFixed(2)} h${meta.stoppedAt ? "" : " (no stop recorded, ends at the last fix)"}`);
  row("Fixes", `${n0(fixes.length)} written, ${n0(expected)} expected at ${interval / 1000} s from start to stop`);
  row("", `${n0(missing)} missing, counted from the gaps (${pct(lost)} of expected)`);
  row("", `${n0(fixes.length)} of ${n0(expectedInner)} expected between the first and last fix`);
  row("First fix", `${((first.t - start) / 1000).toFixed(1)} s after start`);
  row("Longest gap", `${(longest / 1000).toFixed(1)} s, after the fix at ${clock(longestAt)}; gaps over 5 s: ${over5}, over 30 s: ${over30}`);
  if (backwards) row("", `${backwards} fixes not later than the one before`);
  if (malformed) row("", `${malformed} lines unreadable and skipped`);
  row("Accuracy", `median ${median(acc)?.toFixed(1) ?? "?"} m; ${n0(fixes.length - good.length)} fixes worse than ${MAX_ACCURACY_M} m or without accuracy, left out of distance`);
  row("Distance", `${(distance / 1000).toFixed(3)} km joining fixes with accuracy ${MAX_ACCURACY_M} m or better`);
  row("", `${(distanceSteady / 1000).toFixed(3)} km also skipping steps shorter than the fix accuracy (${MIN_STEP_M} m at least)`);
  let distanceOk = null;
  if (routeKm) {
    const e1 = distance / 1000 / routeKm - 1;
    const e2 = distanceSteady / 1000 / routeKm - 1;
    distanceOk = Math.abs(e1) <= DISTANCE_LIMIT;
    row("Known route", `${routeKm} km: ${signed(e1)} (all good fixes), ${signed(e2)} (jitter skipped)`);
  }
  if (meta.batteryStart != null) {
    const end = meta.batteryStop ?? meta.batteryLast;
    const endNote = meta.batteryStop != null ? "" : meta.batteryLast != null ? ` (last sample ${clock(meta.batteryLastAt)}, no stop)` : "";
    // The rate uses the time of the reading it ends on, not the end of the track.
    const endAt = meta.batteryStop != null ? meta.stoppedAt : meta.batteryLastAt;
    if (end != null && endAt > start) {
      const used = meta.batteryStart - end;
      const batteryHours = (endAt - start) / 3_600_000;
      row("Battery", `${meta.batteryStart}% to ${end}%${endNote}: ${used} points, ${(used / batteryHours).toFixed(1)} per hour`);
    } else row("Battery", `${meta.batteryStart}% at start, no later reading`);
    if (meta.pluggedStart || meta.pluggedStop) row("", "on a charger during the recording, so this says nothing about battery use");
  } else row("Battery", "no meta file, not recorded");
  row(
    "Barometer",
    `${meta.barometer ?? (hPa.length ? "present" : "none reported")}; hPa on ${n0(hPa.length)} of ${n0(fixes.length)} fixes` +
      (hPa.length ? ` (${Math.min(...hPa).toFixed(2)} to ${Math.max(...hPa).toFixed(2)})` : ""),
  );
  if (meta.restarts) row("Restarts", `${meta.restarts} (the service came back after the process was killed)`);
  if (meta.writeErrors) row("Write errors", String(meta.writeErrors));
  out.push("");
  const lostOk = lost <= LOST_LIMIT;
  out.push(
    `Kill line 2: fixes missing ${pct(lost)} (limit ${pct(LOST_LIMIT, 0)}) ${lostOk ? "pass" : "FAIL"}; ` +
      (distanceOk === null ? "distance needs --route-km" : `distance ${distanceOk ? "pass" : "FAIL"} (limit ${pct(DISTANCE_LIMIT, 0)})`),
  );
  console.log(out.join("\n"));
}

try {
  const args = parseArgs(process.argv.slice(2));
  const track = args.file ?? pull(args.serial, args.hikeId);
  report(track, args.routeKm);
} catch (err) {
  console.error(`track-report: ${err.message}`);
  process.exit(1);
}
