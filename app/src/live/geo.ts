// Geometry for the live hike (Phase 3): distances, bearings, lines measured along their length,
// the nearest point on a line, and simplification. Plain functions with no runtime imports, so
// Node runs them directly in the checks (app/src/live/test/).

export type LL = [number, number]; // [lon, lat]

const R = 6371008.8; // mean radius, as shared/stats.ts and native/track-report.mjs
const RAD = Math.PI / 180;

/** Great-circle metres between two points. */
export function dist(a: LL, b: LL): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees clockwise from north, 0 to 360. */
export function bearing(a: LL, b: LL): number {
  const p1 = a[1] * RAD;
  const p2 = b[1] * RAD;
  const dl = (b[0] - a[0]) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / RAD) % 360 + 360) % 360;
}

/** An angle folded into -180 (exclusive) to 180 (inclusive). */
export function fold(deg: number): number {
  let a = ((deg % 360) + 360) % 360;
  if (a > 180) a -= 360;
  return a;
}

/** Metres from the start at each point. */
export function cumulative(line: readonly LL[]): number[] {
  const out = new Array<number>(line.length);
  let total = 0;
  for (let i = 0; i < line.length; i++) {
    if (i > 0) total += dist(line[i - 1], line[i]);
    out[i] = total;
  }
  return out;
}

/** The point `d` metres along a line, given its cumulative metres. */
export function pointAt(line: readonly LL[], cum: readonly number[], d: number): LL {
  if (!line.length) return [0, 0];
  if (d <= 0) return line[0];
  const total = cum[cum.length - 1];
  if (d >= total) return line[line.length - 1];
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < d) lo = mid + 1;
    else hi = mid;
  }
  const a = line[lo - 1];
  const b = line[lo];
  const f = (d - cum[lo - 1]) / Math.max(1e-9, cum[lo] - cum[lo - 1]);
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
}

/** Local flat metres around a latitude: x east, y north. Good to well under 1% across a hike. */
export function flat(lat0: number) {
  const kx = R * RAD * Math.cos(lat0 * RAD);
  const ky = R * RAD;
  return {
    x: (p: LL) => p[0] * kx,
    y: (p: LL) => p[1] * ky,
  };
}

/**
 * The nearest point on segment i (line[i] to line[i + 1]) to p: its fraction along the segment
 * and the distance in metres, in local flat metres.
 */
export function onSegment(a: LL, b: LL, p: LL, f: ReturnType<typeof flat>): { t: number; m: number } {
  const ax = f.x(a), ay = f.y(a);
  const bx = f.x(b), by = f.y(b);
  const px = f.x(p), py = f.y(p);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  const qx = ax + t * dx - px;
  const qy = ay + t * dy - py;
  return { t, m: Math.sqrt(qx * qx + qy * qy) };
}

/** Where p sits against a whole line: metres along it and metres off it, at the nearest point. */
export function nearestOn(line: readonly LL[], cum: readonly number[], p: LL): { atM: number; offM: number } {
  if (line.length === 1) return { atM: 0, offM: dist(line[0], p) };
  const f = flat(p[1]);
  let best = { atM: 0, offM: Infinity };
  for (let i = 0; i + 1 < line.length; i++) {
    const s = onSegment(line[i], line[i + 1], p, f);
    if (s.m < best.offM) best = { atM: cum[i] + s.t * (cum[i + 1] - cum[i]), offM: s.m };
  }
  return best;
}

/** Douglas-Peucker in local flat metres: every dropped point lies within `tolM` of the line kept. */
export function simplify(line: readonly LL[], tolM: number): LL[] {
  if (line.length < 3) return line.map((p) => [p[0], p[1]] as LL);
  const f = flat(line[0][1]);
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, line.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let i = s + 1; i < e; i++) {
      const d = onSegment(line[s], line[e], line[i], f).m;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolM && at > 0) {
      keep[at] = 1;
      stack.push([s, at], [at, e]);
    }
  }
  const out: LL[] = [];
  for (let i = 0; i < line.length; i++) if (keep[i]) out.push([line[i][0], line[i][1]]);
  return out;
}

/** Drops points that repeat the one before (an imported file often doubles them). */
export function dedupe(line: readonly LL[]): LL[] {
  const out: LL[] = [];
  for (const p of line) {
    const q = out[out.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push([p[0], p[1]]);
  }
  return out;
}
