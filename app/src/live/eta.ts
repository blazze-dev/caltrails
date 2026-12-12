// Time back at the car and the turn-around time against sunset (Phase 3). Pure, Node-checked
// (test/check-live.mjs).
//
// The app's own rule for a hike's time is km / 5 + climb / 600 hours (job 2.3). Once you have
// moved 500 m, your own pace takes over: the ratio of your moving time to what the rule gives for
// the stretch you walked scales the rule for what is left. So climb still costs time on the way
// up, at your pace, not the rule's. The ratio is held between 0.3 and 4 on foot; on a bike or a
// horse it may fall to 0.08, about 60 km/h on the flat, so wheel speeds are not cut to a jog.
//
// Back at the car: the rest of the route at that pace, when the route ends at the car; without a
// route, back the way you came, where the descent so far is the climb back. Turn around by: the
// latest time to turn back the way you came and still be at the car by sunset, which is now plus
// half the time left over, since every minute further out is a minute more back.

export const PACE_AFTER_M = 500;
export type Mover = "hike" | "walk" | "run" | "bike" | "ride";
const FASTEST: Record<Mover, number> = { hike: 0.3, walk: 0.3, run: 0.3, bike: 0.08, ride: 0.08 };

/** Hours by the app's rule. */
export function ruleHours(distanceM: number, climbM: number): number {
  return Math.max(0, distanceM) / 5000 + Math.max(0, climbM) / 600;
}

/** Your time over the rule's for what you walked; 1 until you have moved PACE_AFTER_M. */
export function paceFactor(walked: { distanceM: number; movingS: number; climbM: number; activity?: Mover }): number {
  if (walked.distanceM < PACE_AFTER_M || walked.movingS <= 0) return 1;
  const rule = ruleHours(walked.distanceM, walked.climbM) * 3600;
  if (rule <= 0) return 1;
  return Math.min(4, Math.max(FASTEST[walked.activity ?? "hike"] ?? FASTEST.hike, walked.movingS / rule));
}

/** Seconds to cover a distance with a climb, at a pace factor. */
export function secondsFor(distanceM: number, climbM: number, factor: number): number {
  return ruleHours(distanceM, climbM) * 3600 * factor;
}

/**
 * Dark: from today's sunset until the next sunrise. Before dawn, today's sunset is the coming
 * evening, so nothing can be timed against it; the screen says it is after sunset instead.
 */
export function isDark(nowMs: number, sunriseMs: number | null, sunsetMs: number | null): boolean {
  return (sunsetMs !== null && nowMs >= sunsetMs) || (sunriseMs !== null && nowMs < sunriseMs);
}

export type EtaInput = {
  nowMs: number;
  activity?: Mover;
  /** What you walked so far (stats.ts). */
  distanceM: number;
  movingS: number;
  climbM: number;
  descentM: number;
  /** The route ahead, when following one that ends at the car; null otherwise. */
  route: { remainingM: number; climbLeftM: number } | null;
  /** Today's sunset at your position, or null where the sun does not set. */
  sunsetMs: number | null;
};

export type Eta = {
  factor: number;
  /** Seconds to the car from here, and the clock time you get there. */
  backS: number;
  backAtMs: number;
  /** Seconds back the way you came, from here. */
  retraceS: number;
  /** "by": turn round by atMs; "now": that time has passed, or sunset has; null without a sunset. */
  turn: { kind: "by"; atMs: number } | { kind: "now" } | null;
};

export function eta(i: EtaInput): Eta {
  const factor = paceFactor(i);
  const retraceS = secondsFor(i.distanceM, i.descentM, factor);
  const backS = i.route ? secondsFor(i.route.remainingM, i.route.climbLeftM, factor) : retraceS;
  let turn: Eta["turn"] = null;
  if (i.sunsetMs !== null) {
    const spare = (i.sunsetMs - i.nowMs) / 1000 - retraceS;
    const at = i.nowMs + (spare / 2) * 1000;
    turn = spare > 0 && at > i.nowMs ? { kind: "by", atMs: at } : { kind: "now" };
  }
  return { factor, backS, backAtMs: i.nowMs + backS * 1000, retraceS, turn };
}

/**
 * Where you will be on a route after `seconds` of walking from `fromM`, at a pace factor: the
 * profile is walked segment by segment, each timed by the app's rule for its length and climb.
 * Null when the route ends first.
 */
export function positionAfter(d: readonly number[], e: readonly number[], fromM: number, seconds: number, factor: number): number | null {
  if (d.length < 2 || seconds <= 0) return seconds <= 0 ? fromM : null;
  let i = 0;
  while (i + 1 < d.length && d[i + 1] <= fromM) i++;
  let at = fromM;
  let left = seconds;
  for (; i + 1 < d.length; i++) {
    const segM = d[i + 1] - Math.max(at, d[i]);
    if (segM <= 0) continue;
    const full = d[i + 1] - d[i];
    const climb = Math.max(0, e[i + 1] - e[i]) * (segM / full);
    const t = secondsFor(segM, climb, factor);
    if (t >= left) return Math.max(at, d[i]) + segM * (left / t);
    left -= t;
    at = d[i + 1];
  }
  return null;
}
