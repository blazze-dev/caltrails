// norcal-places.json (job 2.7, FORMAT.md): OSM towns and places for place search, with points.
import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { run } from "./util.mjs";

const PLACE_KINDS = ["city", "town", "village", "hamlet", "suburb", "neighbourhood", "locality", "island", "islet"];

function pointOf(geometry) {
  const c = geometry.coordinates;
  if (geometry.type === "Point") return c;
  const ring = geometry.type === "LineString" ? c : geometry.type === "Polygon" ? c[0] : geometry.type === "MultiPolygon" ? c[0][0] : geometry.type === "MultiLineString" ? c[0] : null;
  if (!ring?.length) return null;
  if (geometry.type === "LineString" || geometry.type === "MultiLineString") return ring[Math.floor(ring.length / 2)];
  let x = 0, y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}

// Cut place nodes (and named valleys) from the clip, export them, write the app file.
export async function buildPlaces(osmPbf, workDir, id, outFile, box) {
  const filtered = `${workDir}/${id}-placenames.osm.pbf`;
  const geojson = `${workDir}/${id}-placenames.geojsonl`;
  await run("osmium", ["tags-filter", osmPbf, `nwr/place=${PLACE_KINDS.join(",")}`, "nwr/natural=valley", "--overwrite", "--no-progress", "-o", filtered]);
  await run("osmium", ["export", filtered, "-f", "geojsonseq", "--geometry-types=point,linestring,polygon", "-a", "type,id", "--overwrite", "--no-progress", "-o", geojson]);
  const places = [];
  const seen = new Set();
  for await (const line of createInterface({ input: createReadStream(geojson), crlfDelay: Infinity })) {
    const text = line.replace(/^\x1e/, "");
    if (!text) continue;
    const f = JSON.parse(text);
    const t = f.properties ?? {};
    if (!t.name) continue;
    const kind = t.place && PLACE_KINDS.includes(t.place) ? t.place : t.natural === "valley" ? "valley" : null;
    if (!kind) continue;
    // A place mapped as both a node and an area is listed once, as its node.
    const key = `${t.name}|${kind}`;
    const p = pointOf(f.geometry);
    if (!p || p[0] < box[0] || p[0] > box[2] || p[1] < box[1] || p[1] > box[3]) continue;
    const point = [+p[0].toFixed(5), +p[1].toFixed(5)];
    const near = places.find((q) => q.key === key && Math.abs(q.point[0] - point[0]) < 0.02 && Math.abs(q.point[1] - point[1]) < 0.02);
    if (near) {
      if (f.geometry.type === "Point") near.point = point;
      continue;
    }
    const pop = Number(String(t.population ?? "").replace(/[, ]/g, ""));
    places.push({ key, name: t.name, kind, point, population: Number.isFinite(pop) && pop > 0 ? Math.round(pop) : null });
    seen.add(key);
  }
  places.sort((a, b) => a.name.localeCompare(b.name));
  const doc = { format: 1, region: id, built: new Date().toISOString(), count: places.length, places: places.map(({ key, ...p }) => p) };
  await writeFile(outFile, JSON.stringify(doc));
  return { count: places.length, byKind: places.reduce((acc, p) => ((acc[p.kind] = (acc[p.kind] ?? 0) + 1), acc), {}) };
}
