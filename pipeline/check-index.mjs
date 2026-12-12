#!/usr/bin/env node
// Gate check for job 2.3: 15 named hikes, before and after the index fixes, plus the three
// statements the gate names.
//   node pipeline/check-index.mjs <old-hikes.json> [new-hikes.json=out/norcal/norcal-hikes.json]
// Old time is the new formula applied to the old distance and climb (the old index had none);
// old difficulty is the old effort rule. Exits non-zero when a named statement fails.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { haversine } from "./lib/osm.mjs";
import { timeOf } from "./lib/hike-build.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const [oldPath, newPath = join(HERE, "out", "norcal", "norcal-hikes.json")] = process.argv.slice(2);
if (!oldPath) {
  console.error("usage: node pipeline/check-index.mjs <old-hikes.json> [new-hikes.json]");
  process.exit(2);
}
const load = (p) => new Map(JSON.parse(readFileSync(p, "utf8")).hikes.map((h) => [h.id, h]));
const before = load(oldPath);
const after = load(newPath);
const allNew = [...after.values()];

const IDS = [
  "r3289187", // Mount Whitney Trail
  "r16865193", // Congress Trail
  "r1225378", // Pacific Crest Trail
  "r3094865", // Tahoe Rim Trail
  "r6451906", // Mist Trail
  "r16315186", // Half Dome Trail
  "r4137055", // Four Mile Trail
  "r19110403", // Dipsea Trail
  "r19110405", // Steep Ravine Trail
  "w12172874", // Tennessee Valley Trail
  "w27030041", // Lassen Peak Trail
  "r19027186", // Bumpass Hell Trail
  "r20627277", // Sentinel Dome Trail
  "r16759394", // Clouds Rest Trail
  "r7139363", // High Peaks Trail
];

const fmt = (v, d = 1) => (v === null || v === undefined ? "-" : Number(v).toFixed(d));
console.log("| Hike | Distance km old > new | Climb m old > new | Gain from start m old > new | Shape old > new | Time h old > new | Difficulty old > new | Kind |");
console.log("|---|---|---|---|---|---|---|---|");
for (const id of IDS) {
  const o = before.get(id);
  const n = after.get(id);
  if (!o || !n) {
    console.log(`| ${id} | missing in ${o ? "new" : "old"} index | | | | | | |`);
    continue;
  }
  const oldTime = timeOf(o.distanceKm, o.climbM);
  console.log(`| ${n.name} | ${fmt(o.distanceKm, 2)} > ${fmt(n.distanceKm, 2)} | ${fmt(o.climbM, 0)} > ${fmt(n.climbM, 0)} | ${fmt(o.gainM, 0)} > ${fmt(n.gainM, 0)} | ${o.shape} > ${n.shape} | ${fmt(oldTime)} > ${fmt(n.timeH)} | ${o.difficulty} > ${n.difficulty} | ${n.kind} |`);
}

// The three statements.
const PORTAL = [-118.2400, 36.5866]; // Whitney Portal, the trailhead at the road's end
const whitney = after.get("r3289187");
const fromPortalM = haversine(whitney.start[0], whitney.start[1], PORTAL[0], PORTAL[1]);
const whitneyOk = fromPortalM < 1000 && whitney.gainM > whitney.lossM;
const congress = after.get("r16865193");
const congressOk = congress.shape === "lollipop" || congress.shape === "loop";
const pct = allNew.filter((h) => /^pacific crest trail$/i.test(h.name) || /^PCT\b/.test(h.name));
const pctOk = pct.length > 0 && pct.every((h) => h.kind === "long-trail");
console.log(JSON.stringify({
  whitney: { pass: whitneyOk, startFromPortalM: Math.round(fromPortalM), gainM: whitney.gainM, lossM: whitney.lossM, trailhead: whitney.trailhead?.name ?? null },
  congress: { pass: congressOk, shape: congress.shape, km: congress.distanceKm },
  pacificCrest: { pass: pctOk, records: pct.length, kinds: [...new Set(pct.map((h) => h.kind))] },
}));
process.exit(whitneyOk && congressOk && pctOk ? 0 : 1);
