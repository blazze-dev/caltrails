// Attractions along a hike (job 2.5): OSM waterfalls, viewpoints, peaks, lakes, rivers, beaches,
// cave entrances and hot springs within 150 m of the line. Point features count named or not;
// lakes and rivers only when named, so every stock pond and ditch stays out.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { haversine } from "./osm.mjs";

export const ATTRACTION_M = 150;
const LAKE_WATER = new Set(["lake", "pond", "reservoir", "lagoon", "oxbow"]);

export function attractionKind(t) {
  if (t.waterway === "waterfall" || t.natural === "waterfall") return "waterfall";
  if (t.tourism === "viewpoint") return "viewpoint";
  if (t.natural === "peak" || t.natural === "volcano") return "peak";
  if (t.natural === "beach") return "beach";
  if (t.natural === "cave_entrance") return "cave";
  if (t.natural === "hot_spring" || t.natural === "geyser") return "hot_spring";
  if (t.name && ((t.natural === "water" && (!t.water || LAKE_WATER.has(t.water))) || t.landuse === "reservoir")) return "lake";
  if (t.name && t.waterway === "river") return "river";
  return null;
}

function points(geometry) {
  const out = [];
  const take = (ring, max) => {
    const step = Math.max(1, Math.floor(ring.length / max));
    for (let i = 0; i < ring.length; i += step) out.push(ring[i]);
  };
  if (geometry.type === "Point") out.push(geometry.coordinates);
  else if (geometry.type === "LineString") take(geometry.coordinates, 400);
  else if (geometry.type === "MultiLineString") for (const l of geometry.coordinates) take(l, 200);
  else if (geometry.type === "Polygon") take(geometry.coordinates[0], 400);
  else if (geometry.type === "MultiPolygon") for (const p of geometry.coordinates) take(p[0], 200);
  return out;
}

// From the place export lib/places.mjs writes (work/<id>-places.geojsonl).
export async function readAttractions(placesGeojsonl) {
  const list = [];
  for await (const line of createInterface({ input: createReadStream(placesGeojsonl), crlfDelay: Infinity })) {
    const text = line.replace(/^\x1e/, "");
    if (!text) continue;
    const f = JSON.parse(text);
    const t = f.properties ?? {};
    const kind = attractionKind(t);
    if (!kind) continue;
    const pts = points(f.geometry);
    if (pts.length) list.push({ kind, name: t.name ?? null, osm: `${t["@type"]?.[0] ?? "x"}${t["@id"] ?? ""}`, points: pts });
  }
  return list;
}

// near(pieces) for a hike walk given as flat [lon, lat, ...] pieces: the attractions within
// ATTRACTION_M of it, one per feature, each with its nearest point and the distance along the
// walk (km) where it comes closest.
export function attractionIndex(list) {
  const CELL = 0.002;
  const cells = new Map();
  list.forEach((a, i) => {
    for (const [x, y] of a.points) {
      const k = `${Math.floor(x / CELL)}/${Math.floor(y / CELL)}`;
      if (!cells.has(k)) cells.set(k, new Set());
      cells.get(k).add(i);
    }
  });
  return (pieces) => {
    const found = new Map(); // feature index -> { d, point, atM }
    let base = 0;
    for (const c of pieces) {
      const lat0 = (c[1] * Math.PI) / 180;
      const kx = 111320 * Math.cos(lat0);
      const ky = 110540;
      let walked = 0;
      for (let i = 2; i < c.length; i += 2) {
        const ax = c[i - 2], ay = c[i - 1], bx = c[i], by = c[i + 1];
        const seg = haversine(ax, ay, bx, by);
        const cx0 = Math.floor(Math.min(ax, bx) / CELL) - 1, cx1 = Math.floor(Math.max(ax, bx) / CELL) + 1;
        const cy0 = Math.floor(Math.min(ay, by) / CELL) - 1, cy1 = Math.floor(Math.max(ay, by) / CELL) + 1;
        for (let x = cx0; x <= cx1; x++) for (let y = cy0; y <= cy1; y++) {
          for (const fi of cells.get(`${x}/${y}`) ?? []) {
            for (const p of list[fi].points) {
              const px = (p[0] - ax) * kx, py = (p[1] - ay) * ky;
              const dx = (bx - ax) * kx, dy = (by - ay) * ky;
              const len2 = dx * dx + dy * dy;
              const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
              const d = Math.hypot(px - t * dx, py - t * dy);
              if (d > ATTRACTION_M) continue;
              const prev = found.get(fi);
              if (!prev || d < prev.d) found.set(fi, { d, point: p, atM: base + walked + t * seg });
            }
          }
        }
        walked += seg;
      }
      base += walked;
    }
    // One entry per named place (OSM often maps a lake or a river as several features), and one
    // per unnamed place 100 m or more from another of its kind; the nearest to the walk is kept.
    const all = [...found].map(([fi, v]) => ({ kind: list[fi].kind, name: list[fi].name, osm: list[fi].osm, point: [+v.point[0].toFixed(5), +v.point[1].toFixed(5)], atKm: +(v.atM / 1000).toFixed(2), d: v.d }));
    all.sort((a, b) => a.d - b.d);
    const kept = [];
    for (const a of all) {
      const dup = kept.some((k) => k.kind === a.kind && (a.name ? k.name === a.name : !k.name && haversine(k.point[0], k.point[1], a.point[0], a.point[1]) < 100));
      if (!dup) kept.push(a);
    }
    return kept.map(({ d, ...a }) => a).sort((a, b) => a.atKm - b.atKm);
  };
}
