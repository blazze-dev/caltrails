#!/usr/bin/env node
// Gate check for job 2.1: how much of a region's box the merged Geofabrik extracts cover, on the
// same 41 x 41 grid build-region uses, split into land and sea by the basemap's land polygons.
//   node pipeline/check-coverage.mjs [region=norcal]
// Reads out/<region>/manifest.json (extract ids, box), the cached Geofabrik index and the
// basemap pack. Exits non-zero when any land point lies outside every extract.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { coverage, coverageByLand, missing } from "./lib/geofabrik.mjs";
import { landTest } from "./lib/land.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const region = process.argv[2] ?? "norcal";
const out = join(HERE, "out", region);
const manifest = JSON.parse(await readFile(join(out, "manifest.json"), "utf8"));
const index = JSON.parse(await readFile(join(HERE, ".cache", "geofabrik", "index-v1.json"), "utf8"));
const ids = manifest.sources.osm.extracts.map((e) => e.id);
const features = ids.map((id) => index.features.find((f) => f.properties.id === id));
const box = manifest.box;
const split = coverageByLand(features, box, landTest(join(out, `${region}-base.pmtiles`)));
const held = new Map(missing(index, features, box).map((m) => [m.point.join(","), m.heldBy]));
const result = {
  extracts: ids,
  grid: { points: 1681, covered: Math.round(coverage(features, box) * 1681), share: +coverage(features, box).toFixed(4) },
  land: { ...split.land, share: +(split.land.covered / split.land.total).toFixed(4) },
  sea: split.sea,
  outside: split.outside.map((o) => ({ ...o, heldBy: held.get(o.point.join(",")) ?? null })),
};
console.log(JSON.stringify(result));
process.exit(split.outside.some((o) => o.kind === "land") ? 1 : 0);
