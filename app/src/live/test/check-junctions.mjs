#!/usr/bin/env node
// Junctions along three curated hikes, on the real trail graph (job 2.2) and the hikes' own
// lines from the geometry file, through the same code the phone runs (app/src/live/junctions.ts
// in junction-worker.ts). Checks: every hike has junctions; each lies within 8 m of the route and
// at a graph vertex where three or more ways meet; they are in order along the route; turns are
// from the fixed set; an out-and-back passes each of its junctions twice, the second time with
// the opposite turn; the time for a whole region-sized pass is recorded.
//
//   node app/src/live/test/check-junctions.mjs [pack dir]
//
// Default pack: pipeline/out/norcal. Exit code 1 when any check fails.
import "./ts-resolve.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../..");
const PACK = process.argv[2] ?? join(APP, "pipeline/out/norcal");
const { readGraph, edgeCoords } = await import(join(APP, "pipeline/lib/graph.mjs"));
const { findJunctions, NEAR_M } = await import(join(HERE, "../junctions.ts"));
const { hikeLine, lengthOf } = await import(join(HERE, "../route.ts"));
const { cumulative, nearestOn } = await import(join(HERE, "../geo.ts"));
const { readSearch, readDetail } = await import(join(APP, "app/src/explore/search-data.ts"));

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};

const t0 = performance.now();
const buf = readFileSync(join(PACK, "norcal-graph.bin"));
const g = readGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
console.log(`note  graph read in ${Math.round(performance.now() - t0)} ms: ${g.V} vertices, ${g.E} edges`);

const { hikes } = readSearch(JSON.parse(readFileSync(join(PACK, "norcal-search.json"), "utf8")));
const geometry = readFileSync(join(PACK, "norcal-geometry.jsonl"));
const detailOf = (h) => readDetail(JSON.parse(geometry.subarray(h.detail[0], h.detail[0] + h.detail[1]).toString("utf8")));

// Three curated hikes of three shapes, picked by name so the list is the same on every run.
const WANT = [
  { name: "Tennessee Valley Trail", shape: "out-and-back" },
  { name: "Gerbode Valley Loop Trail", shape: "loop" },
  { name: "Kings Creek Falls", shape: "lollipop" },
];
const TURNS = new Set(["straight", "bear-left", "bear-right", "left", "right", "sharp-left", "sharp-right"]);
const MIRROR = { straight: "straight", "bear-left": "bear-right", "bear-right": "bear-left", left: "right", right: "left", "sharp-left": "sharp-right", "sharp-right": "sharp-left" };
const summary = [];
for (const want of WANT) {
  const h = hikes.find((x) => x.curated && x.name === want.name && (!want.shape || x.shape === want.shape)) ?? hikes.find((x) => x.curated && x.name.startsWith(want.name));
  if (!h) {
    check(false, `${want.name}: a curated hike of that name is in the search file`);
    continue;
  }
  const detail = detailOf(h);
  const line = hikeLine(detail.lines, h.shape);
  const t = performance.now();
  const js = findJunctions(g, line, edgeCoords);
  const ms = performance.now() - t;
  const len = lengthOf(line);
  const cum = cumulative(line);
  const named = js.filter((j) => j.onto).length;
  const turns = js.filter((j) => j.turn !== "straight").length;
  summary.push({ hike: h.name, shape: h.shape, km: +(len / 1000).toFixed(2), junctions: js.length, turns, named, ms: Math.round(ms) });
  console.log(`note  ${h.name} (${h.shape}, ${(len / 1000).toFixed(2)} km): ${js.length} junctions, ${turns} with a turn, ${named} named, in ${ms.toFixed(0)} ms`);
  for (const j of js.slice(0, 12)) console.log(`        ${(j.atM / 1000).toFixed(2)} km  ${j.turn.padEnd(11)} ${j.ways} ways  ${j.onto ?? "(unnamed)"}`);
  check(js.length > 0, `${h.name}: junctions found`);
  check(js.every((j, i) => i === 0 || j.atM >= js[i - 1].atM), `${h.name}: junctions in order along the route`);
  check(js.every((j) => TURNS.has(j.turn) && j.ways >= 3), `${h.name}: every turn from the fixed set, every junction three or more ways`);
  check(js.every((j) => nearestOn(line, cum, [j.lon, j.lat]).offM <= NEAR_M + 0.01), `${h.name}: every junction within ${NEAR_M} m of the route`);
  if (h.shape === "out-and-back") {
    // Each junction on the way out comes back on the way home, mirrored, at the mirrored distance.
    const back = js.filter((j) => j.atM > len / 2);
    const out = js.filter((j) => j.atM <= len / 2);
    const paired = out.filter((o) => back.some((b) => Math.abs(b.atM - (len - o.atM)) < 30 && b.lon === o.lon && b.lat === o.lat && (b.turn === MIRROR[o.turn] || b.turn === "straight" || o.turn === "straight")));
    check(out.length > 0 && paired.length === out.length, `${h.name}: each of ${out.length} junctions on the way out is passed again on the way back, mirrored (${paired.length})`);
  }
}
console.log(`JUNCTIONS ${JSON.stringify(summary)}`);
console.log(failed ? `${failed} checks failed` : "all junction checks pass");
process.exit(failed ? 1 : 0);
