#!/usr/bin/env node
// Gate check for job 1.2: is a named trail drawn in the trail tiles at a given zoom?
//   node pipeline/check-trails.mjs <trails.pmtiles> "<name>" <west,south,east,north> [zoom=12]
// Reads every tile at that zoom over the box and sums the length of the features in layer
// "trail" carrying that exact name. Exits non-zero when there are none.
import { haversine } from "./lib/osm.mjs";
import { lonLatToTile, readTile } from "./lib/mvt.mjs";

const [archive, name, boxArg, zArg = "12"] = process.argv.slice(2);
if (!archive || !name || !boxArg) {
  console.error('usage: node pipeline/check-trails.mjs <trails.pmtiles> "<name>" <west,south,east,north> [zoom]');
  process.exit(2);
}
const z = Number(zArg);
const [w, s, e, n] = boxArg.split(",").map(Number);
const [x0, y0] = lonLatToTile(w, n, z);
const [x1, y1] = lonLatToTile(e, s, z);

const toLonLat = (x, y, tx, ty, extent) => {
  const size = 2 ** z;
  const lon = ((tx + x / extent) / size) * 360 - 180;
  const yy = Math.PI * (1 - (2 * (ty + y / extent)) / size);
  return [lon, (Math.atan(Math.sinh(yy)) * 180) / Math.PI];
};

let tiles = 0;
let features = 0;
let metres = 0;
const kinds = new Map();
const layerCounts = {};
for (let tx = x0; tx <= x1; tx++) {
  for (let ty = y0; ty <= y1; ty++) {
    const layers = readTile(archive, z, tx, ty);
    if (!layers) continue;
    tiles++;
    for (const [lname, layer] of Object.entries(layers)) layerCounts[lname] = (layerCounts[lname] ?? 0) + layer.features.length;
    const trail = layers.trail;
    if (!trail) continue;
    for (const f of trail.features) {
      if (f.props.name !== name) continue;
      features++;
      const key = `${f.props.kind}${f.props.difficulty ? `/${f.props.difficulty}` : ""}`;
      kinds.set(key, (kinds.get(key) ?? 0) + 1);
      for (const part of f.geometry) {
        for (let i = 1; i < part.length; i++) {
          // Only the part inside the tile counts; the buffer is drawn by the neighbour too.
          const [ax, ay] = part[i - 1];
          const [bx, by] = part[i];
          const inside = (p) => p[0] >= 0 && p[0] <= trail.extent && p[1] >= 0 && p[1] <= trail.extent;
          if (!inside(part[i - 1]) && !inside(part[i])) continue;
          const a = toLonLat(ax, ay, tx, ty, trail.extent);
          const b = toLonLat(bx, by, tx, ty, trail.extent);
          metres += haversine(a[0], a[1], b[0], b[1]);
        }
      }
    }
  }
}

console.log(JSON.stringify({ name, zoom: z, tiles, layerFeatures: layerCounts, features, kinds: Object.fromEntries(kinds), drawnKm: +(metres / 1000).toFixed(2) }));
process.exit(features > 0 ? 0 : 1);
