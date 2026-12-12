// Terrain heights on the phone, from the region's terrain pack: Mapterhorn 512 px WebP tiles in
// Terrarium encoding, metres = R * 256 + G + B / 256 - 32768 (HANDOFF section 5). Same tile zoom,
// pixel centres and bilinear sampling as pipeline/lib/terrain.mjs, so a height read here matches
// the one the pipeline used for a hike's climb.
//
// Used for the barometer's correction (stats.ts TerrainAt), elevation profiles and high points.
// Pass any PMTiles archive; the app's comes from OPFS through FileSource.
import type { PMTiles } from "pmtiles";

type Tile = { width: number; data: Float32Array } | null;

export type LinePoint = { d: number; lat: number; lon: number; e: number | null };

/** Decodes one Terrarium WebP tile without colour management, so the bytes stay as stored. */
async function decodeTerrarium(bytes: ArrayBuffer): Promise<Tile> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no 2d context for terrain tiles");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const px = ctx.getImageData(0, 0, width, height).data;
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = px[4 * i] * 256 + px[4 * i + 1] + px[4 * i + 2] / 256 - 32768;
  return { width, data };
}

export class TerrainSampler {
  readonly zoom: number;
  private readonly archive: PMTiles;
  private readonly maxTiles: number;
  private readonly tiles = new Map<string, Tile>();
  private readonly pending = new Map<string, Promise<Tile>>();

  /** `zoom` 12 is the terrain pack's top zoom. Each decoded tile holds about 1 MB. */
  constructor(archive: PMTiles, zoom = 12, maxTiles = 24) {
    this.archive = archive;
    this.zoom = zoom;
    this.maxTiles = maxTiles;
  }

  private project(lat: number, lon: number): [number, number] {
    const n = 2 ** this.zoom;
    const r = (lat * Math.PI) / 180;
    return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
  }

  private keyOf(lat: number, lon: number): string {
    const [fx, fy] = this.project(lat, lon);
    return `${Math.floor(fx)}/${Math.floor(fy)}`;
  }

  private async load(key: string): Promise<Tile> {
    if (this.tiles.has(key)) {
      const tile = this.tiles.get(key) ?? null;
      this.tiles.delete(key); // move to the newest end, for eviction order
      this.tiles.set(key, tile);
      return tile;
    }
    let job = this.pending.get(key);
    if (!job) {
      const [x, y] = key.split("/").map(Number);
      job = this.archive.getZxy(this.zoom, x, y).then((res) => (res?.data?.byteLength ? decodeTerrarium(res.data) : null));
      this.pending.set(key, job);
    }
    try {
      const tile = await job;
      this.tiles.set(key, tile);
      while (this.tiles.size > this.maxTiles) this.tiles.delete(this.tiles.keys().next().value as string);
      return tile;
    } finally {
      this.pending.delete(key);
    }
  }

  /** Loads the tile under a point. */
  async ensure(lat: number, lon: number): Promise<void> {
    await this.load(this.keyOf(lat, lon));
  }

  /** Loads every tile the points touch, at most `maxTiles` of them. */
  async ensureAlong(points: ReadonlyArray<{ lat: number; lon: number }>): Promise<void> {
    const keys = new Set(points.map((p) => this.keyOf(p.lat, p.lon)));
    await Promise.all([...keys].slice(0, this.maxTiles).map((k) => this.load(k)));
  }

  /** Height in metres from tiles already loaded; null if the tile is not loaded or not in the pack. */
  at(lat: number, lon: number): number | null {
    const [fx, fy] = this.project(lat, lon);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const tile = this.tiles.get(`${tx}/${ty}`);
    if (!tile) return null;
    const w = tile.width;
    const px = Math.min(Math.max((fx - tx) * w - 0.5, 0), w - 1);
    const py = Math.min(Math.max((fy - ty) * w - 0.5, 0), w - 1);
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(x0 + 1, w - 1);
    const y1 = Math.min(y0 + 1, w - 1);
    const dx = px - x0;
    const dy = py - y0;
    const d = tile.data;
    const top = d[y0 * w + x0] * (1 - dx) + d[y0 * w + x1] * dx;
    const bottom = d[y1 * w + x0] * (1 - dx) + d[y1 * w + x1] * dx;
    return top * (1 - dy) + bottom * dy;
  }

  /** Height at one point, loading its tile first. */
  async sample(lat: number, lon: number): Promise<number | null> {
    await this.ensure(lat, lon);
    return this.at(lat, lon);
  }

  /** Points every `stepM` metres along a line of [lon, lat] pairs, each with its height. */
  async sampleLine(coords: ReadonlyArray<readonly [number, number]>, stepM = 10): Promise<LinePoint[]> {
    const out: LinePoint[] = [];
    if (!coords.length) return out;
    const rad = Math.PI / 180;
    const dist = (a: readonly [number, number], b: readonly [number, number]): number => {
      const dLat = (b[1] - a[1]) * rad;
      const dLon = (b[0] - a[0]) * rad;
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
      return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
    };
    const pts: Array<{ d: number; lat: number; lon: number }> = [{ d: 0, lat: coords[0][1], lon: coords[0][0] }];
    let along = 0;
    let next = stepM;
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1];
      const b = coords[i];
      const seg = dist(a, b);
      while (seg > 0 && next <= along + seg) {
        const f = (next - along) / seg;
        pts.push({ d: next, lat: a[1] + f * (b[1] - a[1]), lon: a[0] + f * (b[0] - a[0]) });
        next += stepM;
      }
      along += seg;
    }
    const last = coords[coords.length - 1];
    if (along - pts[pts.length - 1].d > 0.01) pts.push({ d: along, lat: last[1], lon: last[0] });
    // Load tiles in passes, so a long line never holds more than maxTiles decoded at once.
    let start = 0;
    while (start < pts.length) {
      const keys = new Set<string>();
      let end = start;
      while (end < pts.length) {
        keys.add(this.keyOf(pts[end].lat, pts[end].lon));
        if (keys.size > this.maxTiles) break;
        end++;
      }
      await this.ensureAlong(pts.slice(start, end));
      for (let i = start; i < end; i++) out.push({ ...pts[i], e: this.at(pts[i].lat, pts[i].lon) });
      start = end;
    }
    return out;
  }
}
