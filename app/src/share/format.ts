// The recap format, version 1 (recap/FORMAT.md): names, limits and the pure steps that turn a
// hike's stats into hike.json and its tile list. Read by the phone (share/index.ts), the Worker
// (worker/src/index.ts) and the recap page (recap/src), so all three agree on every path and limit.
//
// No runtime imports, only types, so Node runs this file directly (type stripping) for the
// checks in recap/test/check-share.mjs, and the Worker bundles it without the app.
import type { SeriesPoint, Split, TrackStats } from "../shared/stats";
import type { Units } from "../shared/units";

export const FORMAT_VERSION = 1;
export const MAX_TRACK_POINTS = 5000;
/** Tiles cover the track's bounds grown by this much on every side. */
export const TILE_MARGIN_M = 2000;
/** A recap whose box needs more tiles than this carries only the corridor within 2 km of the track. */
export const TILE_BOX_MAX = 300;
/** No recap carries more tiles than this (base and terrain together); past it, sharing refuses. */
export const TILE_HARD_MAX = 1200;
export const BASE_ZOOM = { min: 0, max: 14 } as const;
export const TERRAIN_ZOOM = { min: 0, max: 12 } as const;
export const MAX_PHOTOS = 40;
export const PHOTO_LONG_SIDE = 1600;
export const PHOTO_QUALITY = 0.85;
export const OG_SIZE = { width: 1200, height: 630 } as const;
export const CREDITS = ["© OpenStreetMap contributors", "Protomaps", "Mapterhorn"] as const;

const MB = 1024 * 1024;
export const LIMITS = {
  hike: 2 * MB,
  og: 1.5 * MB,
  photo: 3 * MB,
  tile: 1 * MB,
} as const;

export const ID_RE = /^[0-9a-f]{32}$/;

export type Activity = "hike" | "walk" | "run" | "bike" | "ride";

/** [lon, lat, elevation m or null, seconds since startedAt, metres along]. */
export type TrackRow = [number, number, number | null, number, number];

/** `name` is the owner's own name for the mark, or null when it kept the numbered default. */
export type RecapPhoto = { file: string; name: string | null; t: number; lon: number; lat: number; d: number; w: number; h: number };
export type RecapWaypoint = { name: string | null; t: number; lon: number; lat: number; d: number };

/** The recorder's own numbered names ("Photo 2", "Waypoint 1"); a recap shows these as unnamed. */
export const AUTO_NAME = /^(Photo|Waypoint) \d+$/;
export const ownName = (name: string | null | undefined): string | null => (name && !AUTO_NAME.test(name.trim()) ? name.trim() : null);

export type HikeJson = {
  format: 1;
  id: string;
  sharedAt: number;
  title: string;
  activity: Activity;
  startedAt: number;
  timeZone: string;
  /** The sharer's language (BCP 47), for the title and place lines; missing in older files. */
  locale?: string;
  units: Units;
  hike: { id: string; name: string; park: string | null } | null;
  stats: {
    distanceM: number;
    movingS: number;
    totalS: number;
    climbM: number;
    descentM: number;
    highPointM: number | null;
    lowPointM: number | null;
    paceSPerM: number | null;
    elevationSource: TrackStats["elevationSource"];
  };
  splits: { mi: Split[]; km: Split[] };
  track: TrackRow[];
  bounds: [number, number, number, number];
  tileBounds: [number, number, number, number];
  tiles: {
    base: { minzoom: number; maxzoom: number; count: number };
    terrain: { minzoom: number; maxzoom: number; count: number };
    /** "box": every tile meeting tileBounds. "corridor": only those within 2 km of the track. */
    area: "box" | "corridor";
  };
  photos: RecapPhoto[];
  waypoints: RecapWaypoint[];
  credits: string[];
};

// ---- paths ------------------------------------------------------------------------------------

export type FileKind = "hike" | "og" | "photo" | "base" | "terrain" | "done";
export type FileRule = { kind: FileKind; limit: number; type: string };

const tileOk = (z: number, x: number, y: number, max: number) => z <= max && x < 2 ** z && y < 2 ** z;

/**
 * What a path under r/<id>/ may hold, or null when the format has no such file. Numbers are
 * written without leading zeros, so each file has exactly one name.
 */
export function fileRule(path: string): FileRule | null {
  if (path === "hike.json") return { kind: "hike", limit: LIMITS.hike, type: "application/json" };
  if (path === "og.png") return { kind: "og", limit: LIMITS.og, type: "image/png" };
  if (path === "done") return { kind: "done", limit: 0, type: "application/octet-stream" };
  let m = /^photos\/([1-9]\d?)\.jpg$/.exec(path);
  if (m) return Number(m[1]) <= MAX_PHOTOS ? { kind: "photo", limit: LIMITS.photo, type: "image/jpeg" } : null;
  m = /^(base|terrain)\/(0|[1-9]\d?)\/(0|[1-9]\d{0,4})\/(0|[1-9]\d{0,4})\.(mvt|webp)$/.exec(path);
  if (!m) return null;
  const [, kind, zs, xs, ys, ext] = m;
  const [z, x, y] = [Number(zs), Number(xs), Number(ys)];
  if (kind === "base" && ext === "mvt" && tileOk(z, x, y, BASE_ZOOM.max))
    return { kind: "base", limit: LIMITS.tile, type: "application/vnd.mapbox-vector-tile" };
  if (kind === "terrain" && ext === "webp" && tileOk(z, x, y, TERRAIN_ZOOM.max))
    return { kind: "terrain", limit: LIMITS.tile, type: "image/webp" };
  return null;
}

// ---- geometry ---------------------------------------------------------------------------------

const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;

/** Bounds grown by `m` metres on every side, clamped to the Web Mercator range. */
export function growBounds(b: readonly [number, number, number, number], m: number): [number, number, number, number] {
  const dLat = m / (EARTH_RADIUS_M * RAD);
  const lat = Math.max(Math.abs(b[1]), Math.abs(b[3]));
  const dLon = dLat / Math.max(Math.cos(Math.min(lat + dLat, 85) * RAD), 0.01);
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return [r(Math.max(-180, b[0] - dLon)), r(Math.max(-85.0511, b[1] - dLat)), r(Math.min(180, b[2] + dLon)), r(Math.min(85.0511, b[3] + dLat))];
}

const tileX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const tileY = (lat: number, z: number) => {
  const r = lat * RAD;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

/** Every tile whose box meets the bounds, zoom by zoom. */
export function tilesFor(bounds: readonly [number, number, number, number], minZoom: number, maxZoom: number): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const n = 2 ** z;
    const clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
    const x0 = clamp(tileX(bounds[0], z));
    const x1 = clamp(tileX(bounds[2], z));
    const y0 = clamp(tileY(bounds[3], z));
    const y1 = clamp(tileY(bounds[1], z));
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([z, x, y]);
  }
  return out;
}

export type TilePlan = { area: "box" | "corridor"; base: string[]; terrain: string[] };

export class TooLargeError extends Error {
  readonly tiles: number;
  constructor(tiles: number) {
    super("This hike covers too much ground to share as one recap.");
    this.tiles = tiles;
  }
}

const tileKey = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

/** Every tile within `m` metres of the line, zoom by zoom: squares of half-side `m` every 250 m along it. */
export function corridorTiles(line: ReadonlyArray<{ lon: number; lat: number }>, m: number, minZoom: number, maxZoom: number): Array<[number, number, number]> {
  const STEP = 250;
  const samples: Array<{ lon: number; lat: number }> = [];
  for (let i = 0; i < line.length; i++) {
    const b = line[i];
    if (i === 0) {
      samples.push(b);
      continue;
    }
    const a = line[i - 1];
    const k = Math.cos(((a.lat + b.lat) / 2) * RAD);
    const len = Math.hypot((b.lon - a.lon) * k, b.lat - a.lat) * EARTH_RADIUS_M * RAD;
    const n = Math.ceil(len / STEP);
    for (let j = 1; j <= n; j++) samples.push({ lon: a.lon + ((b.lon - a.lon) * j) / n, lat: a.lat + ((b.lat - a.lat) * j) / n });
  }
  const seen = new Set<string>();
  const out: Array<[number, number, number]> = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    let last = "";
    for (const p of samples) {
      const [w, s, e, n] = growBounds([p.lon, p.lat, p.lon, p.lat], m);
      const range = `${z}:${tileX(w, z)}:${tileX(e, z)}:${tileY(n, z)}:${tileY(s, z)}`;
      if (range === last) continue;
      last = range;
      for (const [tz, tx, ty] of tilesFor([w, s, e, n], z, z)) {
        const key = tileKey(tz, tx, ty);
        if (!seen.has(key)) {
          seen.add(key);
          out.push([tz, tx, ty]);
        }
      }
    }
  }
  return out;
}

/**
 * The tiles a recap carries: the whole box for a small hike, the corridor within 2 km of the
 * track when the box would need more than TILE_BOX_MAX tiles. Throws TooLargeError past TILE_HARD_MAX.
 */
export function planTiles(line: ReadonlyArray<{ lon: number; lat: number }>, bounds: readonly [number, number, number, number]): TilePlan {
  const grown = growBounds(bounds, TILE_MARGIN_M);
  const box = tilePaths(grown);
  if (box.base.length + box.terrain.length <= TILE_BOX_MAX) return { area: "box", ...box };
  const base = corridorTiles(line, TILE_MARGIN_M, BASE_ZOOM.min, BASE_ZOOM.max).map(([z, x, y]) => `base/${z}/${x}/${y}.mvt`);
  const terrain = corridorTiles(line, TILE_MARGIN_M, TERRAIN_ZOOM.min, TERRAIN_ZOOM.max).map(([z, x, y]) => `terrain/${z}/${x}/${y}.webp`);
  if (base.length + terrain.length > TILE_HARD_MAX) throw new TooLargeError(base.length + terrain.length);
  return { area: "corridor", base, terrain };
}

/**
 * At most `max` points: all of them when there are that few, otherwise evenly by distance,
 * always keeping the first, the last and the high point.
 */
export function thinTrack<T extends { d: number; e: number | null }>(series: readonly T[], max = MAX_TRACK_POINTS): T[] {
  if (series.length <= max) return series.slice();
  const last = series.length - 1;
  const total = series[last].d;
  let high = -1;
  for (let i = 0; i < series.length; i++) {
    const e = series[i].e;
    if (e != null && (high < 0 || e > (series[high].e as number))) high = i;
  }
  const keep = new Set<number>([0, last]);
  if (high >= 0) keep.add(high);
  const slots = max - keep.size;
  // The first point at or past each even step along the track.
  let i = 0;
  for (let k = 1; k <= slots && total > 0; k++) {
    const target = (total * k) / (slots + 1);
    while (i < last && series[i].d < target) i++;
    keep.add(i);
  }
  return [...keep].sort((a, b) => a - b).map((j) => series[j]);
}

const round = (v: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};

export function trackRows(series: readonly SeriesPoint[], startedAt: number): TrackRow[] {
  return series.map((p) => [round(p.lon, 6), round(p.lat, 6), p.e == null ? null : round(p.e, 1), round((p.t - startedAt) / 1000, 1), round(p.d, 1)]);
}

/** Distance along the track of the point nearest in time to `t` (epoch ms). */
export function distanceAtTime(series: readonly SeriesPoint[], t: number): number {
  if (!series.length) return 0;
  let lo = 0;
  let hi = series.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const a = series[Math.max(0, lo - 1)];
  const b = series[lo];
  return Math.abs(a.t - t) <= Math.abs(b.t - t) ? a.d : b.d;
}

export type MarkLike = { kind: "waypoint" | "photo"; t: number; lat: number; lon: number; name: string; file?: string };

/** The marks inside the trim (firstT to lastT), in time order. */
export function marksInside(marks: readonly MarkLike[], stats: Pick<TrackStats, "firstT" | "lastT">): MarkLike[] {
  if (stats.firstT == null || stats.lastT == null) return [];
  return marks.filter((m) => m.t >= stats.firstT! && m.t <= stats.lastT!).sort((a, b) => a.t - b.t);
}

/** Up to MAX_PHOTOS photos, spread evenly over the hike when there are more. */
export function pickPhotos<T>(photos: readonly T[], max = MAX_PHOTOS): T[] {
  if (photos.length <= max) return photos.slice();
  return Array.from({ length: max }, (_, k) => photos[Math.round((k * (photos.length - 1)) / (max - 1))]);
}

export type HikeJsonInput = {
  id: string;
  sharedAt: number;
  title: string;
  activity: Activity;
  timeZone: string;
  locale?: string;
  units: Units;
  match: HikeJson["hike"];
  stats: TrackStats;
  photos: Array<{ name: string; t: number; lon: number; lat: number; w: number; h: number }>;
  waypoints: Array<{ name: string; t: number; lon: number; lat: number }>;
  tiles: { base: number; terrain: number; area: "box" | "corridor" };
};

/** hike.json from the phone's own stats, with nothing outside the trim. */
export function buildHikeJson(input: HikeJsonInput): HikeJson {
  const { stats } = input;
  if (!stats.bounds || stats.series.length < 2 || stats.firstT == null) throw new Error("This hike has too few points to share.");
  const startedAt = stats.firstT;
  const secs = (t: number) => round((t - startedAt) / 1000, 1);
  return {
    format: FORMAT_VERSION,
    id: input.id,
    sharedAt: input.sharedAt,
    title: input.title,
    activity: input.activity,
    startedAt,
    timeZone: input.timeZone,
    ...(input.locale ? { locale: input.locale } : {}),
    units: input.units,
    hike: input.match,
    stats: {
      distanceM: stats.distanceM,
      movingS: stats.movingS,
      totalS: stats.totalS,
      climbM: stats.climbM,
      descentM: stats.descentM,
      highPointM: stats.highPointM,
      lowPointM: stats.lowPointM,
      paceSPerM: stats.paceSPerM,
      elevationSource: stats.elevationSource,
    },
    splits: { mi: stats.splits.mi, km: stats.splits.km },
    track: trackRows(thinTrack(stats.series), startedAt),
    bounds: [...stats.bounds],
    tileBounds: growBounds(stats.bounds, TILE_MARGIN_M),
    tiles: {
      base: { minzoom: BASE_ZOOM.min, maxzoom: BASE_ZOOM.max, count: input.tiles.base },
      terrain: { minzoom: TERRAIN_ZOOM.min, maxzoom: TERRAIN_ZOOM.max, count: input.tiles.terrain },
      area: input.tiles.area,
    },
    photos: input.photos.map((p, i) => ({
      file: `photos/${i + 1}.jpg`,
      name: ownName(p.name),
      t: secs(p.t),
      lon: round(p.lon, 6),
      lat: round(p.lat, 6),
      d: round(distanceAtTime(stats.series, p.t), 1),
      w: p.w,
      h: p.h,
    })),
    waypoints: input.waypoints.map((w) => ({ name: ownName(w.name), t: secs(w.t), lon: round(w.lon, 6), lat: round(w.lat, 6), d: round(distanceAtTime(stats.series, w.t), 1) })),
    credits: [...CREDITS],
  };
}

/** The tile files a recap carries, as paths under r/<id>/. */
export function tilePaths(tileBounds: readonly [number, number, number, number]): { base: string[]; terrain: string[] } {
  return {
    base: tilesFor(tileBounds, BASE_ZOOM.min, BASE_ZOOM.max).map(([z, x, y]) => `base/${z}/${x}/${y}.mvt`),
    terrain: tilesFor(tileBounds, TERRAIN_ZOOM.min, TERRAIN_ZOOM.max).map(([z, x, y]) => `terrain/${z}/${x}/${y}.webp`),
  };
}

/** Lower-case hex of 128 random bits. */
export function newRecapId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function recapUrl(endpoint: string, id: string): string {
  return `${endpoint.replace(/\/+$/, "")}/r/${id}/`;
}
