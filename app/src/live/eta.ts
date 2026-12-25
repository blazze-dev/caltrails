// Time back at the car and the turn-around time against sunset (Phase 3). Pure, Node-checked
// (test/check-live.mjs).
//
// The app's own rule for a hike's time is km / 5 + climb / 600 hours (job 2.3). Once you have
// moved 500 m, your own pace takes over: the ratio of your moving time to what the rule gives for
// the stretch you walked scales the rule for what is left. So climb still costs time on the way
// up, at your pace, not the rule's. The ratio is held between 0.3 and 4 on foot; on a bike or a
// horse it may fall to 0.08, about 60 km/h on the flat, so wheel speeds are not cut to a jog.
//
// The way to the car is decided here and nowhere else. The screen says "turn back" only when it
// is sure that is the quicker way: the route is an out and back (a loop is finished, not turned
// round on, so it only gets its time against sunset), the route is followed, the car is known to be where the
// recording began, the direction of walking is known, and retracing beats going on by
// ADVICE_MARGIN_S. Once shown, the advice stays until retracing is no longer quicker at all.
// Otherwise the screen states times and leaves the way to the walker. Ways to the car: on along
// the route and then to the car; back along the recorded path; on a closed route, also the line
// the other way round. A walk off the line is the straight distance times WALK_FACTOR. Without a
// route, the way back is the way you came, where the descent so far is the climb back.
// Recommended turnaround: the latest moment you can turn and still be at the car BACK_MARGIN_MIN
// before sunset, which is now plus half the time left over, since every minute further out is a
// minute more back.

/** Minutes to be back at the car before sunset; the live screen and Ask both use it. */
export const BACK_MARGIN_MIN = 30;
export const PACE_AFTER_M = 500;
/** A route is closed, and the car is at its start, within this. */
export const CAR_M = 200;
export const WALK_FACTOR = 1.4;
export const OFF_ROUTE_M = 40;
/** Retracing must be this much quicker than going on before the screen says to. */
export const ADVICE_MARGIN_S = 300;
export type Mover = "hike" | "walk" | "run" | "bike" | "ride";
const FASTEST: Record<Mover, number> = { hike: 0.7, walk: 0.7, run: 0.3, bike: 0.08, ride: 0.08 };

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

/** 1: walking towards the route's end; -1: towards its start; 0: not clear. */
export type Heading = -1 | 0 | 1;

const HEADING_SPAN_M = 200;
const HEADING_MIN_M = 120;
const TURNED_M = 20;
/** Walking against the last clear direction for this far, by the phone's own course, is a turn. */
const AGAINST_M = 8;

/**
 * Which way you are moving along the route, from your progress over the last 200 m walked. The
 * course each fix carries flips as soon as you turn round, so with progress it shows a turn
 * within a few steps, long before progress alone could.
 */
export class HeadingTracker {
  /** The last direction that was clear. */
  last: Heading = 0;
  /** Progress has just started running the other way. */
  turned = false;
  private seen: Array<{ walked: number; at: number }> = [];
  /** Where walking against `last` began, and how many fixes have said so since. */
  private against: { walked: number; at: number; fixes: number; seenAt: number } | null = null;

  /** `along`: the cosine between your course and the route's direction here (courseAlong). */
  push(walkedM: number, progressM: number | null, along: number | null = null): Heading {
    this.turned = false;
    if (progressM === null) {
      this.against = null;
      return 0;
    }
    if (this.turnedByCourse(walkedM, progressM, along)) {
      // What came before the turn says nothing about the new direction, so it is dropped.
      this.last = this.last === 1 ? -1 : 1;
      this.seen = [{ walked: walkedM, at: progressM }];
      this.against = null;
      this.turned = true;
      return 0;
    }
    const last = this.seen[this.seen.length - 1];
    // A jump along the line (the other end of a loop, the other leg) is not movement.
    if (last && Math.abs(progressM - last.at) > (walkedM - last.walked) * 1.5 + 100) this.seen = [];
    this.seen.push({ walked: walkedM, at: progressM });
    while (this.seen.length > 2 && walkedM - this.seen[1].walked >= HEADING_SPAN_M) this.seen.shift();
    const span = walkedM - this.seen[0].walked;
    const net = progressM - this.seen[0].at;
    if (span < HEADING_MIN_M || Math.abs(net) < span * 0.5) return 0;
    // Just turned round: until the new direction is clear, the old one is not to be trusted.
    // Three readings are averaged, so one stray fix does not count as turning.
    const means = this.seen.slice(2).map((_, k) => (this.seen[k].at + this.seen[k + 1].at + this.seen[k + 2].at) / 3);
    const sign = net > 0 ? 1 : -1;
    const now = means[means.length - 1];
    if (now !== undefined && Math.max(...means.map((m) => sign * m)) - sign * now >= TURNED_M) {
      this.turned = true;
      return 0;
    }
    this.last = sign;
    return this.last;
  }

  /** Three fixes or more facing the other way, over AGAINST_M walked, with progress falling too. */
  private turnedByCourse(walkedM: number, progressM: number, along: number | null): boolean {
    if (this.last === 0 || along === null) return false;
    if (along * this.last > -0.5) {
      this.against = null;
      return false;
    }
    this.against ??= { walked: walkedM, at: progressM, fixes: 0, seenAt: NaN };
    const a = this.against;
    // The screen redraws between fixes; the same reading twice counts once.
    if (a.seenAt !== walkedM) a.fixes++;
    a.seenAt = walkedM;
    return a.fixes >= 3 && walkedM - a.walked >= AGAINST_M && (a.at - progressM) * this.last >= AGAINST_M / 2;
  }
}

/** Slower than this a phone's course is noise. */
const COURSE_MS = 0.5;

/**
 * How far your course agrees with the route's direction where you are: 1 the same way, -1 the
 * other way. Null when standing, without a course, or off the line. `ahead` is the bearing of the
 * route here, in degrees.
 */
export function courseAlong(fix: { brg: number | null; spd: number | null } | null, ahead: number | null, offM: number): number | null {
  if (!fix || fix.brg === null || fix.spd === null || fix.spd < COURSE_MS || ahead === null || offM > OFF_ROUTE_M) return null;
  return Math.cos(((fix.brg - ahead) * Math.PI) / 180);
}

/** A followed route as seen from where you are. */
export type RouteAhead = {
  lengthM: number;
  progressM: number;
  /** Climb from here to the route's end, and from here back to its start. */
  climbToEndM: number;
  climbToStartM: number;
  /** Its two ends are within CAR_M of each other: a loop, a lollipop, an out and back. */
  closed: boolean;
  /** It comes back over its own path (route.ts isOutAndBack): the only route with a turnaround. */
  outAndBack: boolean;
  /** The walk from each end to the car. */
  walkFromStartM: number;
  walkFromEndM: number;
  /** Straight distance to the line. */
  offM: number;
  heading: Heading;
  /** The last direction that was clear, for advice held while it is not. */
  lastHeading?: Heading;
  /** Just turned round (HeadingTracker.turned). */
  turned?: boolean;
  /** There is a position: without one there is no time to the car. */
  fixed: boolean;
  /** The recording began at the route's start, so the car is where it began. */
  carKnown: boolean;
  /** It is the way back along your own track. */
  wayBack: boolean;
};

type LngLat = readonly [number, number];

function metres(a: LngLat, b: LngLat): number {
  const dy = (b[1] - a[1]) * 111_195;
  const dx = (b[0] - a[0]) * 111_195 * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/** Before the first fix, the route's own start stands for the car. */
export function routeAhead(
  line: ReadonlyArray<LngLat>,
  car: LngLat | null,
  at: { lengthM: number; progressM: number; climbToEndM: number; climbToStartM: number; offM: number; heading: Heading; lastHeading?: Heading; turned?: boolean; wayBack?: boolean; startedAway?: boolean; outAndBack?: boolean },
): RouteAhead {
  const start = line[0] ?? [0, 0];
  const end = line[line.length - 1] ?? start;
  const where = car ?? start;
  return {
    ...at,
    wayBack: !!at.wayBack,
    outAndBack: !!at.outAndBack,
    closed: metres(start, end) <= CAR_M,
    walkFromStartM: metres(start, where) * WALK_FACTOR,
    walkFromEndM: metres(end, where) * WALK_FACTOR,
    fixed: car !== null,
    // A way back ends where the recording began, which is the car only if that was the trailhead.
    carKnown: at.wayBack ? !at.startedAway : metres(start, where) <= CAR_M,
  };
}

export type EtaInput = {
  nowMs: number;
  activity?: Mover;
  /** What you walked so far (stats.ts). */
  distanceM: number;
  movingS: number;
  climbM: number;
  descentM: number;
  /** The route being followed; null without one. */
  route: RouteAhead | null;
  /** Today's sunset at your position; null where the sun does not set, and once it is dark. */
  sunsetMs: number | null;
  /** isDark(): after sunset, or before sunrise. */
  dark?: boolean;
  /** You are clearly going back over your own path: the distance left along it (pathFacts). */
  retraceM?: number | null;
  /** Turn-back advice was on the screen at the last reading. */
  was?: boolean;
};

export type Eta = {
  factor: number;
  /** The first time line: seconds, and the clock time there. */
  backS: number;
  backAtMs: number;
  /** Seconds back the way you came, from here. */
  retraceS: number;
  /** Seconds to the route's start, when the car's place is not known; else null. */
  startS: number | null;
  /** Which way the first time line is for. */
  way: "on" | "back" | "shortest";
  carKnown: boolean;
  fixed: boolean;
  /** Turning back is advised: it is surely the quicker way, and it matters. */
  advise: boolean;
  /** Turning back cannot wait: it is advised, and the time has passed or it is dark. */
  urgent: boolean;
  /**
   * The recommended turnaround. "by": turn round by atMs and you are at the car by carByMs,
   * BACK_MARGIN_MIN before sunset; "now": that time has passed; null when there is no turning
   * back to advise, or no sunset to time it against.
   */
  turn: { kind: "by"; atMs: number; carByMs: number } | { kind: "now" } | null;
};

export function eta(i: EtaInput): Eta {
  const factor = paceFactor(i);
  const back = i.retraceM ?? null;
  const retraceM = back ?? i.distanceM;
  const retraceS = secondsFor(retraceM, i.distanceM > 0 ? (i.descentM * retraceM) / i.distanceM : 0, factor);
  const dark = i.dark ?? false;
  const carByMs = i.sunsetMs === null ? null : i.sunsetMs - BACK_MARGIN_MIN * 60_000;
  const lateIn = (s: number): boolean => dark || (carByMs !== null && i.nowMs + s * 1000 > carByMs);

  let backS = retraceS;
  let startS: number | null = null;
  // Without a route there is only the way you came.
  let advise = !i.route && back === null;
  let way: Eta["way"] = back === null ? "on" : "back";
  const r = i.route;
  if (r) {
    const off = r.offM > OFF_ROUTE_M ? r.offM * WALK_FACTOR : 0;
    const toEnd = Math.max(0, r.lengthM - r.progressM);
    const toStart = Math.max(0, r.progressM);
    const carViaEndS = secondsFor(toEnd + off + r.walkFromEndM, r.climbToEndM, factor);
    const carViaStartS = secondsFor(toStart + off + r.walkFromStartM, r.climbToStartM, factor);
    // Going on the way you are walking; null when that is not clear.
    const onS = r.heading === 1 ? carViaEndS : r.heading === -1 ? carViaStartS : null;
    if (!r.carKnown) {
      // On the way back the route ends where the recording began, and its start says nothing.
      startS = r.wayBack ? null : secondsFor((r.closed ? Math.min(toStart, toEnd) : toStart) + off, r.closed && toEnd < toStart ? r.climbToEndM : r.climbToStartM, factor);
      backS = r.wayBack && back === null ? carViaEndS : retraceS;
    } else {
      // Advice already showing is judged by the last clear direction, so it cannot outlive its
      // reason while the direction is in doubt.
      const heldS = onS ?? (r.lastHeading === 1 ? carViaEndS : r.lastHeading === -1 ? carViaStartS : null);
      const quicker = i.was ? heldS !== null && heldS - retraceS > 0 : onS !== null && onS - retraceS >= ADVICE_MARGIN_S;
      // Say nothing while going on is still in good time.
      advise = r.outAndBack && back === null && !r.turned && !r.wayBack && quicker && (!!i.was || lateIn(onS ?? retraceS));
      const aheadS = r.closed ? Math.min(carViaEndS, carViaStartS) : (onS ?? carViaEndS);
      // Off the line, the way ahead has to win clearly before its time is the one shown.
      const bestS = aheadS <= retraceS - (off ? ADVICE_MARGIN_S : 0) ? aheadS : retraceS;
      const lastS = r.lastHeading === 1 ? carViaEndS : r.lastHeading === -1 ? carViaStartS : aheadS;
      if (back !== null) backS = retraceS;
      else if (r.wayBack) backS = onS ?? carViaEndS;
      else if (advise) backS = onS ?? lastS;
      else if (onS !== null) backS = onS;
      else {
        backS = bestS;
        way = "shortest";
      }
    }
  }

  let turn: Eta["turn"] = null;
  if (advise && carByMs !== null && !dark) {
    const spare = (carByMs - i.nowMs) / 1000 - retraceS;
    const at = i.nowMs + (spare / 2) * 1000;
    turn = spare > 0 && at > i.nowMs ? { kind: "by", atMs: at, carByMs } : { kind: "now" };
  }
  const urgent = !!r && advise && (dark || turn?.kind === "now");
  return { factor, backS, backAtMs: i.nowMs + backS * 1000, retraceS, startS, way, carKnown: !r || r.carKnown, fixed: !r || r.fixed, advise, urgent, turn };
}

export type CarLine = { row: "passed" | "back" | "gap" | "start" | "start-gap" | "back-now" | "turn" | "car-by"; label: string; value: string; problem: boolean };

/** The lines about the car, in the order they are read. Each says which way its time is for. */
export function carLines(
  e: Eta,
  o: { nowMs: number; route: boolean; sunsetMs: number | null; dark: boolean; clock: (ms: number) => string; gap: (atMs: number, sunsetMs: number) => string },
): CarLine[] {
  if (!e.fixed) return [];
  const line = (row: CarLine["row"], label: string, value = "", problem = false): CarLine => ({ row, label, value, problem });
  const late = (ms: number): boolean => o.dark || (o.sunsetMs !== null && ms > o.sunsetMs - BACK_MARGIN_MIN * 60_000);
  const timed = (row: "back" | "start", gapRow: "gap" | "start-gap", label: string, ms: number): CarLine[] => {
    const out = [line(row, label, o.clock(ms), late(ms))];
    if (o.dark) out.push(line(gapRow, "After sunset", "", true));
    else if (o.sunsetMs !== null) out.push(line(gapRow, o.gap(ms, o.sunsetMs), "", late(ms)));
    return out;
  };
  // Where the car is is not known: both places, and no word on which way to go.
  if (!e.carKnown) {
    const first = timed("back", "gap", "Where you started recording", e.backAtMs);
    return e.startS === null ? first : [...first, ...timed("start", "start-gap", "Start of the route", o.nowMs + e.startS * 1000)];
  }
  const passed = e.turn?.kind === "now" ? [line("passed", "Turnaround time has passed", "", true)] : [];
  // Before the recommended time, turning back is an option to read, not an order.
  const turnNow = e.turn?.kind === "now" || o.dark ? "Turn back now: at the car" : "If you turn back now";
  const by = e.turn?.kind === "by" ? [line("turn", "Recommended turnaround", o.clock(e.turn.atMs)), line("car-by", "At the car by", o.clock(e.turn.carByMs))] : [];
  if (o.route && e.advise) {
    return [...passed, line("back-now", turnNow, o.clock(o.nowMs + e.retraceS * 1000)), ...timed("back", "gap", "If you carry on", e.backAtMs), ...by];
  }
  const label = !o.route && e.advise ? turnNow : e.way === "shortest" ? "Shortest way back" : "Back at the car";
  return [...passed, ...timed("back", "gap", label, e.backAtMs), ...by];
}

/** The path is read in steps of this long, each the mean of its fixes, so GPS noise averages out. */
const PATH_STEP_MS = 15_000;
const BACK_TAIL_M = 60;
const BACK_NEAR_M = 35;

/**
 * The distance walked with GPS noise smoothed out of it, and, when the last BACK_TAIL_M clearly
 * go back over the recorded path, how far it is along that path to where the recording began.
 * Noise adds distance to a raw track, which would make the walker look faster than they are.
 */
export function pathFacts(series: ReadonlyArray<{ t: number; lat: number; lon: number }>, rawM: number): { distanceM: number; backM: number | null } {
  const first = series[0];
  const end = series[series.length - 1];
  if (!first || !end || series.length < 2) return { distanceM: rawM, backM: null };
  const kx = 111_195 * Math.cos((first.lat * Math.PI) / 180);
  const xy: Array<[number, number]> = [[0, 0]];
  let step = -1;
  let n = 0;
  let x = 0;
  let y = 0;
  const close = (): void => {
    if (n) xy.push([x / n, y / n]);
    n = x = y = 0;
  };
  // Steps are counted back from the newest fix, so the last one is always whole.
  for (const p of series) {
    const k = Math.floor((end.t - p.t) / PATH_STEP_MS);
    if (k !== step) close();
    step = k;
    n++;
    x += (p.lon - first.lon) * kx;
    y += (p.lat - first.lat) * 111_195;
  }
  close();
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  const total = cum[cum.length - 1];
  const distanceM = Math.min(rawM, total);

  // Where on the earlier path (at least BACK_NEAR_M of walking before it) a point lies.
  const earlier = (i: number): number | null => {
    let best = BACK_NEAR_M;
    let along: number | null = null;
    for (let j = 0; j + 1 < xy.length && cum[j + 1] <= cum[i] - BACK_NEAR_M; j++) {
      const dx = xy[j + 1][0] - xy[j][0];
      const dy = xy[j + 1][1] - xy[j][1];
      const len2 = dx * dx + dy * dy;
      const f = len2 > 0 ? Math.max(0, Math.min(1, ((xy[i][0] - xy[j][0]) * dx + (xy[i][1] - xy[j][1]) * dy) / len2)) : 0;
      const d = Math.hypot(xy[j][0] + f * dx - xy[i][0], xy[j][1] + f * dy - xy[i][1]);
      if (d <= best) {
        best = d;
        along = cum[j] + f * (cum[j + 1] - cum[j]);
      }
    }
    return along;
  };
  let from = xy.length - 1;
  while (from > 0 && cum[from] > total - BACK_TAIL_M) from--;
  const last = xy.length - 1;
  // Standing still wanders over itself too; going back has to get somewhere.
  if (Math.hypot(xy[last][0] - xy[from][0], xy[last][1] - xy[from][1]) < 40) return { distanceM, backM: null };
  let startAt: number | null = null;
  let endAt: number | null = null;
  for (let i = from; i <= last; i++) {
    const at = earlier(i);
    if (at === null) return { distanceM, backM: null };
    startAt ??= at;
    endAt = at;
  }
  return { distanceM, backM: startAt !== null && endAt !== null && startAt - endAt >= 35 ? endAt : null };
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
