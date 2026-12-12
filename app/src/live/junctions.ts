// Trail junctions along a route (Phase 3), from the region's trail graph (job 2.2, read with
// pipeline/lib/graph.mjs). A junction is a graph vertex where three or more ways meet that lies
// within 8 m of the route. What the route does there comes from its bearing 25 m before and 25 m
// after (under 25 degrees is straight on); the trail it goes on along is the edge at that vertex
// whose first 20 m points nearest the way the route leaves. Pure: the graph and its edge reader
// come in as arguments, so Node checks it on the real graph (test/check-junctions.mjs) and the
// worker (junction-worker.ts) runs the same code on the phone.
import type { Junction, Turn } from "../recorder";
import { bearing, cumulative, dist, flat, fold, onSegment, pointAt, type LL } from "./geo";

/** The parts of pipeline/lib/graph.mjs readGraph()'s result this file reads. */
export type GraphLike = {
  V: number;
  names: string[];
  vertexLon: Int32Array;
  vertexLat: Int32Array;
  edgeFrom: Uint32Array;
  edgeTo: Uint32Array;
  edgeName: Uint32Array;
  adjStart: Uint32Array;
  adj: Uint32Array;
};
export type EdgeCoords = (g: GraphLike, e: number) => number[];

export const NEAR_M = 8;
const SPAN_M = 25;
const ONTO_M = 20;
const CELL = 0.001; // degrees, about 100 m

export function turnOf(angle: number): Turn {
  const a = Math.abs(angle);
  const side = angle < 0 ? "left" : "right";
  if (a < 25) return "straight";
  if (a < 60) return side === "left" ? "bear-left" : "bear-right";
  if (a < 135) return side;
  return side === "left" ? "sharp-left" : "sharp-right";
}

/** Ways meeting at v: each edge end there (a loop edge counts twice). */
function waysAt(g: GraphLike, v: number): number {
  let n = 0;
  for (let k = g.adjStart[v]; k < g.adjStart[v + 1]; k++) {
    const e = g.adj[k];
    n += g.edgeFrom[e] === v && g.edgeTo[e] === v ? 2 : 1;
  }
  return n;
}

/** Bearing of an edge leaving v, measured to the point about ONTO_M along it. */
function leaving(g: GraphLike, e: number, v: number, edgeCoords: EdgeCoords): number | null {
  const c = edgeCoords(g, e);
  const pts: LL[] = [];
  for (let i = 0; i < c.length; i += 2) pts.push([c[i], c[i + 1]]);
  if (g.edgeFrom[e] !== v) pts.reverse();
  if (pts.length < 2) return null;
  let along = 0;
  for (let i = 1; i < pts.length; i++) {
    along += dist(pts[i - 1], pts[i]);
    if (along >= ONTO_M || i === pts.length - 1) return bearing(pts[0], pts[i]);
  }
  return null;
}

export function findJunctions(g: GraphLike, lineIn: readonly LL[], edgeCoords: EdgeCoords): Junction[] {
  const line = lineIn.filter((p, i) => i === 0 || p[0] !== lineIn[i - 1][0] || p[1] !== lineIn[i - 1][1]);
  if (line.length < 2) return [];
  const cum = cumulative(line);
  const total = cum[cum.length - 1];

  // A grid over the route's segments, so each graph vertex is tested against nearby segments only.
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of line) {
    if (p[0] < w) w = p[0];
    if (p[0] > e) e = p[0];
    if (p[1] < s) s = p[1];
    if (p[1] > n) n = p[1];
  }
  const pad = 0.0003; // about 30 m, past the 8 m reach
  w -= pad; s -= pad; e += pad; n += pad;
  const cols = Math.max(1, Math.ceil((e - w) / CELL));
  const rows = Math.max(1, Math.ceil((n - s) / CELL));
  const cells = new Map<number, number[]>();
  const cellOf = (lon: number, lat: number) => Math.min(rows - 1, Math.floor((lat - s) / CELL)) * cols + Math.min(cols - 1, Math.floor((lon - w) / CELL));
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    const c0 = Math.floor((Math.min(a[0], b[0]) - pad - w) / CELL), c1 = Math.floor((Math.max(a[0], b[0]) + pad - w) / CELL);
    const r0 = Math.floor((Math.min(a[1], b[1]) - pad - s) / CELL), r1 = Math.floor((Math.max(a[1], b[1]) + pad - s) / CELL);
    for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++)
      for (let c = Math.max(0, c0); c <= Math.min(cols - 1, c1); c++) {
        const k = r * cols + c;
        const list = cells.get(k);
        if (list) list.push(i);
        else cells.set(k, [i]);
      }
  }

  const f = flat((s + n) / 2);
  const found: Array<Junction & { angle: number; offM: number }> = [];
  const W = Math.round(w * 1e6), E = Math.round(e * 1e6), S = Math.round(s * 1e6), N = Math.round(n * 1e6);
  for (let v = 0; v < g.V; v++) {
    const x = g.vertexLon[v];
    if (x < W || x > E) continue;
    const y = g.vertexLat[v];
    if (y < S || y > N) continue;
    if (g.adjStart[v + 1] - g.adjStart[v] < 2) continue;
    const ways = waysAt(g, v);
    if (ways < 3) continue;
    const p: LL = [x / 1e6, y / 1e6];
    const segs = cells.get(cellOf(p[0], p[1]));
    if (!segs) continue;
    // Every pass of the route near v: an out-and-back passes each junction twice.
    const hits: Array<{ atM: number; offM: number }> = [];
    for (const i of segs) {
      const hit = onSegment(line[i], line[i + 1], p, f);
      if (hit.m <= NEAR_M) hits.push({ atM: cum[i] + hit.t * (cum[i + 1] - cum[i]), offM: hit.m });
    }
    hits.sort((a, b) => a.atM - b.atM);
    const passes: Array<{ atM: number; offM: number }> = [];
    for (const h of hits) {
      const last = passes[passes.length - 1];
      if (last && h.atM - last.atM < 30) {
        if (h.offM < last.offM) passes[passes.length - 1] = h;
      } else passes.push(h);
    }
    for (const pass of passes) {
      if (pass.atM < SPAN_M || pass.atM > total - SPAN_M) continue; // the trailhead and the finish
      const before = pointAt(line, cum, pass.atM - SPAN_M);
      const after = pointAt(line, cum, pass.atM + SPAN_M);
      const out = bearing(p, after);
      const angle = fold(out - bearing(before, p));
      if (Math.abs(angle) > 160) continue; // the turn-round of an out-and-back
      let onto: string | null = null;
      let bestDiff = 45;
      for (let k = g.adjStart[v]; k < g.adjStart[v + 1]; k++) {
        const edge = g.adj[k];
        const b = leaving(g, edge, v, edgeCoords);
        if (b === null) continue;
        const diff = Math.abs(fold(b - out));
        if (diff < bestDiff) {
          bestDiff = diff;
          const name = g.names[g.edgeName[edge]];
          onto = name ? name : null;
        }
      }
      found.push({ atM: Math.round(pass.atM * 10) / 10, lon: p[0], lat: p[1], turn: turnOf(angle), onto, ways, angle, offM: pass.offM });
    }
  }
  found.sort((a, b) => a.atM - b.atM);
  // Two vertices of one crossing a few metres apart are one junction: keep the bigger turn.
  const merged: typeof found = [];
  for (const j of found) {
    const last = merged[merged.length - 1];
    if (last && j.atM - last.atM < 15) {
      if (Math.abs(j.angle) > Math.abs(last.angle)) merged[merged.length - 1] = j;
    } else merged.push(j);
  }
  return merged.map(({ atM, lon, lat, turn, onto, ways }) => ({ atM, lon, lat, turn, onto, ways }));
}
