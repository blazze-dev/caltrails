// A finger is far wider than a map dot, so a tap takes the closest point feature within reach.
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
