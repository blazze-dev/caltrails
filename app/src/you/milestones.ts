// Personal milestones (Phase 4, PARITY row 45): counts, distance, climb and park stamps over every
// hike in the library (not the trash), all activities, and three records. Pure: it takes the
// hikes' facts and returns what each series has reached, what comes next, and what each hike
// earned. The You tab, the hike summary and the headless gate all call this one function, so the
// numbers on screen are the numbers checked in Node (app/src/you/test/check-milestones.mjs).
//
// Thresholds are round numbers in the units on screen: 10 mi or 10 km, 1,000 ft or 1,000 m. The
// climb series ends at the height of Everest in either system (29,032 ft, 8,849 m), and metric
// goes one step past it. Values are held in metres and converted only through units.ts.
import { M_PER_FT, M_PER_MI, type Units } from "../shared/units";

export type Series = "hikes" | "distance" | "climb" | "parks";
export const SERIES: readonly Series[] = ["hikes", "distance", "climb", "parks"];

const STEPS = {
  hikes: [1, 5, 10, 25, 50, 100, 250],
  distance: [10, 50, 100, 250, 500, 1000],
  climbImperial: [1000, 5000, 10000, 29032],
  climbMetric: [1000, 5000, 8849, 20000],
  parks: [1, 5, 10, 25],
} as const;

/** The climb step that is the height of Everest, in the units on screen. */
export const EVEREST = { imperial: 29032, metric: 8849 } as const;

/** A series' thresholds in the units on screen: counts, miles or kilometres, feet or metres. */
export function thresholds(series: Series, units: Units): readonly number[] {
  if (series === "climb") return units === "imperial" ? STEPS.climbImperial : STEPS.climbMetric;
  return STEPS[series];
}

/** A threshold in what the series adds up: hikes and parks as counts, distance and climb in metres. */
export function inMetres(series: Series, n: number, units: Units): number {
  if (series === "distance") return n * (units === "imperial" ? M_PER_MI : 1000);
  if (series === "climb") return units === "imperial" ? n * M_PER_FT : n;
  return n;
}

/** One hike as the milestones see it. A hike without facts yet counts as a hike and nothing more. */
export type HikeInput = {
  hikeId: string;
  startedAt: number;
  distanceM: number;
  climbM: number;
  highPointM: number | null;
  /** Ids of the parks this hike stamped (stamps.ts). */
  parks: readonly string[];
};

/** A threshold reached, and the hike that reached it. */
export type Crossing = { series: Series; n: number; hikeId: string; startedAt: number };

export type SeriesState = {
  series: Series;
  /** Hikes or parks as a count, distance and climb in metres. */
  value: number;
  earned: Crossing[];
  /** The next threshold in the units on screen and in the series' own measure, or null when every one is earned. */
  next: { n: number; target: number } | null;
};

export type RecordKind = "distance" | "climb" | "high";
export const RECORDS: readonly RecordKind[] = ["distance", "climb", "high"];

/** The best hike for a record, or the one a hike beat when it set it. */
export type Best = { kind: RecordKind; valueM: number; hikeId: string; startedAt: number };

/** What one hike earned when it was recorded: thresholds it crossed, records it set, parks it stamped first. */
export type Earned = {
  milestones: Crossing[];
  /** Each with the best it beat; only when an earlier hike held the record. */
  records: Array<Best & { before: Best }>;
  stamps: string[];
};

export type Milestones = {
  units: Units;
  series: Record<Series, SeriesState>;
  /** The record holders now, in RECORDS order; a record nobody holds yet is missing. */
  records: Best[];
  /** Every hike's own earnings, by hikeId. */
  earned: Map<string, Earned>;
};

const recordValue = (h: HikeInput, kind: RecordKind): number | null =>
  kind === "distance" ? h.distanceM : kind === "climb" ? h.climbM : h.highPointM;

/** Oldest first; ties by id, so the same hikes always give the same answer. */
export const chronological = (a: HikeInput, b: HikeInput) => a.startedAt - b.startedAt || (a.hikeId < b.hikeId ? -1 : a.hikeId > b.hikeId ? 1 : 0);

export function milestones(hikes: readonly HikeInput[], units: Units): Milestones {
  const order = [...hikes].sort(chronological);
  const totals: Record<Series, number> = { hikes: 0, distance: 0, climb: 0, parks: 0 };
  const series = Object.fromEntries(SERIES.map((s) => [s, { series: s, value: 0, earned: [] as Crossing[], next: null }])) as unknown as Record<Series, SeriesState>;
  const best = new Map<RecordKind, Best>();
  const seenParks = new Set<string>();
  const earned = new Map<string, Earned>();

  for (const h of order) {
    const mine: Earned = { milestones: [], records: [], stamps: [] };
    for (const id of h.parks)
      if (!seenParks.has(id)) {
        seenParks.add(id);
        mine.stamps.push(id);
      }
    const before = { ...totals };
    totals.hikes += 1;
    totals.distance += Number.isFinite(h.distanceM) ? Math.max(0, h.distanceM) : 0;
    totals.climb += Number.isFinite(h.climbM) ? Math.max(0, h.climbM) : 0;
    totals.parks = seenParks.size;
    for (const s of SERIES)
      for (const n of thresholds(s, units)) {
        const target = inMetres(s, n, units);
        if (before[s] < target && totals[s] >= target) {
          const c: Crossing = { series: s, n, hikeId: h.hikeId, startedAt: h.startedAt };
          series[s].earned.push(c);
          mine.milestones.push(c);
        }
      }
    for (const kind of RECORDS) {
      const v = recordValue(h, kind);
      if (v == null || !Number.isFinite(v)) continue;
      const held = best.get(kind);
      const now: Best = { kind, valueM: v, hikeId: h.hikeId, startedAt: h.startedAt };
      if (!held) best.set(kind, now);
      else if (v > held.valueM) {
        mine.records.push({ ...now, before: held });
        best.set(kind, now);
      }
    }
    earned.set(h.hikeId, mine);
  }

  for (const s of SERIES) {
    series[s].value = totals[s];
    const n = thresholds(s, units).find((t) => totals[s] < inMetres(s, t, units));
    series[s].next = n === undefined ? null : { n, target: inMetres(s, n, units) };
  }
  return { units, series, records: RECORDS.flatMap((k) => (best.has(k) ? [best.get(k)!] : [])), earned };
}

/** True when a hike earned anything at all. */
export const earnedAnything = (e: Earned | undefined): boolean => !!e && (e.milestones.length > 0 || e.records.length > 0 || e.stamps.length > 0);
