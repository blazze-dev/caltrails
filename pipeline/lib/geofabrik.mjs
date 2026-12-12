// Pick the Geofabrik extract for a bounding box, using Geofabrik's own index of extract polygons.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ageDays, download } from "./util.mjs";

const INDEX_URL = "https://download.geofabrik.de/index-v1.json";

export async function loadIndex(cacheDir) {
  const path = join(cacheDir, "geofabrik", "index-v1.json");
  if (ageDays(path) > 7) await download(INDEX_URL, path);
  return JSON.parse(await readFile(path, "utf8"));
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygons(geometry) {
  if (!geometry) return [];
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function contains(geometry, x, y) {
  return polygons(geometry).some(([outer, ...holes]) => inRing(x, y, outer) && !holes.some((h) => inRing(x, y, h)));
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}

function area(geometry) {
  return polygons(geometry).reduce((sum, [outer]) => sum + ringArea(outer), 0);
}

// A 41 x 41 grid over the box, edges included.
export function samples([w, s, e, n], steps = 40) {
  const pts = [];
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) pts.push([w + ((e - w) * i) / steps, s + ((n - s) * j) / steps]);
  return pts;
}

// Share of the box (by sample points) that falls inside the polygon of any of the extracts.
export function coverage(features, box) {
  const list = Array.isArray(features) ? features : [features];
  const pts = samples(box);
  return pts.filter(([x, y]) => list.some((f) => contains(f.geometry, x, y))).length / pts.length;
}

// Grid points outside every one of the extracts, each with the smallest other Geofabrik
// extract that holds it (null: no extract holds it, open sea).
export function missing(index, features, box) {
  const withPbf = index.features.filter((f) => f.properties.urls?.pbf && f.geometry);
  return samples(box)
    .filter(([x, y]) => !features.some((f) => contains(f.geometry, x, y)))
    .map(([x, y]) => {
      const holders = withPbf.filter((f) => contains(f.geometry, x, y)).sort((a, b) => area(a.geometry) - area(b.geometry));
      return { point: [+x.toFixed(4), +y.toFixed(4)], heldBy: holders[0]?.properties.id ?? null };
    });
}

// The extracts for a box. A pinned region names its own list (HANDOFF section 5), merged with
// osmium before the clip. Otherwise the smallest extract whose polygon holds the whole box, or,
// if none does, the one covering most of it.
export function pickExtracts(index, box, pinnedIds) {
  const withPbf = index.features.filter((f) => f.properties.urls?.pbf && f.geometry);
  if (pinnedIds?.length) {
    const features = pinnedIds.map((id) => {
      const f = withPbf.find((g) => g.properties.id === id);
      if (!f) throw new Error(`pinned Geofabrik extract "${id}" is not in the index`);
      return f;
    });
    return { features, coverage: coverage(features, box), how: "pinned" };
  }
  const scored = withPbf.map((f) => ({ features: [f], coverage: coverage(f, box), area: area(f.geometry) }));
  const whole = scored.filter((c) => c.coverage === 1).sort((a, b) => a.area - b.area);
  if (whole.length) return { ...whole[0], how: "smallest extract holding the whole box" };
  scored.sort((a, b) => b.coverage - a.coverage || a.area - b.area);
  return { ...scored[0], how: "no extract holds the whole box; largest coverage" };
}

// Coverage split into land and sea, with `isLand(lon, lat)` from lib/land.mjs. Returns counts
// and the grid points outside every extract, each marked land or sea.
export function coverageByLand(features, box, isLand) {
  const out = { land: { covered: 0, total: 0 }, sea: { covered: 0, total: 0 }, outside: [] };
  for (const [x, y] of samples(box)) {
    const kind = isLand(x, y) ? "land" : "sea";
    const covered = features.some((f) => contains(f.geometry, x, y));
    out[kind].total++;
    if (covered) out[kind].covered++;
    else out.outside.push({ point: [+x.toFixed(4), +y.toFixed(4)], kind });
  }
  return out;
}
