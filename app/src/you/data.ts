// Your hikes as the You tab sees them: the plugin's track list, each track's stats through the
// shared stats module (the same numbers the Record tab showed live), a small cache so the list
// opens without re-reading every track, totals by week, month, year and all time, and titles.
import type { PMTiles } from "pmtiles";
import {
  MAX_ACCURACY_M,
  TerrainSampler,
  TrackStatsAccumulator,
  computeStats,
  parseTrack,
  type TrackFix,
  type TrackLibraryPlugin,
  type TrackStats,
  type TrackSummary,
  type TrashEntry,
  formatClock,
} from "../shared";
import type { ParkHit, ParkIndex } from "./stamps";
import { hikesNear, matchTrack } from "./match";
import { MATCH_PREFIX, forgetOwnPhotos } from "./own-photo";

export type Archives = { base: PMTiles; trails: PMTiles; terrain: PMTiles };

/** What the You tab needs from outside. The app builds it from the frame; the headless harness fakes it. */
export interface YouDeps {
  library: TrackLibraryPlugin;
  /** False in a browser without the native plugin. */
  available: boolean;
  readText(hikeId: string): Promise<string>;
  /** The region's map archives, or null while the pack is still copying. */
  archives(): Promise<Archives | null>;
  /** Calls `fn` once the archives exist (now, if they already do). */
  whenArchives(fn: () => void): void;
  /** A region pack file other than the map archives ("search", "geometry", "parks", "photos"), or null. */
  file(kind: "search" | "geometry" | "parks" | "photos"): Promise<Blob | null>;
  /** Switches tab. */
  showTab(tab: "explore" | "map" | "record" | "you"): void;
}

/** What the list and totals need from one track; cached between visits. */
export type HikeFacts = {
  hikeId: string;
  startedAt: number;
  distanceM: number;
  movingS: number;
  totalS: number;
  climbM: number;
  highPointM: number | null;
  fixes: number;
  elevationSource: TrackStats["elevationSource"];
  bounds: [number, number, number, number] | null;
  /** The track simplified to a few hundred points, [lon, lat], for the drawings and the map of every hike. */
  line: Array<[number, number]>;
  /** Parks the track stamped (stamps.ts), against the park file `sig` names; absent until that file is read. */
  parks?: { sig: string; hits: ParkHit[] };
};

export type Hike = TrackSummary & { facts: HikeFacts | null };

// 2: facts carry the parks a track stamped (Phase 4).
const CACHE_VERSION = 2;
const cacheKey = (id: string) => `sb.you.facts.v${CACHE_VERSION}.${id}`;

function cacheSig(s: TrackSummary, terrain: boolean): string {
  return JSON.stringify([s.bytes, s.fixes, s.editedAt ?? 0, s.trimStart ?? null, s.trimEnd ?? null, s.stoppedAt ?? null, terrain]);
}

function readCache(s: TrackSummary, terrain: boolean): HikeFacts | null {
  try {
    const raw = JSON.parse(localStorage.getItem(cacheKey(s.hikeId)) ?? "null");
    if (raw && raw.sig === cacheSig(s, terrain)) return raw.facts as HikeFacts;
    // A cache made without terrain still serves until terrain is there to do better.
    if (raw && !terrain && raw.sig === cacheSig(s, true)) return raw.facts as HikeFacts;
  } catch {
    /* storage may be missing or full; the cache is only a shortcut */
  }
  return null;
}

/** The facts last cached for a track, whatever changed since: its date, distance and time are all a caller outside You needs. */
export function cachedFacts(hikeId: string): HikeFacts | null {
  try {
    return (JSON.parse(localStorage.getItem(cacheKey(hikeId)) ?? "null")?.facts as HikeFacts | undefined) ?? null;
  } catch {
    return null;
  }
}

function writeCache(s: TrackSummary, terrain: boolean, facts: HikeFacts): void {
  try {
    localStorage.setItem(cacheKey(s.hikeId), JSON.stringify({ sig: cacheSig(s, terrain), facts }));
  } catch {
    /* not critical */
  }
}

export function forgetCache(hikeId: string): void {
  try {
    localStorage.removeItem(cacheKey(hikeId));
    localStorage.removeItem(matchKey(hikeId));
  } catch {
    /* not critical */
  }
}

// ---- geometry helpers ------------------------------------------------------------------------

/** Douglas-Peucker on flat metres, at most `max` points kept. [lon, lat] in and out. */
export function simplify(points: ReadonlyArray<{ lat: number; lon: number }>, max = 300): Array<[number, number]> {
  if (points.length <= 2) return points.map((p) => [p.lon, p.lat]);
  const lat0 = points[0].lat;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const xy = points.map((p) => [p.lon * kx, p.lat * 110_574] as const);
  const keepWith = (tol: number): number[] => {
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack: Array<[number, number]> = [[0, points.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      const [ax, ay] = xy[a];
      const [bx, by] = xy[b];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let worst = -1;
      let at = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = xy[i];
        const f = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
        const d = (ax + f * dx - px) ** 2 + (ay + f * dy - py) ** 2;
        if (d > worst) {
          worst = d;
          at = i;
        }
      }
      if (at >= 0 && worst > tol * tol) {
        keep[at] = 1;
        stack.push([a, at], [at, b]);
      }
    }
    const out: number[] = [];
    keep.forEach((k, i) => k && out.push(i));
    return out;
  };
  let tol = 3;
  let idx = keepWith(tol);
  while (idx.length > max) {
    tol *= 1.6;
    idx = keepWith(tol);
  }
  return idx.map((i) => [points[i].lon, points[i].lat]);
}

// ---- stats -----------------------------------------------------------------------------------

/** Full stats for one track: the hike page's numbers, profile and splits. */
export async function trackStats(
  summary: TrackSummary,
  deps: YouDeps,
  sampler: TerrainSampler | null,
  trim?: { trimStart: number | null; trimEnd: number | null },
): Promise<{ fixes: TrackFix[]; stats: TrackStats }> {
  const { fixes } = parseTrack(await deps.readText(summary.hikeId));
  const opts = {
    startedAt: summary.startedAt,
    stoppedAt: summary.stoppedAt ?? null,
    trimStart: trim ? trim.trimStart : summary.trimStart,
    trimEnd: trim ? trim.trimEnd : summary.trimEnd,
    acceptMissingAccuracy: summary.source === "import",
  };
  if (!sampler) return { fixes, stats: computeStats(fixes, opts) };
  // Every good fix gets its terrain, its tile loaded first and in order, as the recorder's own
  // Kotlin stats and the Record tab do, so the hike page shows the same climb (decision 9).
  const acc = new TrackStatsAccumulator(opts);
  const accept = opts.acceptMissingAccuracy;
  for (const f of fixes) {
    const good = typeof f.acc === "number" ? f.acc <= MAX_ACCURACY_M : accept && f.acc == null;
    if (!good) {
      acc.push(f, null);
      continue;
    }
    if (sampler.at(f.lat, f.lon) === null) await sampler.ensure(f.lat, f.lon);
    acc.push(f, sampler.at(f.lat, f.lon));
  }
  return { fixes, stats: acc.snapshot() };
}

export function factsFrom(summary: TrackSummary, stats: TrackStats): HikeFacts {
  return {
    hikeId: summary.hikeId,
    startedAt: summary.trimStart ?? summary.startedAt,
    distanceM: stats.distanceM,
    movingS: stats.movingS,
    totalS: stats.totalS,
    climbM: stats.climbM,
    highPointM: stats.highPointM,
    fixes: stats.fixes,
    elevationSource: stats.elevationSource,
    bounds: stats.bounds,
    line: simplify(stats.series, 300),
  };
}

/**
 * Facts for one track: from the cache when nothing changed, else computed and cached. With the
 * park file read, the parks the track stamped come too; a cache from before that file (or from
 * another build of it) reads the track once more for its positions alone.
 */
export async function hikeFacts(summary: TrackSummary, deps: YouDeps, sampler: TerrainSampler | null, parks: ParkIndex | null = null): Promise<HikeFacts> {
  const cached = readCache(summary, !!sampler);
  if (cached && !summary.recording) {
    if (!parks || cached.parks?.sig === parks.sig) return cached;
    const { stats } = await trackStats(summary, deps, null);
    const facts = { ...cached, parks: { sig: parks.sig, hits: parks.stampsFor(stats.series.map((p) => [p.lon, p.lat] as const)) } };
    // Kept under the signature it was found with, so facts made with terrain still count as such.
    writeCache(summary, !!sampler || readCache(summary, true) !== null, facts);
    return facts;
  }
  const { stats } = await trackStats(summary, deps, sampler);
  const facts = factsFrom(summary, stats);
  if (parks) facts.parks = { sig: parks.sig, hits: parks.stampsFor(stats.series.map((p) => [p.lon, p.lat] as const)) };
  if (!summary.recording) writeCache(summary, !!sampler, facts);
  return facts;
}

// ---- totals ----------------------------------------------------------------------------------

export type Period = "week" | "month" | "year" | "all";
export const PERIODS: Array<{ id: Period; label: string }> = [
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
  { id: "all", label: "All time" },
];

/** Start of this week (Monday), month or year, local time. */
export function periodStart(period: Period, now = new Date()): number {
  if (period === "all") return -Infinity;
  const d = new Date(now.getFullYear(), period === "year" ? 0 : now.getMonth(), period === "week" ? now.getDate() : 1);
  if (period === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export type Totals = { hikes: number; distanceM: number; movingS: number; climbM: number };

export function totals(hikes: readonly Hike[], period: Period, now = new Date()): Totals {
  const from = periodStart(period, now);
  const out: Totals = { hikes: 0, distanceM: 0, movingS: 0, climbM: 0 };
  for (const h of hikes) {
    if (h.recording) continue;
    const at = h.facts?.startedAt ?? h.startedAt;
    if (at < from) continue;
    out.hikes++;
    if (!h.facts) continue;
    out.distanceM += h.facts.distanceM;
    out.movingS += h.facts.movingS;
    out.climbM += h.facts.climbM;
  }
  return out;
}

// ---- words -----------------------------------------------------------------------------------

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "long" });

/** "Saturday afternoon hike" for a track without a title. */
/** What a recording is called by its activity (Phase 3); a track without one is a hike. */
const ACTIVITY_NOUN: Record<NonNullable<TrackSummary["activity"]>, string> = { hike: "hike", walk: "walk", run: "run", bike: "bike ride", ride: "ride" };

export function defaultTitle(startedAt: number, activity?: TrackSummary["activity"]): string {
  const d = new Date(startedAt);
  const h = d.getHours();
  const part = h >= 4 && h < 12 ? "morning" : h < 17 && h >= 12 ? "afternoon" : h >= 17 && h < 21 ? "evening" : "night";
  return `${WEEKDAY.format(d)} ${part} ${ACTIVITY_NOUN[activity ?? "hike"] ?? "hike"}`;
}

// A recording without a typed title is called after the hike it did (match.ts). The answer is
// kept beside the facts, never written into the track, so a title you type always wins.
type Named = { sig: string; match: { id: string; name: string; park: string | null } | null };
const matchKey = (hikeId: string) => `${MATCH_PREFIX}${hikeId}`;

function readNamed(hikeId: string): Named | null {
  try {
    return JSON.parse(localStorage.getItem(matchKey(hikeId)) ?? "null") as Named | null;
  } catch {
    return null;
  }
}

/** The hike a recording was found to be, or null (none, or not looked for yet). */
export const matchedOf = (hikeId: string): Named["match"] => readNamed(hikeId)?.match ?? null;

/**
 * Looks for the hike a recording did, once per trim and pack, and keeps the answer. Without the
 * pack's search and hike lines there is nothing to look in, so nothing is kept. Resolves true
 * when the recording's name changed.
 */
export async function rememberMatch(
  h: TrackSummary,
  /** Every fix, or a way to read them; asked only when there is something to look for. */
  points: ReadonlyArray<{ lat: number; lon: number }> | (() => Promise<ReadonlyArray<{ lat: number; lon: number }>>),
  file: (kind: "search" | "geometry") => Promise<Blob | null | undefined>,
): Promise<boolean> {
  if (h.recording) return false;
  const [search, geometry] = await Promise.all([file("search"), file("geometry")]);
  if (!search || !geometry) return false;
  const sig = `${search.size}:${h.trimStart ?? ""}:${h.trimEnd ?? ""}`;
  const known = readNamed(h.hikeId);
  if (known?.sig === sig) return false;
  // Always the full series, never a thinned line, so every screen keeps the same answer.
  if (typeof points === "function") points = await points();
  if (points.length < 2) return false;
  const bounds: [number, number, number, number] = [180, 90, -180, -90];
  for (const p of points) {
    bounds[0] = Math.min(bounds[0], p.lon);
    bounds[1] = Math.min(bounds[1], p.lat);
    bounds[2] = Math.max(bounds[2], p.lon);
    bounds[3] = Math.max(bounds[3], p.lat);
  }
  const m = matchTrack(points, await hikesNear(search, geometry, bounds));
  const match = m && { id: m.id, name: m.name, park: m.park };
  try {
    localStorage.setItem(matchKey(h.hikeId), JSON.stringify({ sig, match } satisfies Named));
  } catch {
    return false; // no storage: the name by day and time stays
  }
  forgetOwnPhotos();
  return (known?.match?.name ?? null) !== (match?.name ?? null);
}

export function titleOf(h: TrackSummary): string {
  return h.title?.trim() || matchedOf(h.hikeId)?.name || defaultTitle(h.startedAt, h.activity);
}

// No weekday: a recording's own name can carry one already ("Saturday afternoon hike").
const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const LONG_DATE = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });
const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });

/** "Nov 28 at 12:02 PM". */
export const shortWhen = (t: number) => `${SHORT_DATE.format(t)} at ${formatClock(t)}`;
/** "November 28, 2026 at 12:02 PM". */
export const longWhen = (t: number) => `${LONG_DATE.format(t)} at ${formatClock(t)}`;
export const clockTime = (t: number) => formatClock(t);
export const monthOf = (t: number) => MONTH.format(t);

export type { TrackSummary, TrashEntry };
