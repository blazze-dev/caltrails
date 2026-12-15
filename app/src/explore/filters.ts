// Explore's filters and sorts. Options within a group widen the results (any of them); groups
// narrow them (all of them). A hike whose value is unknown matches no option of that group.
// Kids and stroller are rules on our own numbers, not tags: a hike for kids is 5 km or less with
// 150 m of climb or less and not hard; a stroller hike also has 80% or more of its length paved
// and 100 m of climb or less. Dogs allowed means "yes" or "leashed"; wheelchairs means "yes".
// Mostly shaded means 60% or more of the walk under canopy 3 m or taller (search record `shade`).
import { M_PER_FT, M_PER_MI, formatNumber, joinParts, roundParts, type Units } from "../shared";
import { ATTRACTIONS, MOSTLY_SHADED, type Attraction, type Difficulty, type HikeSummary, type LonLat, type Shape } from "./search-data";
export type { LonLat };

export type SortId = "closest" | "match" | "shortest" | "climb";
export const SORTS: Array<{ id: SortId; label: string }> = [
  { id: "closest", label: "Closest" },
  { id: "match", label: "Best match" },
  { id: "shortest", label: "Shortest" },
  { id: "climb", label: "Least climb" },
];

export type Range = { id: string; label: string; min: number; max: number };

export interface Filters {
  within: string | null;
  length: string[];
  climb: string[];
  time: string[];
  difficulty: Difficulty[];
  shape: Shape[];
  attractions: Attraction[];
  dogs: boolean;
  wheelchair: boolean;
  kids: boolean;
  stroller: boolean;
  shaded: boolean;
}

export const emptyFilters = (): Filters => ({
  within: null,
  length: [],
  climb: [],
  time: [],
  difficulty: [],
  shape: [],
  attractions: [],
  dogs: false,
  wheelchair: false,
  kids: false,
  stroller: false,
  shaded: false,
});

export const activeCount = (f: Filters) =>
  (f.within ? 1 : 0) +
  f.length.length +
  f.climb.length +
  f.time.length +
  f.difficulty.length +
  f.shape.length +
  f.attractions.length +
  [f.dogs, f.wheelchair, f.kids, f.stroller, f.shaded].filter(Boolean).length;

const mi = (n: number) => n * M_PER_MI;
const km = (n: number) => n * 1000;
const ft = (n: number) => n * M_PER_FT;

export function ranges(units: Units) {
  const imperial = units === "imperial";
  // Round numbers in each system, labelled through units.ts so every unit on screen comes from it.
  const d = (n: number) => joinParts(roundParts(n, "distance", units));
  const e = (n: number) => joinParts(roundParts(n, "elevation", units));
  const toLen = (n: number) => (imperial ? mi(n) : km(n));
  const toClimb = (n: number) => (imperial ? ft(n) : n);
  const len = imperial ? [3, 6, 10] : [5, 10, 15];
  const climb = imperial ? [500, 1500, 3000] : [150, 500, 1000];
  return {
    within: (imperial ? [5, 10, 25, 50] : [8, 16, 40, 80]).map((n) => ({ id: `w${n}`, label: `Within ${d(n)}`, min: 0, max: toLen(n) })),
    length: [
      { id: "l0", label: `Under ${d(len[0])}`, min: 0, max: toLen(len[0]) },
      { id: "l1", label: `${formatNumber(len[0])} to ${d(len[1])}`, min: toLen(len[0]), max: toLen(len[1]) },
      { id: "l2", label: `${formatNumber(len[1])} to ${d(len[2])}`, min: toLen(len[1]), max: toLen(len[2]) },
      { id: "l3", label: `Over ${d(len[2])}`, min: toLen(len[2]), max: Infinity },
    ],
    climb: [
      { id: "c0", label: `Under ${e(climb[0])}`, min: 0, max: toClimb(climb[0]) },
      { id: "c1", label: `${formatNumber(climb[0])} to ${e(climb[1])}`, min: toClimb(climb[0]), max: toClimb(climb[1]) },
      { id: "c2", label: `${formatNumber(climb[1])} to ${e(climb[2])}`, min: toClimb(climb[1]), max: toClimb(climb[2]) },
      { id: "c3", label: `Over ${e(climb[2])}`, min: toClimb(climb[2]), max: Infinity },
    ],
    time: [
      { id: "t0", label: "Under 1 hour", min: 0, max: 1 },
      { id: "t1", label: "1 to 2 hours", min: 1, max: 2 },
      { id: "t2", label: "2 to 4 hours", min: 2, max: 4 },
      { id: "t3", label: "Over 4 hours", min: 4, max: Infinity },
    ],
  } satisfies Record<string, Range[]>;
}

export const DIFFICULTY_OPTIONS: Array<{ id: Difficulty; label: string }> = [
  { id: "easy", label: "Easy" },
  { id: "moderate", label: "Moderate" },
  { id: "hard", label: "Hard" },
];
export const SHAPE_OPTIONS: Array<{ id: Shape; label: string }> = [
  { id: "loop", label: "Loop" },
  { id: "lollipop", label: "Lollipop" },
  { id: "out-and-back", label: "Out and back" },
  { id: "point-to-point", label: "Point to point" },
];
const ATTRACTION_LABEL: Record<Attraction, string> = {
  waterfall: "Waterfall",
  viewpoint: "Viewpoint",
  peak: "Peak",
  lake: "Lake",
  river: "River",
  beach: "Beach",
  cave: "Cave",
  hot_spring: "Hot spring",
};
export const ATTRACTION_OPTIONS = ATTRACTIONS.map((id) => ({ id, label: ATTRACTION_LABEL[id] }));

export const forKids = (h: HikeSummary) =>
  h.distanceM > 0 && h.distanceM <= 5000 && h.climbM !== null && h.climbM <= 150 && h.difficulty !== "hard";
export const forStroller = (h: HikeSummary) => forKids(h) && h.climbM! <= 100 && h.paved !== null && h.paved >= 0.8;

const inAny = (value: number | null, picked: string[], all: Range[]) =>
  !picked.length || (value !== null && all.some((r) => picked.includes(r.id) && value >= r.min && value < r.max));

/** Metres between two points on the WGS84 mean sphere. */
export function metresBetween(a: LonLat, b: LonLat): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A predicate for the filters; `away` is each hike's distance from the origin in metres. */
export function matcher(f: Filters, units: Units, away: (i: number) => number) {
  const r = ranges(units);
  const within = f.within ? r.within.find((w) => w.id === f.within)?.max ?? Infinity : Infinity;
  return (h: HikeSummary, i: number) =>
    away(i) <= within &&
    inAny(h.distanceM, f.length, r.length) &&
    inAny(h.climbM, f.climb, r.climb) &&
    inAny(h.hours, f.time, r.time) &&
    (!f.difficulty.length || f.difficulty.includes(h.difficulty)) &&
    (!f.shape.length || f.shape.includes(h.shape)) &&
    (!f.attractions.length || f.attractions.some((a) => h.attractions.includes(a))) &&
    (!f.dogs || h.dogs === "yes" || h.dogs === "leashed") &&
    (!f.wheelchair || h.wheelchair === "yes") &&
    (!f.kids || forKids(h)) &&
    (!f.stroller || forStroller(h)) &&
    (!f.shaded || (h.shade !== null && h.shade >= MOSTLY_SHADED));
}

// One set of filters for the whole app: Explore and the Map tab read and set the same one, so a
// filter chosen on either tab holds on the other.
let shared = emptyFilters();
const listeners = new Set<() => void>();
export const sharedFilters = {
  get: (): Filters => shared,
  set(f: Filters) {
    shared = f;
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
