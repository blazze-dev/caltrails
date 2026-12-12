// Stats for a recorded track: distance, moving time, total time, pace, climb, high point and
// splits. The Record tab feeds fixes in one at a time (TrackStatsAccumulator); a hike page runs
// the whole file through the same class (computeStats). Same fixes and terrain in, same numbers
// out, so climb is one number during and after a hike (PLAN.md decision 9).
//
// Distance follows native/track-report.mjs: fixes with accuracy worse than 30 m (or none) are
// left out (HANDOFF Phase 3 rule). `distanceM` also skips any step shorter than the fix's own
// accuracy (5 m at least), so standing still adds nothing; it is track-report's second figure.
// `distanceAllM` joins every good fix, track-report's first figure.
//
// Climb: barometer for change, corrected against terrain, counted past a threshold of a few
// metres. Pressure becomes a standard-atmosphere height, then a median over the last 18 s drops
// single-fix spikes and a mean over the last 60 s takes out the rest of the sensor's noise (on
// the owner's phone one fix in ten jumps more than 4.6 m, some more than 30 m). Its offset to
// the terrain pack is the running mean of (terrain minus barometer) over the first 30 terrain
// samples, which only re-bases the scale and never counts as climb. After that the
// offset follows the terrain slowly (20 min time constant), so weather drift over a long day is
// corrected and counted. Without a barometer, terrain alone; without either, GPS altitude.
import type { Units } from "./units";

export type TrackFix = {
  /** Epoch milliseconds. */
  t: number;
  lat: number;
  lon: number;
  /** GPS altitude, metres above the WGS84 ellipsoid (not sea level). */
  alt?: number | null;
  /** Horizontal accuracy, metres. */
  acc?: number | null;
  spd?: number | null;
  brg?: number | null;
  hPa?: number | null;
};

/** Terrain height in metres at a point, or null where the terrain pack has no tile loaded. */
export type TerrainAt = (lat: number, lon: number) => number | null;

export type StatsOptions = {
  /** Epoch ms. Fixes before trimStart or after trimEnd are left out of every number. */
  trimStart?: number | null;
  trimEnd?: number | null;
  /** From the track's meta file, for total time. */
  startedAt?: number | null;
  stoppedAt?: number | null;
  /** Asked once per good fix when push() is not handed a terrain height. */
  terrainAt?: TerrainAt | null;
  /**
   * For imported tracks (TrackSummary.source "import"): GPX and KML carry no accuracy, so a
   * point without one counts as good instead of being left out. A stated accuracy still applies.
   */
  acceptMissingAccuracy?: boolean;
};

export type ElevationSource = "barometer+terrain" | "barometer" | "terrain" | "gps" | "none";

export type Split = {
  /** 1 for the first mile or kilometre. */
  index: number;
  /** A full mile or kilometre, or what was covered of the last one. */
  distanceM: number;
  movingS: number;
  elapsedS: number;
  climbM: number;
  descentM: number;
  /** True for the last split when it is shorter than a full unit. */
  partial: boolean;
};

export type SeriesPoint = {
  t: number;
  lat: number;
  lon: number;
  /** Distance from the start along the track (distanceM so far). */
  d: number;
  /** Corrected elevation, or null before any elevation source. */
  e: number | null;
};

export type TrackStats = {
  /** Fixes inside the trim. */
  fixes: number;
  /** Of those, fixes with accuracy 30 m or better. */
  goodFixes: number;
  firstT: number | null;
  lastT: number | null;
  distanceM: number;
  distanceAllM: number;
  movingS: number;
  totalS: number;
  /** Seconds per metre over moving time; null with no distance. Format with units.paceParts. */
  paceSPerM: number | null;
  climbM: number;
  descentM: number;
  /** Sea-level heights, only when anchored to the terrain pack; null otherwise. */
  highPointM: number | null;
  lowPointM: number | null;
  elevationSource: ElevationSource;
  splits: { mi: Split[]; km: Split[] };
  /** One point per good fix, for the elevation profile and the route drawing. */
  series: SeriesPoint[];
  /** [west, south, east, north] of the good fixes. */
  bounds: [number, number, number, number] | null;
};

export const MAX_ACCURACY_M = 30;
export const MIN_STEP_M = 5;
/** Smallest rise or fall counted as climb, by elevation source. */
export const CLIMB_THRESHOLD_M = { barometer: 3, terrain: 5, gps: 10 } as const;
/** A step slower than this counts as stopped for the part of it beyond this speed. */
export const MIN_MOVING_MPS = 0.2;

const EARTH_RADIUS_M = 6371008.8; // mean radius, as track-report.mjs
const MEDIAN_WINDOW_MS = 18_000;
const MEAN_WINDOW_MS = 60_000;
const OFFSET_WARMUP_SAMPLES = 30;
const OFFSET_TAU_MS = 20 * 60_000;
const OFFSET_MAX_STEP_M = 50;
const MI = 1609.344; // units-ok: the length of a mile split, never shown

export function haversineM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Height in metres of a pressure in the standard atmosphere (1013.25 hPa at sea level). */
export function pressureAltitudeM(hPa: number): number {
  return 44330.77 * (1 - Math.pow(hPa / 1013.25, 0.190263));
}

/** Reads a recorder track file (one JSON fix per line), with track-report.mjs's rules. */
export function parseTrack(text: string): { fixes: TrackFix[]; malformed: number } {
  const fixes: TrackFix[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      if (typeof f.t === "number" && typeof f.lat === "number" && typeof f.lon === "number") fixes.push(f);
      else malformed++;
    } catch {
      malformed++;
    }
  }
  return { fixes, malformed };
}

const isGood = (f: TrackFix, acceptMissing = false): boolean =>
  typeof f.acc === "number" ? f.acc <= MAX_ACCURACY_M : acceptMissing && f.acc == null;

class SplitTrack {
  readonly length: number;
  done: Split[] = [];
  private startD = 0;
  private startT: number;
  private startMoving = 0;
  private startClimb = 0;
  private startDescent = 0;

  constructor(length: number, t0: number) {
    this.length = length;
    this.startT = t0;
  }

  /** A step from d0 to d1 metres, t0 to t1 ms, crediting `moving` seconds. */
  step(d0: number, d1: number, t0: number, t1: number, movingBefore: number, moving: number, climb: number, descent: number): void {
    let next = (this.done.length + 1) * this.length;
    while (d1 >= next && d1 > d0) {
      const f = (next - d0) / (d1 - d0);
      const t = t0 + f * (t1 - t0);
      const mv = movingBefore + f * moving;
      this.done.push({
        index: this.done.length + 1,
        distanceM: this.length,
        movingS: mv - this.startMoving,
        elapsedS: (t - this.startT) / 1000,
        climbM: climb - this.startClimb,
        descentM: descent - this.startDescent,
        partial: false,
      });
      this.startD = next;
      this.startT = t;
      this.startMoving = mv;
      this.startClimb = climb;
      this.startDescent = descent;
      next += this.length;
    }
  }

  snapshot(d: number, t: number, moving: number, climb: number, descent: number): Split[] {
    const out = this.done.map((s) => ({ ...s }));
    const left = d - this.startD;
    if (left > 0.5) {
      out.push({
        index: this.done.length + 1,
        distanceM: left,
        movingS: moving - this.startMoving,
        elapsedS: Math.max(0, (t - this.startT) / 1000),
        climbM: climb - this.startClimb,
        descentM: descent - this.startDescent,
        partial: true,
      });
    }
    return out;
  }
}

/** Stats built one fix at a time. computeStats() is this class run over a whole track. */
export class TrackStatsAccumulator {
  private readonly opts: StatsOptions;
  private fixes = 0;
  private goodFixes = 0;
  private firstT: number | null = null;
  private lastT: number | null = null;

  // distance
  private lastGood: TrackFix | null = null;
  private anchor: TrackFix | null = null;
  private distAll = 0;
  private dist = 0;
  private moving = 0;

  // elevation
  private mode: "barometer" | "terrain" | "gps" | null = null;
  private raw: Array<{ t: number; v: number }> = [];
  private medians: Array<{ t: number; v: number }> = [];
  private offset: number | null = null;
  private offsetSamples = 0;
  private offsetT = 0;
  private elevation: number | null = null;
  private ref: number | null = null;
  private dir = 0;
  private climb = 0;
  private descent = 0;
  private high = -Infinity;
  private low = Infinity;

  private series: SeriesPoint[] = [];
  private bounds: [number, number, number, number] | null = null;
  private mi: SplitTrack | null = null;
  private km: SplitTrack | null = null;

  constructor(opts: StatsOptions = {}) {
    this.opts = opts;
  }

  /** Adds one fix. `terrainM` is the terrain height at the fix, if the caller already has it. */
  push(fix: TrackFix, terrainM?: number | null): void {
    const { trimStart, trimEnd } = this.opts;
    if (trimStart != null && fix.t < trimStart) return;
    if (trimEnd != null && fix.t > trimEnd) return;
    if (this.lastT != null && fix.t <= this.lastT) return; // out of order or doubled
    this.fixes++;
    this.firstT ??= fix.t;
    this.lastT = fix.t;
    const good = isGood(fix, this.opts.acceptMissingAccuracy === true);
    let terrain: number | null = null;
    if (good) {
      terrain = terrainM !== undefined ? terrainM : (this.opts.terrainAt?.(fix.lat, fix.lon) ?? null);
      if (terrain != null && !Number.isFinite(terrain)) terrain = null;
    }
    this.elevationStep(fix, good, terrain);
    if (good) this.distanceStep(fix);
  }

  private elevationStep(fix: TrackFix, good: boolean, terrain: number | null): void {
    if (this.mode == null) {
      if (typeof fix.hPa === "number" && fix.hPa > 0) this.mode = "barometer";
      else if (terrain != null) this.mode = "terrain";
      else if (good && typeof fix.alt === "number") this.mode = "gps";
      else return;
    }
    let raw: number | null = null;
    if (this.mode === "barometer") raw = typeof fix.hPa === "number" && fix.hPa > 0 ? pressureAltitudeM(fix.hPa) : null;
    else if (this.mode === "terrain") raw = terrain;
    else raw = good && typeof fix.alt === "number" ? fix.alt : null;
    if (raw == null) return;

    const smooth = this.smooth(fix.t, raw);

    if (this.mode === "barometer" && terrain != null) this.correct(fix.t, terrain - smooth);
    const e = smooth + (this.mode === "barometer" ? (this.offset ?? 0) : 0);
    this.elevation = e;
    this.count(e);
  }

  /** Median over the last 18 s, then the mean of those medians over the last 60 s. */
  private smooth(t: number, v: number): number {
    this.raw.push({ t, v });
    while (this.raw[0].t <= t - MEDIAN_WINDOW_MS) this.raw.shift();
    const sorted = this.raw.map((s) => s.v).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    this.medians.push({ t, v: median });
    while (this.medians[0].t <= t - MEAN_WINDOW_MS) this.medians.shift();
    return this.medians.reduce((a, s) => a + s.v, 0) / this.medians.length;
  }

  /** Moves the barometer's offset toward the terrain. Warm-up moves re-base, later ones count. */
  private correct(t: number, diff: number): void {
    if (this.offset == null) {
      this.offset = diff;
      this.offsetSamples = 1;
      this.offsetT = t;
      this.rebase(diff);
      return;
    }
    this.offsetSamples++;
    const step = Math.max(-OFFSET_MAX_STEP_M, Math.min(OFFSET_MAX_STEP_M, diff - this.offset));
    if (this.offsetSamples <= OFFSET_WARMUP_SAMPLES) {
      const delta = step / this.offsetSamples;
      this.offset += delta;
      this.rebase(delta);
    } else {
      const k = Math.max(1 - Math.exp(-(t - this.offsetT) / OFFSET_TAU_MS), 0);
      this.offset += k * step;
    }
    this.offsetT = t;
  }

  /** Shifts everything already on the elevation scale, without counting climb. */
  private rebase(delta: number): void {
    if (this.ref != null) this.ref += delta;
    if (this.elevation != null) this.elevation += delta;
    if (Number.isFinite(this.high)) this.high += delta;
    if (Number.isFinite(this.low)) this.low += delta;
    for (const p of this.series) if (p.e != null) p.e += delta;
  }

  private count(e: number): void {
    const threshold = CLIMB_THRESHOLD_M[this.mode ?? "gps"];
    if (e > this.high) this.high = e;
    if (e < this.low) this.low = e;
    if (this.ref == null) {
      this.ref = e;
      return;
    }
    if (e > this.ref) {
      if (this.dir === 1 || e - this.ref >= threshold) {
        this.climb += e - this.ref;
        this.ref = e;
        this.dir = 1;
      }
    } else if (e < this.ref) {
      if (this.dir === -1 || this.ref - e >= threshold) {
        this.descent += this.ref - e;
        this.ref = e;
        this.dir = -1;
      }
    }
  }

  private distanceStep(fix: TrackFix): void {
    this.goodFixes++;
    if (!this.bounds) this.bounds = [fix.lon, fix.lat, fix.lon, fix.lat];
    else {
      const b = this.bounds;
      if (fix.lon < b[0]) b[0] = fix.lon;
      if (fix.lat < b[1]) b[1] = fix.lat;
      if (fix.lon > b[2]) b[2] = fix.lon;
      if (fix.lat > b[3]) b[3] = fix.lat;
    }
    if (this.lastGood) this.distAll += haversineM(this.lastGood, fix);
    this.lastGood = fix;

    if (!this.anchor) {
      this.anchor = fix;
      this.mi = new SplitTrack(MI, fix.t);
      this.km = new SplitTrack(1000, fix.t);
    } else {
      const step = haversineM(this.anchor, fix);
      if (step >= Math.max(MIN_STEP_M, fix.acc ?? 0)) {
        const dt = (fix.t - this.anchor.t) / 1000;
        const credit = Math.min(dt, step / MIN_MOVING_MPS);
        const d0 = this.dist;
        const m0 = this.moving;
        this.dist += step;
        this.moving += credit;
        this.mi!.step(d0, this.dist, this.anchor.t, fix.t, m0, credit, this.climb, this.descent);
        this.km!.step(d0, this.dist, this.anchor.t, fix.t, m0, credit, this.climb, this.descent);
        this.anchor = fix;
      }
    }
    this.series.push({ t: fix.t, lat: fix.lat, lon: fix.lon, d: this.dist, e: this.elevation });
  }

  /** The numbers so far. `nowMs` sets the end of total time for a recording still running. */
  snapshot(nowMs?: number): TrackStats {
    const { trimStart, trimEnd, startedAt, stoppedAt } = this.opts;
    let totalS = 0;
    if (this.firstT != null && this.lastT != null) {
      const start = Math.max(trimStart ?? -Infinity, startedAt ?? this.firstT);
      const end = Math.min(trimEnd ?? Infinity, stoppedAt ?? nowMs ?? this.lastT);
      totalS = Math.max(0, (end - start) / 1000);
    }
    const anchored = this.mode === "terrain" || (this.mode === "barometer" && this.offset != null);
    const source: ElevationSource =
      this.mode === "barometer" ? (this.offset != null ? "barometer+terrain" : "barometer") : (this.mode ?? "none");
    const endT = this.lastT ?? 0;
    return {
      fixes: this.fixes,
      goodFixes: this.goodFixes,
      firstT: this.firstT,
      lastT: this.lastT,
      distanceM: this.dist,
      distanceAllM: this.distAll,
      movingS: this.moving,
      totalS,
      paceSPerM: this.dist > 0 && this.moving > 0 ? this.moving / this.dist : null,
      climbM: this.climb,
      descentM: this.descent,
      highPointM: anchored && Number.isFinite(this.high) ? this.high : null,
      lowPointM: anchored && Number.isFinite(this.low) ? this.low : null,
      elevationSource: source,
      splits: {
        mi: this.mi ? this.mi.snapshot(this.dist, endT, this.moving, this.climb, this.descent) : [],
        km: this.km ? this.km.snapshot(this.dist, endT, this.moving, this.climb, this.descent) : [],
      },
      series: this.series.map((p) => ({ ...p })),
      bounds: this.bounds ? [...this.bounds] : null,
    };
  }
}

/** Stats for a whole track, through the same accumulator the Record tab uses. */
export function computeStats(fixes: readonly TrackFix[], opts: StatsOptions = {}): TrackStats {
  const acc = new TrackStatsAccumulator(opts);
  for (const f of fixes) acc.push(f);
  return acc.snapshot();
}

/** The splits for the units on screen. */
export function splitsFor(stats: TrackStats, units: Units): Split[] {
  return units === "imperial" ? stats.splits.mi : stats.splits.km;
}

/** Under this distance a recording never left the spot: the stop sheet offers to discard it and You leaves it out of the list. */
export const SHORT_HIKE_M = 50;
