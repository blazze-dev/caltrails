#!/usr/bin/env node
// Gate check for job 2.2: route along the trail graph from Happy Isles to three points named on
// one NPS page, and compare each distance with half the round trip the page states.
//   node pipeline/check-router.mjs [region=norcal]
// Points are OSM objects, so the check does not depend on hand-placed coordinates:
//   start      node 1742208425  highway=trailhead "Happy Isles Trailhead" (alt_name Mist Trailhead)
//   footbridge node 11201169688 middle node of way 40247988, bridge:name "Vernal Fall Bridge"
//   Vernal     node 243671668   waterway=waterfall "Vernal Fall", snapped to the nearest trail
//   Nevada     node 243671720   waterway=waterfall "Nevada Fall", snapped to the nearest trail
// Gain comes from the terrain pack along the routed line (10 m samples, 3 m threshold).
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { components, readGraph, routeBetween, snaps } from "./lib/graph.mjs";
import { climb, resample } from "./lib/hikes.mjs";
import { Terrain } from "./lib/terrain.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const region = process.argv[2] ?? "norcal";
const out = join(HERE, "out", region);
const SOURCE = "https://www.nps.gov/yose/planyourvisit/vernalnevadatrail.htm";
const MILE = 1609.344;
const START = { name: "Happy Isles Trailhead", lon: -119.5577795, lat: 37.7328208 };
const TARGETS = [
  { name: "Vernal Fall Footbridge", lon: -119.551577, lat: 37.7260306, roundTripMi: 1.6 },
  { name: "Top of Vernal Fall", lon: -119.5437476, lat: 37.7275534, roundTripMi: 2.4 },
  { name: "Top of Nevada Fall", lon: -119.5333639, lat: 37.7249029, roundTripMi: 5.4 },
];

let t = performance.now();
const file = await readFile(join(out, `${region}-graph.bin`));
const g = readGraph(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const openMs = performance.now() - t;
t = performance.now();
snaps(g, START.lon, START.lat);
const indexMs = performance.now() - t;
const { km } = components(g);
const terrain = new Terrain(join(out, `${region}-terrain.pmtiles`), 12);

async function gainOf(coords) {
  const p = resample(coords);
  const keys = new Set();
  for (let i = 0; i < p.length; i += 2) keys.add(terrain.tileOf(p[i], p[i + 1]));
  await terrain.loadAll([...keys]);
  const elev = [];
  for (let i = 0; i < p.length; i += 2) elev.push(terrain.sampleLoaded(p[i], p[i + 1]));
  return climb(elev);
}

console.log(JSON.stringify({ graphBytes: file.byteLength, vertices: g.V, edges: g.E, pieces: km.length, openMs: +openMs.toFixed(0), firstSnapMs: +indexMs.toFixed(0) }));
let pass = 0;
for (const target of TARGETS) {
  t = performance.now();
  const r = routeBetween(g, START, target);
  const ms = performance.now() - t;
  if (!r) {
    console.log(JSON.stringify({ target: target.name, result: "no route" }));
    continue;
  }
  const agency = (target.roundTripMi / 2) * MILE;
  const off = (r.distanceM - agency) / agency;
  const ok = Math.abs(off) <= 0.1;
  if (ok) pass++;
  const { gain, loss } = await gainOf(r.coords);
  const via = [];
  for (const e of r.edges) {
    const n = g.names[g.edgeName[e]] || "(unnamed)";
    if (via.at(-1) !== n) via.push(n);
  }
  // The routed line's own length, as a check on the line against the summed edge costs.
  let drawn = 0;
  for (let i = 2; i < r.coords.length; i += 2) {
    const [x0, y0, x1, y1] = [r.coords[i - 2], r.coords[i - 1], r.coords[i], r.coords[i + 1]];
    const dLat = ((y1 - y0) * Math.PI) / 180;
    const dLon = ((x1 - x0) * Math.PI) / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos((y0 * Math.PI) / 180) * Math.cos((y1 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    drawn += 2 * 6371008.8 * Math.asin(Math.sqrt(h));
  }
  console.log(JSON.stringify({
    target: target.name,
    agencyOneWayKm: +(agency / 1000).toFixed(3),
    routedKm: +(r.distanceM / 1000).toFixed(3),
    offPct: +(off * 100).toFixed(1),
    pass: ok,
    startSnapM: +r.from.distanceM.toFixed(1),
    endSnapM: +r.to.distanceM.toFixed(1),
    pieceKm: Math.round(km[r.from.comp]),
    gainM: Math.round(gain),
    lossM: Math.round(loss),
    edgeUpM: Math.round(r.upM),
    drawnKm: +(drawn / 1000).toFixed(3),
    routeMs: +ms.toFixed(1),
    via,
  }));
}
await terrain.close();
console.log(JSON.stringify({ source: SOURCE, passed: pass, of: TARGETS.length }));
process.exit(pass === TARGETS.length ? 0 : 1);
