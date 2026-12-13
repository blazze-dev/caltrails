#!/usr/bin/env node
// Writes the parity fixture for the Kotlin port of stats.ts and units.ts (Phase 3: the lock screen
// shows the numbers the live screen shows, PLAN.md decision 9). The real TypeScript runs over one
// synthetic hike in several cases; native/.../TrackStatsTest.kt runs the same fixes through
// TrackStats.kt and Units.kt and must get the same numbers and strings.
//
//   node apps/caltrails/app/src/shared/test/make-stats-fixture.mjs [--check]
//
// The hike is made up (no real locations go into git): an hour at 3 s a fix, a climb and a
// descent, a five minute stop with jitter, barometer noise with spikes (one fix in ten, as the
// owner's phone shows) and weather drift, terrain with DEM noise and a stretch outside the pack,
// GPS heights, fixes worse than 30 m, a run without accuracy, a 40 s gap, a doubled and an out
// of order fix. Fixes are stored at the recorder's own precision as integers, so both sides read
// identical doubles. Files: stats-track.csv and stats-expected.txt in the plugin's test resources.
// --check compares instead of writing (exit 1 on a difference). Numbers match when they agree to
// 1e-9 relative: the last digit of a double moves with the Node version's Math, and the Kotlin test
// compares with tolerances too. Everything else must match exactly.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const RES = join(HERE, "../../../../native/switchback-recorder/android/src/test/resources");
const { TrackStatsAccumulator } = await import(join(HERE, "../stats.ts"));
const units = await import(join(HERE, "../units.ts"));

// ---- the hike --------------------------------------------------------------------------------
let seed = 20261129;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
const T0 = 1_800_000_000_000;
const LAT0 = 37_8000000; // e7
const LON0 = -122_5000000;
const N = 1200;
const rows = [];
let t = T0;
let north = 0; // metres
let east = 0;
for (let i = 0; i < N; i++) {
  t += i === 400 ? 40_000 : 3_000; // one 40 s gap
  const s = (t - T0) / 1000;
  const stopped = i >= 600 && i < 700; // five minutes standing
  if (!stopped) {
    north += 3 * 1.2 * Math.cos(s / 300);
    east += 3 * 1.2 * (0.6 + 0.4 * Math.sin(s / 170));
  }
  const jn = stopped ? 3 * gauss() : 0.8 * gauss();
  const je = stopped ? 3 * gauss() : 0.8 * gauss();
  const lat = LAT0 + Math.round(((north + jn) / 111_320) * 1e7);
  const lon = LON0 + Math.round(((east + je) / (111_320 * Math.cos((37.8 * Math.PI) / 180))) * 1e7);
  const trueH = 120 + (s < 2000 ? (250 * s) / 2000 : 250 - (150 * (s - 2000)) / 1800) + 2 * Math.sin(s / 45);
  const spike = rand() < 0.1 ? (rand() < 0.5 ? -1 : 1) * (0.3 + 2.7 * rand()) : 0;
  const hPa = 1013.25 * Math.pow(1 - trueH / 44330.77, 1 / 0.190263) + 0.05 * gauss() + spike + (1.5 * s) / 3600;
  const alt = trueH + 30 + 5 * gauss();
  let acc = 3 + 5 * rand();
  if (rand() < 1 / 15) acc = 35 + 55 * rand();
  const noAcc = i >= 800 && i < 820;
  const outside = i >= 300 && i < 330; // no terrain tile
  const terrain = trueH + 4 * Math.sin(lat / 3e3);
  rows.push([
    t - T0,
    lat - LAT0,
    lon - LON0,
    Math.round(alt * 10),
    noAcc ? null : Math.round(acc * 10),
    Math.round(hPa * 100),
    outside ? null : Math.round(terrain * 100),
  ]);
}
// A doubled fix and one out of order: both are dropped by the stats.
rows.splice(500, 0, [...rows[499]]);
rows.splice(900, 0, [rows[880][0], ...rows[899].slice(1)]);

const csv = "t,latE7,lonE7,alt10,acc10,hPa100,terrain100\n" + rows.map((r) => r.map((v) => (v == null ? "" : String(v))).join(",")).join("\n") + "\n";
const fixes = rows.map((r) => ({
  t: T0 + r[0],
  lat: (LAT0 + r[1]) / 1e7,
  lon: (LON0 + r[2]) / 1e7,
  alt: r[3] / 10,
  acc: r[4] == null ? null : r[4] / 10,
  hPa: r[5] / 100,
  terrain: r[6] == null ? null : r[6] / 100,
}));

// ---- the cases -------------------------------------------------------------------------------
const tAt = (i) => fixes[i].t;
const CASES = [
  { name: "baro-terrain", hpa: 1, terrain: 1, alt: 1 },
  { name: "baro", hpa: 1, terrain: 0, alt: 1 },
  { name: "terrain", hpa: 0, terrain: 1, alt: 1 },
  { name: "gps", hpa: 0, terrain: 0, alt: 1 },
  { name: "trimmed", hpa: 1, terrain: 1, alt: 1, trimStart: tAt(200), trimEnd: tAt(950), startedAt: T0 - 5_000, stoppedAt: tAt(rows.length - 1) + 7_000 },
  { name: "accept-missing", hpa: 1, terrain: 1, alt: 1, accept: 1, startedAt: T0 },
  { name: "terrain-late", hpa: 1, terrain: 1, alt: 1, terrainFrom: 150 },
];

const r = (v) => (v == null ? "null" : String(v));
let out = "";
for (const c of CASES) {
  const acc = new TrackStatsAccumulator({
    trimStart: c.trimStart ?? null,
    trimEnd: c.trimEnd ?? null,
    startedAt: c.startedAt ?? null,
    stoppedAt: c.stoppedAt ?? null,
    acceptMissingAccuracy: c.accept === 1,
  });
  fixes.forEach((f, i) => {
    const fix = { t: f.t, lat: f.lat, lon: f.lon, alt: c.alt ? f.alt : null, acc: f.acc, hPa: c.hpa ? f.hPa : null };
    const terrain = c.terrain && i >= (c.terrainFrom ?? 0) ? f.terrain : null;
    acc.push(fix, terrain);
  });
  const s = acc.snapshot();
  const opt = (k) => (c[k] == null ? "" : String(c[k]));
  out += `case=${c.name};hpa=${c.hpa};terrain=${c.terrain};alt=${c.alt};accept=${c.accept ?? 0};terrainFrom=${c.terrainFrom ?? 0};trimStart=${opt("trimStart")};trimEnd=${opt("trimEnd")};startedAt=${opt("startedAt")};stoppedAt=${opt("stoppedAt")}\n`;
  for (const k of ["fixes", "goodFixes", "firstT", "lastT", "distanceM", "distanceAllM", "movingS", "totalS", "paceSPerM", "climbM", "descentM", "highPointM", "lowPointM", "elevationSource"]) out += `${k}=${r(s[k])}\n`;
  for (const [key, list] of [["splitMi", s.splits.mi], ["splitKm", s.splits.km]])
    for (const p of list) out += `${key}=${p.index},${p.distanceM},${p.movingS},${p.elapsedS},${p.climbM},${p.descentM},${p.partial}\n`;
  out += "end\n";
}

// ---- units -----------------------------------------------------------------------------------
const METRES = [0, 0.4, 2.5, 7.4, 15.9, 30, 48.5, 97.4, 99.9, 152.4, 160.9, 161, 201.168, 999.99, 1000, 1005, 1609.344, 15827, 99949, 99950, 100000, 160934, 250000, 1_000_000, -5, -1609.344];
const SECONDS = [0, 29, 30, 59.9, 89.5, 90, 725, 2700, 3599, 3600, 3629, 6984, 9000, 10800, 86399, 100000];
for (const u of ["imperial", "metric"]) {
  for (const m of METRES) {
    for (const small of [false, true]) {
      const p = units.distanceParts(m, u, { small });
      out += `units=distance|${m}|${u}|${small}|${p.value}|${p.unit}\n`;
    }
    const e = units.elevationParts(m, u);
    out += `units=elevation|${m}|${u}|false|${e.value}|${e.unit}\n`;
  }
}
for (const s of SECONDS) {
  out += `units=duration|${s}|short|false|${units.formatDuration(s, "short")}|\n`;
  out += `units=duration|${s}|clock|false|${units.formatDuration(s, "clock")}|\n`;
}

const NUM = /-?\d+\.\d+(?:e[+-]?\d+)?/gi;
function sameText(a, b) {
  if (a === b) return true;
  const strip = (t) => t.replace(NUM, "#");
  if (strip(a) !== strip(b)) return false;
  const na = a.match(NUM) ?? [];
  const nb = b.match(NUM) ?? [];
  return na.length === nb.length && na.every((x, i) => Math.abs(+x - +nb[i]) <= 1e-9 * Math.max(1, Math.abs(+x)));
}

const files = [["stats-track.csv", csv], ["stats-expected.txt", out]];
let failed = 0;
for (const [name, text] of files) {
  const path = join(RES, name);
  if (process.argv.includes("--check")) {
    const same = sameText(readFileSync(path, "utf8"), text);
    if (!same) failed++;
    console.log(`${same ? "pass" : "FAIL"}  ${name} is what stats.ts and units.ts give today`);
  } else {
    writeFileSync(path, text);
    console.log(`wrote ${path} (${text.length} bytes)`);
  }
}
process.exit(failed ? 1 : 0);
