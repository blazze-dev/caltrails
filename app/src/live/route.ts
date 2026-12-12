// Lines to follow (Phase 3): a hike from the region pack, an imported route, and the way back to
// the start along your own track. Pure, so Node checks them (app/src/live/test/check-live.mjs).
//
// A hike's detail can hold several lines: one for a hike that follows its shape, more for an
// index hike made of a trail network. They are joined end to end, greedily: from the end of the
// walk so far, the next line is the one with an end nearest to it, turned round when its far end
// is the nearer one, and a gap between two lines is walked straight. An out-and-back is given
// out and back, so the line ends at the car (recorder.ts NavRoute).
import { cumulative, dedupe, dist, simplify, type LL } from "./geo";

/** Several lines joined end to end into one walk. */
export function joinLines(lines: ReadonlyArray<ReadonlyArray<LL>>): LL[] {
  const left = lines.filter((l) => l.length > 0).map((l) => l.map((p) => [p[0], p[1]] as LL));
  if (!left.length) return [];
  const walk: LL[] = left.shift()!;
  while (left.length) {
    const end = walk[walk.length - 1];
    let best = 0;
    let flip = false;
    let bestM = Infinity;
    left.forEach((l, i) => {
      const a = dist(end, l[0]);
      const b = dist(end, l[l.length - 1]);
      if (a < bestM) [bestM, best, flip] = [a, i, false];
      if (b < bestM) [bestM, best, flip] = [b, i, true];
    });
    const next = left.splice(best, 1)[0];
    if (flip) next.reverse();
    walk.push(...next);
  }
  return dedupe(walk);
}

/** The line a hike is walked along, start to finish. */
export function hikeLine(lines: ReadonlyArray<ReadonlyArray<LL>>, shape: string): LL[] {
  const walk = joinLines(lines);
  if (shape === "out-and-back" && walk.length > 1) return walk.concat(walk.slice(0, -1).reverse());
  return walk;
}

/** Your track back to where it started: the good fixes, simplified to 5 m, reversed. */
export function wayBackLine(points: ReadonlyArray<{ lat: number; lon: number }>): LL[] {
  const line = dedupe(points.map((p) => [p.lon, p.lat] as LL));
  return simplify(line, 5).reverse();
}

export function lengthOf(line: readonly LL[]): number {
  const cum = cumulative(line);
  return cum.length ? cum[cum.length - 1] : 0;
}

/** True when a line ends within 250 m of where it starts: the car is at the end. */
export function endsAtStart(line: readonly LL[]): boolean {
  return line.length > 1 && dist(line[0], line[line.length - 1]) <= 250;
}

/**
 * Climb from the start to each sample of a profile, counted the way the pipeline counts a hike's
 * climb on terrain: rises past a 3 m threshold. Climb left at sample i is total minus climbTo[i].
 */
export function climbToEach(e: readonly number[], threshold = 3): number[] {
  const out = new Array<number>(e.length).fill(0);
  if (!e.length) return out;
  let ref = e[0];
  let dir = 0;
  let climb = 0;
  for (let i = 0; i < e.length; i++) {
    const v = e[i];
    if (v > ref) {
      if (dir === 1 || v - ref >= threshold) {
        climb += v - ref;
        ref = v;
        dir = 1;
      }
    } else if (v < ref) {
      if (dir === -1 || ref - v >= threshold) {
        ref = v;
        dir = -1;
      }
    }
    out[i] = climb;
  }
  return out;
}

/** The index of the last sample at or before `d` metres (profiles rise in d). */
export function indexAt(d: readonly number[], at: number): number {
  let lo = 0;
  let hi = d.length - 1;
  if (hi < 0) return -1;
  if (at <= d[0]) return 0;
  if (at >= d[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (d[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
