#!/usr/bin/env node
// Gate for app/src/shared/gpx.ts: its output must equal the fixtures the plugin's JVM tests hold
// (native/switchback-recorder/android/src/test/resources/*-from-js.gpx). Those tests check that
// the Kotlin writer makes the same bytes and that the Kotlin reader gets the same coordinates
// back, so a route from the trail page and a track from the You tab read alike.
//
//   node apps/caltrails/app/src/shared/test/check-gpx.mjs [--write]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const RES = join(HERE, "../../../../native/switchback-recorder/android/src/test/resources");
const { routeGpx, trackGpx, gpxFileName } = await import(join(HERE, "../gpx.ts"));

// The same inputs are written out in TrackFormatsTest.kt.
const route = routeGpx("Dipsea & Steep Ravine <loop>", [
  [-122.5503, 37.9061, 72.4],
  [-122.5642123, 37.8985456, 240],
  [-122.5967, 37.8946],
  [-122.6355, 37.8996, 1.25],
  [-122.0000001, 37.0000001, -3.5],
]);
const track = trackGpx(
  "Morning hike",
  // Accuracy on three points (one at 0.05 past a tenth, to pin the rounding), none on the second.
  [0, 1, 2, 3].map((i) => ({ t: 1795896123720 + i * 2017, lat: 37.1000076 + i * 1e-7, lon: -122.1000078 - i * 3e-7, alt: i === 2 ? null : -16.9 + i, acc: i === 1 ? null : [3.9, 0, 12.25, 48][i] })),
);

let failed = 0;
for (const [file, text] of [["route-from-js.gpx", route], ["track-from-js.gpx", track]]) {
  const path = join(RES, file);
  if (process.argv.includes("--write")) writeFileSync(path, text);
  const same = readFileSync(path, "utf8") === text;
  if (!same) failed++;
  console.log(`${same ? "pass" : "FAIL"}  gpx.ts output equals ${file}`);
}
const name = gpxFileName("Dipsea & Steep Ravine <loop>");
const nameOk = name === "Dipsea Steep Ravine loop.gpx";
if (!nameOk) failed++;
console.log(`${nameOk ? "pass" : "FAIL"}  file name: ${name}`);
process.exit(failed ? 1 : 0);
