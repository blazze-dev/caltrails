// Shade along each hike, from the High Resolution Canopy Height Maps by Meta and the World
// Resources Institute (2024, CC BY 4.0), for the `shade` field of the search file (FORMAT.md) and
// Ask CalTrails' "in the shade" requests.
//
// Why canopy height and not a land cover map: ESA WorldCover 2021, tried first on 2026-12-15,
// files Marin's coastal scrub and Mount Tamalpais' chaparral under "tree cover", so the open Alta,
// Bobcat and Miwok trails read 74 to 94% shaded. Height tells a 20 m redwood from 2 m coyote
// brush: on the same trails it reads 0 to 7%, while Steep Ravine, Cataract and Ben Johnson stay
// at 89 to 100%.
//
// The global set comes as one GeoTIFF per zoom 9 Web Mercator tile, named by quadkey: 65,536 px
// square (about 1.2 m at the equator, 1 m at 37 N), one strip per row, 8-bit heights in metres,
// 0 for bare ground and water. A tile the set lacks (open sea) is a 404. Tiles are 250 to 700 MB,
// so a region is read one tile at a time and each tile is deleted after use unless kept.
//
// A point is shaded when at least half of the 7 x 7 pixels around it (about 7 m square at 37 N)
// hold canopy of 3 m or more: tall enough to shade a walker, while knee-high scrub does not count.
// A hike's shade is the share of its points, every 10 m along the walk, that are shaded.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fromFile } from "geotiff";
import { download, log, seconds } from "./util.mjs";

export const CANOPY = {
  name: "High Resolution Canopy Height Maps (Meta and WRI, 2024), global v6",
  licence: "CC BY 4.0",
  base: "https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/",
  credit: "Canopy height: Meta and World Resources Institute (WRI), 2024, CC BY 4.0; source imagery © 2016 Maxar",
};
export const SHADE_HEIGHT_M = 3;
const ZOOM = 9;
const RADIUS = 3; // 7 x 7 pixels
const BAND_ROWS = 1024;
const R = 6378137;

/** Quadkey of the zoom 9 Web Mercator tile holding a point. */
export function quadkey(lon, lat, z = ZOOM) {
  const n = 2 ** z;
  const x = Math.min(n - 1, Math.floor(((lon + 180) / 360) * n));
  const r = (lat * Math.PI) / 180;
  const y = Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n));
  let q = "";
  for (let i = z; i > 0; i--) {
    const m = 1 << (i - 1);
    q += String((x & m ? 1 : 0) + (y & m ? 2 : 0));
  }
  return q;
}

const mercator = (lon, lat) => [(R * lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];

/**
 * Shade share for each walk. walks: an array of flat [lon, lat, ...] point lists (one per hike,
 * points every 10 m). Returns { shares, tiles, missing }: shares[i] is 0 to 1 with 2 decimals, or
 * null when no point of walk i lies in a tile the set has.
 */
export async function shadeOf(walks, cacheDir, { keep = false } = {}) {
  // Points grouped by tile: walk index, lon, lat.
  const byTile = new Map();
  walks.forEach((pts, w) => {
    for (let i = 0; i < pts.length; i += 2) {
      const q = quadkey(pts[i], pts[i + 1]);
      let list = byTile.get(q);
      if (!list) byTile.set(q, (list = []));
      list.push(w, pts[i], pts[i + 1]);
    }
  });
  const known = new Uint32Array(walks.length);
  const shaded = new Uint32Array(walks.length);
  const tiles = [];
  const missing = [];
  for (const [q, list] of [...byTile].sort((a, b) => a[0].localeCompare(b[0]))) {
    const url = `${CANOPY.base}${q}.tif`;
    const path = join(cacheDir, `${q}.tif`);
    const cached = existsSync(path);
    if (!cached) {
      const head = await fetch(url, { method: "HEAD" });
      if (head.status === 404) {
        missing.push(q);
        log(`canopy ${q}: not in the set (sea), ${list.length / 3} points unknown`);
        continue;
      }
      await download(url, path);
    }
    const t = performance.now();
    const image = await (await fromFile(path)).getImage();
    const size = image.getWidth();
    const [ox, oy] = image.getOrigin();
    const [rx, ry] = image.getResolution();
    // Pixel of every point, sorted by row so each band of rows is read once.
    const n = list.length / 3;
    const col = new Int32Array(n);
    const row = new Int32Array(n);
    const order = new Uint32Array(n);
    for (let k = 0; k < n; k++) {
      const [x, y] = mercator(list[3 * k + 1], list[3 * k + 2]);
      col[k] = Math.floor((x - ox) / rx);
      row[k] = Math.floor((y - oy) / ry);
      order[k] = k;
    }
    order.sort((a, b) => row[a] - row[b]);
    let k = 0;
    while (k < n) {
      const band = Math.floor(row[order[k]] / BAND_ROWS);
      let end = k;
      let c0 = Infinity;
      let c1 = -Infinity;
      while (end < n && Math.floor(row[order[end]] / BAND_ROWS) === band) {
        c0 = Math.min(c0, col[order[end]]);
        c1 = Math.max(c1, col[order[end]]);
        end++;
      }
      // Pixels outside the tile are left out of a point's window, not read from the next tile.
      const x0 = Math.max(0, c0 - RADIUS);
      const x1 = Math.min(size, c1 + RADIUS + 1);
      const y0 = Math.max(0, band * BAND_ROWS - RADIUS);
      const y1 = Math.min(size, (band + 1) * BAND_ROWS + RADIUS);
      const [data] = await image.readRasters({ window: [x0, y0, x1, y1] });
      const w = x1 - x0;
      for (; k < end; k++) {
        const p = order[k];
        let all = 0;
        let tall = 0;
        for (let r = Math.max(y0, row[p] - RADIUS); r <= Math.min(y1 - 1, row[p] + RADIUS); r++) {
          for (let c = Math.max(x0, col[p] - RADIUS); c <= Math.min(x1 - 1, col[p] + RADIUS); c++) {
            all++;
            if (data[(r - y0) * w + (c - x0)] >= SHADE_HEIGHT_M) tall++;
          }
        }
        const walk = list[3 * p];
        known[walk]++;
        if (all && tall * 2 >= all) shaded[walk]++;
      }
    }
    tiles.push({ quadkey: q, url });
    const drop = !keep && !cached;
    log(`canopy ${q}: ${n} points, ${seconds(t)}${cached ? ", cached tile" : ""}${drop ? ", tile deleted after use (--keep-canopy keeps it)" : ""}`);
    if (drop) await rm(path, { force: true });
  }
  const shares = walks.map((_, i) => (known[i] ? +(shaded[i] / known[i]).toFixed(2) : null));
  return { shares, tiles, missing };
}
