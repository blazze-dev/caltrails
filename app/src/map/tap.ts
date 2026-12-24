// A finger is far wider than a map dot or line, so a tap takes what is closest within reach.
// No runtime imports, so Node runs this same file (src/map/test/check-map.mjs).
import type { Map, MapGeoJSONFeature, PointLike } from "maplibre-gl";

/** Half the side of the square searched around a tap, in CSS px: a 48 px touch target. */
export const TAP_REACH = 24;

export function nearestAt(map: Map, at: { x: number; y: number }, layer: string): MapGeoJSONFeature | undefined {
  if (!map.getLayer(layer)) return undefined;
  const box: [PointLike, PointLike] = [[at.x - TAP_REACH, at.y - TAP_REACH], [at.x + TAP_REACH, at.y + TAP_REACH]];
  let best: MapGeoJSONFeature | undefined;
  let bestDistance = Infinity;
  for (const feature of map.queryRenderedFeatures(box, { layers: [layer] })) {
    if (feature.geometry.type !== "Point") return best ?? feature;
    const p = map.project(feature.geometry.coordinates as [number, number]);
    const distance = Math.hypot(p.x - at.x, p.y - at.y);
    if (distance < bestDistance) [best, bestDistance] = [feature, distance];
  }
  return best;
}

/** The trail line layers a tap can land on (app/style/style.ts). */
export const TRAIL_LAYERS = ["trail", "trail-faint", "trail-closed", "trail-casing"];

type XY = { x: number; y: number };

/** Distance in px from `p` to the segment from `a` to `b`. */
export function segmentDistance(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** A trail way under a tap: its tile properties and how far off the line the finger was, px. */
export type TappedLine = { hikeId: string | null; name: string | null; distance: number };

/** Trail ways within TAP_REACH of the tap, closest first. */
export function linesAt(map: Map, at: XY): TappedLine[] {
  const layers = TRAIL_LAYERS.filter((id) => map.getLayer(id));
  if (!layers.length) return [];
  const box: [PointLike, PointLike] = [[at.x - TAP_REACH, at.y - TAP_REACH], [at.x + TAP_REACH, at.y + TAP_REACH]];
  const out: TappedLine[] = [];
  for (const f of map.queryRenderedFeatures(box, { layers })) {
    const g = f.geometry;
    const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    let distance = Infinity;
    for (const line of lines) {
      const px = (line as [number, number][]).map((c) => map.project(c));
      for (let i = 1; i < px.length; i++) distance = Math.min(distance, segmentDistance(at, px[i - 1], px[i]));
    }
    if (distance <= TAP_REACH) out.push({ hikeId: (f.properties.hike_id as string) || null, name: (f.properties.name as string) || null, distance });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

type Matchable = { id: string; name: string; bbox: [number, number, number, number]; mergedIds?: string[] };

/**
 * The hikes those ways belong to, closest first, at most `max`, as indexes into `hikes`. A way
 * matches by hike_id; one without it (an older pack) by its name, among the hikes whose box holds
 * the tapped point.
 */
export function hikesForLines(lines: TappedLine[], hikes: readonly Matchable[], at: { lng: number; lat: number }, max = 3): number[] {
  const out: number[] = [];
  if (!lines.length) return out;
  const byId = new globalThis.Map<string, number>();
  hikes.forEach((h, i) => {
    byId.set(h.id, i);
    for (const old of h.mergedIds ?? []) byId.set(old, i);
  });
  const margin = 0.002; // about 200 m: a box drawn from simplified lines
  for (const line of lines) {
    let i = line.hikeId ? byId.get(line.hikeId) : undefined;
    if (i === undefined && line.name) {
      const name = line.name.toLowerCase();
      const found = hikes.findIndex(
        ({ name: n, bbox: b }) => n.toLowerCase() === name && at.lng >= b[0] - margin && at.lng <= b[2] + margin && at.lat >= b[1] - margin && at.lat <= b[3] + margin,
      );
      if (found >= 0) i = found;
    }
    if (i !== undefined && !out.includes(i)) out.push(i);
    if (out.length === max) break;
  }
  return out;
}
