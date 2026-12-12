// Land or sea at a point, read from the basemap pack's "earth" layer (Protomaps: every land
// polygon; lakes sit on top of it in "water", so a lake counts as land here). Used to split
// coverage into land and sea: open sea holds no OSM trails, so only land has to be covered.
import { lonLatToTile, readTile } from "./mvt.mjs";

const ZOOM = 9; // about 40 m per tile unit at 4096 extent; plenty for a 41 x 41 grid

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Returns isLand(lon, lat). Tiles are read once and kept.
export function landTest(baseArchive, z = ZOOM) {
  const tiles = new Map();
  return (lon, lat) => {
    const [tx, ty] = lonLatToTile(lon, lat, z);
    const key = `${tx}/${ty}`;
    if (!tiles.has(key)) tiles.set(key, readTile(baseArchive, z, tx, ty)?.earth ?? null);
    const earth = tiles.get(key);
    if (!earth) return false;
    const n = 2 ** z;
    const px = (((lon + 180) / 360) * n - tx) * earth.extent;
    const r = (lat * Math.PI) / 180;
    const py = (((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - ty) * earth.extent;
    // Even-odd over each feature's rings handles holes; any feature holding the point is land.
    return earth.features.some((f) => f.geometry.reduce((inside, ring) => (inRing(px, py, ring) ? !inside : inside), false));
  };
}
