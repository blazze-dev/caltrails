#!/usr/bin/env node
// Check for app/src/you/match.ts ("You did"), in Node against a fixture in the shape of job
// 2.7's files (pipeline/FORMAT.md), read through the same reader the app uses.
//
//   node apps/caltrails/app/src/you/test/check-match.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OWNER_TRACK, decode, hikeFiles, walk } from "./fixtures.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../..");
const { decodePolyline, hikesNear, matchTrack, readSearch } = await import(join(HERE, "../match.ts"));
const { encodePolyline } = await import(join(APP, "pipeline/lib/hikes.mjs"));
const { Terrain } = await import(join(APP, "pipeline/lib/terrain.mjs"));

let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};

// Decoding agrees with the pipeline's encoder.
const coords = [[-122.5503, 37.9061], [-122.56421, 37.89854], [-122.0, 37.0], [-121.99999, 37.00001]];
const back = decodePolyline(encodePolyline(coords.flat()));
check(back.every((c, i) => Math.abs(c[0] - coords[i][0]) < 1e-9 && Math.abs(c[1] - coords[i][1]) < 1e-9), "decodePolyline reads what pipeline/lib/hikes.mjs encodePolyline writes");

const files = hikeFiles();
const search = new Blob([files.search]);
const geometry = new Blob([files.geometry]);
const s = await readSearch(search);
check(s.format === 1 && s.hikes.length === 6, "search fixture reads", `${s.hikes.length} records`);
let refused = false;
try {
  await readSearch(new Blob([JSON.stringify({ format: 2, hikes: [] })]));
} catch {
  refused = true;
}
check(refused, "a search file of an unknown format is refused");

const terrain = new Terrain(join(APP, "pipeline/out/norcal/norcal-terrain.pmtiles"), 12);
const line = (id) => files.byId.get(id).geometry.flatMap(decode);
await terrain.loadAll(new Set([...line("w12172874"), ...line("r19110403")].map(([lon, lat]) => terrain.tileOf(lon, lat))));
const elevAt = (lon, lat) => terrain.sampleLoaded(lon, lat);
const toPts = (text) => text.trim().split("\n").map((l) => JSON.parse(l)).map((f) => ({ lat: f.lat, lon: f.lon }));
const boundsOf = (pts) => [Math.min(...pts.map((p) => p.lon)), Math.min(...pts.map((p) => p.lat)), Math.max(...pts.map((p) => p.lon)), Math.max(...pts.map((p) => p.lat))];

// 1. Out and back on Tennessee Valley Trail, GPS noise and a stop: matches it.
const tv = toPts(walk(line("w12172874"), Date.UTC(2026, 10, 26, 17), { outAndBack: true, seed: 3, elevAt }).text);
const tvNear = await hikesNear(search, geometry, boundsOf(tv));
const tvMatch = matchTrack(tv, tvNear);
check(tvMatch?.id === "w12172874", "out and back on Tennessee Valley Trail: You did Tennessee Valley Trail", tvMatch ? `${(tvMatch.trackShare * 100).toFixed(1)}% of the track within 30 m, ${(tvMatch.hikeShare * 100).toFixed(1)}% of the line covered, ${tvNear.length} candidates by box` : "no match");
check(!tvNear.some((h) => h.id === "t-test"), "long trails are not candidates");

// 2. The whole Dipsea route: the route matches, and beats the short piece that also lies under it.
const dip = toPts(walk(line("r19110403"), Date.UTC(2026, 10, 8, 15), { seed: 5, elevAt }).text);
const dipNear = await hikesNear(search, geometry, boundsOf(dip));
const dipMatch = matchTrack(dip, dipNear);
check(dipMatch?.id === "r19110403", "the full Dipsea walk matches the Dipsea route, not the piece", dipMatch ? `${(dipMatch.trackShare * 100).toFixed(1)}% of the track, ${(dipMatch.hikeShare * 100).toFixed(1)}% of the line` : "no match");

// 3. Off the trail for a third of the way: no match.
const off = tv.map((p, i) => (i > tv.length * 0.3 && i < tv.length * 0.65 ? { lat: p.lat + 0.0012, lon: p.lon } : p));
const offMatch = matchTrack(off, await hikesNear(search, geometry, boundsOf(off)));
check(!offMatch, "a track 130 m off the line for a third of its length matches nothing", offMatch ? `matched ${offMatch.name} at ${(offMatch.trackShare * 100).toFixed(1)}%` : "");

// 4. Just under the line: 25 m off still matches, 40 m off does not.
const shift = (pts, m) => pts.map((p) => ({ lat: p.lat + m / 111_320, lon: p.lon }));
const near25 = matchTrack(shift(tv, 25), tvNear);
const far40 = matchTrack(shift(tv, 40), tvNear);
check(near25?.id === "w12172874" && !far40, "the 30 m tolerance holds: 25 m off matches, 40 m off does not", `${near25 ? (near25.trackShare * 100).toFixed(1) : 0}% and ${far40 ? (far40.trackShare * 100).toFixed(1) : 0}%`);

// 4b. A stroll: 400 m out along Tennessee Valley Trail and back lies on the line, but covers a
// fraction of it, so it is not "You did".
{
  const full = line("w12172874");
  const cum = [0];
  for (let i = 1; i < full.length; i++) {
    const [a, b] = [full[i - 1], full[i]];
    const k = Math.cos((a[1] * Math.PI) / 180) * 111_320;
    cum.push(cum[i - 1] + Math.hypot((b[0] - a[0]) * k, (b[1] - a[1]) * 110_574));
  }
  const part = full.filter((_, i) => cum[i] <= 400);
  const stroll = toPts(walk(part, Date.UTC(2026, 10, 27, 17), { outAndBack: true, stopS: 0, seed: 11, elevAt }).text);
  const near = await hikesNear(search, geometry, boundsOf(stroll));
  const loose = matchTrack(stroll, near, { minHikeShare: 0 });
  const strict = matchTrack(stroll, near);
  check(!!loose && !strict, "a 0.8 km stroll on the first 400 m of Tennessee Valley Trail is not You did", loose ? `on the line (${(loose.trackShare * 100).toFixed(0)}% of the stroll) but ${(loose.hikeShare * 100).toFixed(0)}% of the hike` : "");
}

// 5. The owner's real track (Palo Alto, read only): no Marin hike near it.
try {
  const owner = toPts(readFileSync(OWNER_TRACK, "utf8"));
  const near = await hikesNear(search, geometry, boundsOf(owner));
  check(!matchTrack(owner, near), "the owner's track 20261128-120158 matches nothing in the fixture", `${near.length} candidates by box`);
} catch {
  console.log("note  owner track not pulled; skipped");
}

// 6. Lane D's real 2.7 files (pipeline/out/norcal), read through the same reader.
const OUTDIR = join(APP, "pipeline/out/norcal");
try {
  const { openAsBlob } = await import("node:fs");
  const realSearch = await openAsBlob(join(OUTDIR, "norcal-search.json"));
  const realGeometry = await openAsBlob(join(OUTDIR, "norcal-geometry.jsonl"));
  const t1 = performance.now();
  const rs = await readSearch(realSearch);
  console.log(`note  real search file: ${rs.hikes.length} records, parsed in ${(performance.now() - t1).toFixed(0)} ms in Node`);
  for (const [label, pts, want] of [["Tennessee Valley walk", tv, "Tennessee Valley Trail"], ["Dipsea walk", dip, null]]) {
    const t2 = performance.now();
    const near = await hikesNear(realSearch, realGeometry, boundsOf(pts));
    const m = matchTrack(pts, near);
    const ms = (performance.now() - t2).toFixed(0);
    if (want) check(m?.name === want, `real files: the ${label} reads You did: ${want}`, m ? `${m.id}${m.curated ? " (curated)" : ""}, ${(m.trackShare * 100).toFixed(1)}% of the track, ${(m.hikeShare * 100).toFixed(1)}% of the line, ${near.length} candidates, ${ms} ms` : `no match among ${near.length}`);
    else console.log(`note  real files: the ${label} reads ${m ? `You did: ${m.name} (${m.id}${m.curated ? ", curated" : ""}, ${(m.hikeShare * 100).toFixed(1)}% of its line)` : "no match"}, ${near.length} candidates, ${ms} ms`);
  }
  {
    const full = line("w12172874");
    const part = full.slice(0, Math.max(3, Math.floor(full.length / 7)));
    const stroll = toPts(walk(part, Date.UTC(2026, 10, 27, 17), { outAndBack: true, stopS: 0, seed: 11, elevAt }).text);
    const near = await hikesNear(realSearch, realGeometry, boundsOf(stroll));
    const m = matchTrack(stroll, near);
    check(!m, "real files: a short stroll at the Tennessee Valley trailhead is not You did", m ? `${m.name} ${(m.hikeShare * 100).toFixed(0)}%` : `${near.length} candidates, none covered`);
  }
  try {
    const owner = toPts(readFileSync(OWNER_TRACK, "utf8"));
    const near = await hikesNear(realSearch, realGeometry, boundsOf(owner));
    const m = matchTrack(owner, near);
    check(!m, "real files: the owner's track 20261128-120158 (a drive and a short walk) matches no hike", m ? `${m.name} ${m.trackShare}` : `${near.length} candidates by box`);
  } catch {}
} catch (e) {
  check(false, "real 2.7 files readable", e.message);
}

// 7. Speed on a long track.
const t0 = performance.now();
for (let i = 0; i < 5; i++) matchTrack(dip, dipNear);
console.log(`note  matching a ${dip.length}-fix track against ${dipNear.length} candidates: ${((performance.now() - t0) / 5).toFixed(1)} ms in Node`);

await terrain.close();
console.log(failed ? `${failed} FAILED` : "all checks pass");
process.exit(failed ? 1 : 0);
