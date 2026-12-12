#!/usr/bin/env node
// Gate for app/src/shared: units and stats against a real track and native/track-report.mjs.
//
//   node apps/caltrails/app/src/shared/test/check-stats.mjs [--track <file.jsonl>] [--terrain <pack>]
//
// Defaults: the owner's track 20261128-120158 as pulled by `npm run track` into native/tracks/
// (read only, never changed), and pipeline/out/norcal/norcal-terrain.pmtiles. Node 22.18 or later
// runs the TypeScript modules directly (type stripping). Exit code 1 when any check fails.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../.."); // apps/caltrails
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const trackPath = opt("--track", join(APP, "native/tracks/20261128-120158.jsonl"));
const terrainPath = opt("--terrain", join(APP, "pipeline/out/norcal/norcal-terrain.pmtiles"));

const stats = await import(join(HERE, "../stats.ts"));
const units = await import(join(HERE, "../units.ts"));
const { computeStats, parseTrack, TrackStatsAccumulator, pressureAltitudeM, splitsFor } = stats;

let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};
const within = (a, b, frac) => Math.abs(a - b) <= Math.abs(b) * frac;
const pct = (a, b) => `${(((a - b) / b) * 100).toFixed(3)}%`;

// 1. Units: one place every screen formats through.
const eq = (got, want, label) => check(got === want, `units ${label}`, got === want ? got : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const N = " ";
eq(units.getUnits(), "imperial", "default");
eq(units.formatDistance(1609.344), `1.0${N}mi`, "1 mile");
eq(units.formatDistance(400), `0.25${N}mi`, "400 m");
eq(units.formatDistance(15827), `9.8${N}mi`, "15.8 km");
eq(units.formatDistance(250000), `155${N}mi`, "250 km");
eq(units.formatDistance(30, "imperial", { small: true }), `100${N}ft`, "30 m small");
eq(units.formatElevation(1000), `3,281${N}ft`, "1000 m");
eq(units.formatDuration(9000), `2${N}h 30${N}min`, "2.5 h");
eq(units.formatDuration(10800), `3${N}h`, "3 h");
eq(units.formatDuration(2700), `45${N}min`, "45 min");
eq(units.formatDuration(6984, "clock"), "1:56:24", "clock");
eq(units.formatDuration(725, "clock"), "12:05", "clock under an hour");
eq(units.formatPace(1112 / 1609.344), "18:32/mi", "pace");
eq(units.formatPace(null), null, "no pace");
eq(units.formatTemperature(18), "64°F", "temperature");
eq(units.formatSpeed(4.4704), `10${N}mph`, "speed");
let heard = null;
const stop = units.onUnitsChange((u) => (heard = u));
units.setUnits("metric");
eq(heard, "metric", "listener told");
eq(units.formatDistance(15827), `15.8${N}km`, "metric distance");
eq(units.formatElevation(1000), `1,000${N}m`, "metric height");
eq(units.formatPace(1112 / 1609.344), "11:31/km", "metric pace");
eq(units.formatTemperature(18), "18°C", "metric temperature");
units.setUnits("imperial");
stop();

// 2. The real track against track-report.mjs.
if (!existsSync(trackPath)) {
  console.log(`FAIL  no track at ${trackPath}; pull it read only with: npm --prefix ${APP} run track -- 20261128-120158`);
  process.exit(1);
}
const report = execFileSync(process.execPath, [join(APP, "native/track-report.mjs"), "--file", trackPath], { encoding: "utf8" });
const reportFixes = Number(report.match(/Fixes\s+([\d,]+) written/)[1].replace(/,/g, ""));
const [reportAllKm, reportSteadyKm] = [...report.matchAll(/([\d.]+) km (?:joining|also skipping)/g)].map((m) => Number(m[1]));
const metaPath = trackPath.replace(/\.jsonl$/, ".meta.json");
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : {};
const { fixes, malformed } = parseTrack(readFileSync(trackPath, "utf8"));
const base = { startedAt: meta.startedAt, stoppedAt: meta.stoppedAt };
const plain = computeStats(fixes, base);

console.log(`\ntrack ${trackPath.split("/").pop()}: ${fixes.length} fixes, ${malformed} unreadable`);
check(within(plain.fixes, reportFixes, 0.01), "fix count within 1% of track-report", `${plain.fixes} against ${reportFixes} (${pct(plain.fixes, reportFixes)})`);
check(within(plain.distanceM / 1000, reportSteadyKm, 0.01), "distanceM within 1% of track-report (jitter skipped)", `${(plain.distanceM / 1000).toFixed(3)} km against ${reportSteadyKm} km (${pct(plain.distanceM / 1000, reportSteadyKm)})`);
check(within(plain.distanceAllM / 1000, reportAllKm, 0.01), "distanceAllM within 1% of track-report (all good fixes)", `${(plain.distanceAllM / 1000).toFixed(3)} km against ${reportAllKm} km (${pct(plain.distanceAllM / 1000, reportAllKm)})`);

// 3. Terrain correction, with the pipeline's own sampler on the terrain pack.
let terrainAt = null;
let terrain = null;
if (existsSync(terrainPath)) {
  const { Terrain } = await import(join(APP, "pipeline/lib/terrain.mjs"));
  terrain = new Terrain(terrainPath, 12);
  const keys = new Set(fixes.map((f) => terrain.tileOf(f.lon, f.lat)));
  await terrain.loadAll(keys);
  terrainAt = (lat, lon) => terrain.sampleLoaded(lon, lat);
} else console.log(`note  no terrain pack at ${terrainPath}; terrain checks skipped`);

const rows = [["plain (barometer)", plain]];
let corrected = null;
if (terrainAt) {
  corrected = computeStats(fixes, { ...base, terrainAt });
  rows.push(["barometer+terrain", corrected]);
  rows.push(["terrain only", computeStats(fixes.map(({ hPa, ...f }) => f), { ...base, terrainAt })]);
}
rows.push(["gps altitude only", computeStats(fixes.map(({ hPa, ...f }) => f), base)]);
console.log("\nsource              climb m  descent m  high m  low m  moving    total     pace /mi  mi splits");
for (const [label, s] of rows) {
  const r = (n) => (n == null ? "-" : n.toFixed(1));
  console.log(
    `${label.padEnd(19)} ${r(s.climbM).padStart(7)}  ${r(s.descentM).padStart(9)}  ${r(s.highPointM).padStart(6)}  ${r(s.lowPointM).padStart(5)}  ` +
      `${units.formatDuration(s.movingS, "clock").padEnd(8)}  ${units.formatDuration(s.totalS, "clock").padEnd(8)}  ${(units.formatPace(s.paceSPerM) ?? "-").padEnd(8)}  ${splitsFor(s, "imperial").length}`,
  );
}
check(Math.abs(plain.totalS - (meta.stoppedAt - meta.startedAt) / 1000) < 0.001, "total time is stop minus start from the meta file", units.formatDuration(plain.totalS, "clock"));
check(plain.movingS > 0 && plain.movingS <= plain.totalS, "moving time is above zero and within total time", units.formatDuration(plain.movingS, "clock"));
const mi = splitsFor(plain, "imperial");
const splitSum = mi.reduce((a, s) => a + s.distanceM, 0);
check(Math.abs(splitSum - plain.distanceM) < 1, "mile splits add up to the distance", `${mi.length} splits, ${splitSum.toFixed(1)} m`);
check(Math.abs(mi.reduce((a, s) => a + s.movingS, 0) - plain.movingS) < 1, "mile splits add up to moving time");
check(Math.abs(mi.reduce((a, s) => a + s.climbM, 0) - plain.climbM) < 0.01, "mile splits add up to climb");
if (corrected) {
  const tvals = fixes.filter((f) => typeof f.acc === "number" && f.acc <= 30).map((f) => terrainAt(f.lat, f.lon)).filter((v) => v != null);
  const tHigh = Math.max(...tvals);
  const tLow = Math.min(...tvals);
  check(corrected.elevationSource === "barometer+terrain", "elevation source", corrected.elevationSource);
  check(corrected.highPointM != null && Math.abs(corrected.highPointM - tHigh) <= 15, "high point within 15 m of the terrain's highest point under the track", `${corrected.highPointM?.toFixed(1)} m against ${tHigh.toFixed(1)} m (terrain low ${tLow.toFixed(1)} m)`);
  check(plain.highPointM === null, "no high point without terrain (unknown stays unknown)");
}

// 4. Live and after give the same numbers: one fix at a time, snapshots on the way.
const live = new TrackStatsAccumulator({ ...base, terrainAt });
fixes.forEach((f, i) => {
  live.push(f);
  if (i % 250 === 0) live.snapshot(f.t);
});
const after = corrected ?? plain;
const final = live.snapshot();
const same = JSON.stringify(final) === JSON.stringify(after);
check(same, "fix-by-fix accumulator equals computeStats exactly", `climb ${final.climbM.toFixed(2)} m both ways`);

// 5. Trim: numbers change, and equal the stats of the fixes inside the trim.
const t0 = fixes[500].t;
const t1 = fixes[1500].t;
const trimmed = computeStats(fixes, { ...base, terrainAt, trimStart: t0, trimEnd: t1 });
const sliced = computeStats(fixes.slice(500, 1501), { ...base, terrainAt, trimStart: t0, trimEnd: t1 });
check(trimmed.distanceM < after.distanceM && trimmed.fixes === 1001, "trim changes the stats", `${(trimmed.distanceM / 1000).toFixed(3)} km, ${trimmed.fixes} fixes, total ${units.formatDuration(trimmed.totalS, "clock")}`);
check(JSON.stringify(trimmed) === JSON.stringify(sliced), "trimmed stats equal the stats of the fixes inside the trim");

// 5b. Imported tracks carry no accuracy: left out by default, counted with acceptMissingAccuracy.
const asImported = fixes.filter((f) => typeof f.acc === "number" && f.acc <= 30).map(({ acc, hPa, ...f }) => ({ ...f, acc: null }));
const importedDefault = computeStats(asImported, {});
const importedKept = computeStats(asImported, { acceptMissingAccuracy: true });
check(importedDefault.goodFixes === 0 && importedKept.goodFixes === asImported.length, "imported points without accuracy count only with acceptMissingAccuracy", `${importedKept.goodFixes} of ${asImported.length}`);
check(Math.abs(importedKept.distanceAllM - plain.distanceAllM) < 0.01, "an imported copy of the track measures the same distance", `${(importedKept.distanceAllM / 1000).toFixed(3)} km`);

// 6. Synthetic climb: 300 m up and down over 2 h, pressure noise, weather drift, terrain offset.
// The third run replays the owner's phone's own barometer noise (the real track around a 31-fix
// rolling median), spikes included, on top of the clean hike.
const real = fixes.map((f) => pressureAltitudeM(f.hPa));
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const phoneNoise = real.map((v, i) => v - med(real.slice(Math.max(0, i - 15), i + 16)));
const synth = (drift, noise = null) => {
  const out = [];
  const start = 1_800_000_000_000;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
  const trueAt = (s) => 200 + (s < 3600 ? (300 * s) / 3600 : 300 - (300 * (s - 3600)) / 3600) + 1.5 * Math.sin(s / 40);
  for (let s = 0; s <= 7200; s += 2) {
    const h = trueAt(s) + (noise ? noise[(s / 2) % noise.length] : 0);
    const lat = 37.8 + (s * 1.0) / 111_320; // 1 m/s north
    // Invert the standard atmosphere, add 0.05 hPa noise and the weather drift.
    const hPa = 1013.25 * Math.pow(1 - h / 44330.77, 1 / 0.190263) + 0.05 * gauss() + (drift * s) / 7200;
    out.push({ t: start + s * 1000, lat, lon: -122.5, acc: 5, alt: h + 30, hPa, _h: trueAt(s) });
  }
  return out;
};
const terrainTrue = (track) => {
  const byLat = new Map(track.map((f) => [f.lat.toFixed(7), f._h]));
  return (lat) => (byLat.get(lat.toFixed(7)) ?? null) + 4 * Math.sin(lat * 1e5); // DEM noise, 4 m
};
for (const [drift, noise] of [[0, null], [2, null], [0, phoneNoise]]) {
  const tr = synth(drift, noise);
  const baro = computeStats(tr);
  const corr = computeStats(tr, { terrainAt: terrainTrue(tr) });
  const tag = noise ? "the phone's own barometer noise" : drift ? "with 2 hPa weather drift" : "steady weather";
  console.log(`synthetic, ${tag}: barometer ${baro.climbM.toFixed(1)} m up, ${baro.descentM.toFixed(1)} m down; corrected ${corr.climbM.toFixed(1)} up, ${corr.descentM.toFixed(1)} down, high ${corr.highPointM?.toFixed(1)} (true 500 + ripple)`);
  check(within(corr.climbM, 300, 0.05) && within(corr.descentM, 300, 0.05), `synthetic climb and descent within 5% of 300 m, ${tag}`);
  check(corr.highPointM != null && Math.abs(corr.highPointM - 500) <= 6, `synthetic high point within 6 m of 500 m, ${tag}`);
  if (drift) check(Math.abs(corr.climbM - corr.descentM) < Math.abs(baro.climbM - baro.descentM), "terrain correction shrinks the drift's up and down mismatch", `${(baro.climbM - baro.descentM).toFixed(1)} m to ${(corr.climbM - corr.descentM).toFixed(1)} m`);
}
check(Math.abs(pressureAltitudeM(1013.25)) < 1e-9 && Math.abs(pressureAltitudeM(898.75) - 1000) < 1, "standard atmosphere height");

await terrain?.close();
console.log(`\n${failed ? `${failed} FAILED` : "all checks pass"}`);
process.exit(failed ? 1 : 0);
