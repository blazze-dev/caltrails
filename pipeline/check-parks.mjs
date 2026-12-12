#!/usr/bin/env node
// Gate check for the park outlines (norcal-parks.json, FORMAT.md; PARITY row 46). Prints:
// - parks with an outline against parks in the search file, naming any without;
// - the file's size, its manifest entry, and the shape rules (closed rings of 4 or more points,
//   counter-clockwise outer rings, clockwise holes, 5 decimals, bbox around every point);
// - for every hike with a parkId, whether its start lies inside (or within 50 m of) that park's
//   outline, split curated and index, with misses by cause. The cause comes from the PAD-US cache
//   the build used (pipeline/.cache/padus): "start" when the unit at the start names the park,
//   "walk" when no unit holds an index hike's start (the park of most of the walk), "walk or row"
//   when none holds a curated hike's start, "row" when a curated hike took its parks.yml park
//   over the unit at its start, "other unit" when the start unit names another park; a miss that
//   is not "start" is then checked for its walk entering the park (norcal-geometry.jsonl);
// - point-in-polygon time for 3,000 hike starts against every park, bbox first.
// Pass: every park has an outline, the shape rules hold, the manifest lists the file as it is,
// and at least 95% of "start" hikes sit inside their park.
//   node pipeline/check-parks.mjs [region=norcal]
import { createHash } from "node:crypto";
import { existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parkIndex } from "./lib/padus.mjs";
import { decodePolyline, distanceToPark, parksAt, ringArea } from "./lib/parks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const region = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "norcal";
const out = join(HERE, "out", region);
const NEAR_M = 50;
const TARGET = 0.95;
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "n/a");
let ok = true;

const parksPath = join(out, `${region}-parks.json`);
const search = JSON.parse(readFileSync(join(out, `${region}-search.json`), "utf8"));
const file = JSON.parse(readFileSync(parksPath, "utf8"));
const bytes = statSync(parksPath).size;

// Outlines against the search file's parks.
const byId = new Map(file.parks.map((p) => [p.id, p]));
const without = search.parks.filter((p) => !byId.has(p.id) || !byId.get(p.id).polys.length);
const mismatched = search.parks.filter((p) => byId.has(p.id) && (byId.get(p.id).name !== p.name || byId.get(p.id).agency !== p.agency));
const extra = file.parks.filter((p) => !search.parks.some((s) => s.id === p.id));
console.log(`outlines: ${search.parks.length - without.length} of ${search.parks.length} parks in the search file`);
if (without.length) console.log(`  without an outline: ${without.map((p) => `${p.id} (${p.name})`).join(", ")}`);
if (mismatched.length) console.log(`  name or agency differs from the search file: ${mismatched.map((p) => p.id).join(", ")}`);
if (extra.length) console.log(`  not in the search file: ${extra.map((p) => p.id).join(", ")}`);
if (without.length || mismatched.length || extra.length) ok = false;

// Size and manifest.
const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
const entry = manifest.files.find((f) => f.kind === "parks");
const sha = createHash("sha256").update(readFileSync(parksPath)).digest("hex");
const listed = entry && entry.name === `${region}-parks.json` && entry.bytes === bytes && entry.sha256 === sha;
console.log(`file: ${region}-parks.json ${bytes} bytes (${(bytes / 1e6).toFixed(2)} MB), format ${file.format}; manifest kind parks ${entry ? (listed ? "matches" : `differs (${entry.bytes} bytes, sha256 ${entry.sha256.slice(0, 12)})`) : "missing"}`);
if (!listed || file.format !== 1) ok = false;

// Shape rules.
const bad = [];
let points = 0, polygons = 0, holes = 0;
const dec5 = (v) => Math.abs(v * 1e5 - Math.round(v * 1e5)) < 1e-6;
for (const p of file.parks) {
  const [w, s, e, n] = p.bbox;
  p.polys.forEach((poly, i) => {
    polygons++;
    holes += poly.length - 1;
    poly.forEach((ring, j) => {
      points += ring.length;
      const where = `${p.id} polygon ${i} ring ${j}`;
      const [a, z] = [ring[0], ring[ring.length - 1]];
      if (ring.length < 4) bad.push(`${where}: ${ring.length} points`);
      if (a[0] !== z[0] || a[1] !== z[1]) bad.push(`${where}: not closed`);
      const area = ringArea(ring);
      if (j === 0 ? area <= 0 : area >= 0) bad.push(`${where}: wound the wrong way`);
      for (const [x, y] of ring) {
        if (!dec5(x) || !dec5(y)) { bad.push(`${where}: more than 5 decimals`); break; }
        if (x < w || x > e || y < s || y > n) { bad.push(`${where}: point outside bbox`); break; }
      }
    });
  });
}
console.log(`shape: ${polygons} polygons, ${holes} holes, ${points} points; ${bad.length ? `${bad.length} problems: ${bad.slice(0, 10).join("; ")}` : "every ring closed, 4 or more points, wound right, 5 decimals, inside its bbox"}`);
if (bad.length) ok = false;

// Hike starts against their park, with the cause of each park from the PAD-US cache.
const cache = join(HERE, ".cache", "padus");
const cacheFiles = [`managers-${region}.json`, `proclamations-${region}.json`].map((f) => join(cache, f));
if (!cacheFiles.every(existsSync)) {
  console.log(`hikes: the PAD-US cache is missing (${cacheFiles.join(", ")}); run the hikes or parks step first`);
  console.log("result: FAIL");
  process.exit(1);
}
const parkAt = parkIndex(cacheFiles.flatMap((f) => JSON.parse(readFileSync(f, "utf8"))));
const groups = {};
const misses = [];
for (const h of search.hikes) {
  if (!h.parkId) continue;
  const unit = parkAt(h.start[0], h.start[1]);
  const cause = unit && unit.name === h.park && (unit.agency ?? null) === h.agency ? "start" : !unit ? (h.curated ? "walk or row" : "walk") : h.curated ? "row" : "other unit";
  const key = `${h.curated ? "curated" : "index"} ${cause}`;
  const g = (groups[key] ??= { n: 0, inside: 0, near: 0 });
  g.n++;
  const park = byId.get(h.parkId);
  const d = park ? distanceToPark(park, h.start[0], h.start[1], NEAR_M) : Infinity;
  if (d === 0) g.inside++;
  else if (d <= NEAR_M) g.near++;
  else misses.push({ id: h.id, curated: h.curated, cause, park: h.park, startUnit: unit?.name ?? null, unitCategory: unit?.category ?? null, d });
}
const sum = (pick) => Object.entries(groups).filter(([k]) => pick(k)).reduce((a, [, g]) => ({ n: a.n + g.n, ok: a.ok + g.inside + g.near }), { n: 0, ok: 0 });
console.log(`hikes with a parkId, start inside its park or within ${NEAR_M} m:`);
for (const [k, g] of Object.entries(groups).sort()) console.log(`  ${k.padEnd(18)} ${String(g.inside + g.near).padStart(6)} of ${String(g.n).padStart(6)} (${pct(g.inside + g.near, g.n)}; ${g.inside} inside, ${g.near} within ${NEAR_M} m)`);
const cur = sum((k) => k.startsWith("curated")), idx = sum((k) => k.startsWith("index")), all = sum(() => true), start = sum((k) => k.endsWith(" start"));
console.log(`  curated ${cur.ok} of ${cur.n} (${pct(cur.ok, cur.n)}), index ${idx.ok} of ${idx.n} (${pct(idx.ok, idx.n)}), all ${all.ok} of ${all.n} (${pct(all.ok, all.n)})`);
console.log(`  park from the unit at the start: ${start.ok} of ${start.n} (${pct(start.ok, start.n)}), target ${TARGET * 100}%`);
if (!start.n || start.ok / start.n < TARGET) ok = false;
// Misses whose park did not come from the start: does the walk enter the park?
const geometry = openSync(join(out, `${region}-geometry.jsonl`), "r");
const recordOf = new Map(search.hikes.map((h) => [h.id, h.detail]));
for (const m of misses) {
  if (m.cause === "start") continue;
  const [offset, length] = recordOf.get(m.id);
  const buf = Buffer.alloc(length);
  readSync(geometry, buf, 0, length, offset);
  const park = byId.get(search.hikes.find((h) => h.id === m.id).parkId);
  m.walkIn = !!park && JSON.parse(buf.toString("utf8")).lines.some((l) => decodePolyline(l).some(([x, y]) => distanceToPark(park, x, y, NEAR_M) <= NEAR_M));
}
const byCause = {};
for (const m of misses) (byCause[`${m.curated ? "curated" : "index"} ${m.cause}`] ??= []).push(m);
for (const [k, list] of Object.entries(byCause).sort()) {
  list.sort((a, b) => (a.walkIn === false ? 0 : 1) - (b.walkIn === false ? 0 : 1));
  const shown = list.slice(0, 12).map((m) => `${m.id} (${m.park}${m.startUnit && m.startUnit !== m.park ? `; start in ${m.startUnit}, ${m.unitCategory}` : ""}; ${Number.isFinite(m.d) ? `${Math.round(m.d)} m out` : "far"}${m.walkIn === false ? "; walk never enters it" : ""})`);
  const walk = m0(list);
  console.log(`  misses, ${k}: ${list.length}${walk === null ? "" : `, walk enters the park for ${walk} of ${list.length}`}: ${shown.join(", ")}${list.length > 12 ? ", ..." : ""}`);
}
function m0(list) {
  return list.some((m) => m.walkIn !== undefined) ? list.filter((m) => m.walkIn).length : null;
}

// Point in polygon: 3,000 hike starts against every park, bbox first, as the app would test a track.
const step = Math.max(1, Math.floor(search.hikes.length / 3000));
const pts = [];
for (let i = 0; pts.length < 3000 && i < search.hikes.length; i += step) pts.push(search.hikes[i].start);
parksAt(file.parks, pts[0][0], pts[0][1]); // warm up
const t = performance.now();
let hits = 0;
for (const [x, y] of pts) hits += parksAt(file.parks, x, y).length;
const ms = performance.now() - t;
console.log(`point in polygon: ${pts.length} points against ${file.parks.length} parks in ${ms.toFixed(0)} ms (${((ms * 1000) / pts.length).toFixed(0)} us a point), ${hits} park hits`);

console.log(`result: ${ok ? "PASS" : "FAIL"}`);
process.exit(ok ? 0 : 1);
