// Which trail you are standing on, from the pack's trail graph. Pure, Node-checked
// (test/check-live.mjs). No guess when unsure: at a crossing, between two close trails, on an
// unnamed path or with a poor fix, the answer is "no name".
import type { EdgeCoords, GraphLike } from "./junctions";
import { flat, onSegment, type LL } from "./geo";

/** A fix worse than this says nothing about which trail it is. */
export const NAME_MAX_ACC_M = 30;
/** The trail must be this close: the fix's own accuracy, held between these. */
const REACH_MIN_M = 15;
const REACH_MAX_M = 25;
/** And every differently named way this much further off. */
const CLEAR_M = 10;

/**
 * The name of the way at `p`, or null. `previous` is the name shown now: it is kept while its
 * trail is still in reach and no other is clearly nearer, so the line does not flicker.
 */
export function trailAt(g: GraphLike, p: LL, accM: number | null, edgeCoords: EdgeCoords, previous: string | null = null): string | null {
  if (accM === null || accM > NAME_MAX_ACC_M) return null;
  const reach = Math.min(REACH_MAX_M, Math.max(REACH_MIN_M, accM));
  const far = reach + CLEAR_M;
  const f = flat(p[1]);
  // A vertex window far wider than the reach, so an edge is found from either of its ends.
  const dLat = 0.02;
  const dLon = dLat / Math.cos((p[1] * Math.PI) / 180);
  const near = new Map<string, number>(); // name -> metres to its nearest edge
  const seen = new Set<number>();
  for (let v = 0; v < g.V; v++) {
    if (Math.abs(g.vertexLat[v] / 1e6 - p[1]) > dLat || Math.abs(g.vertexLon[v] / 1e6 - p[0]) > dLon) continue;
    for (let k = g.adjStart[v]; k < g.adjStart[v + 1]; k++) {
      const e = g.adj[k];
      if (seen.has(e)) continue;
      seen.add(e);
      const c = edgeCoords(g, e);
      const name = g.names[g.edgeName[e]] ?? "";
      for (let i = 2; i < c.length; i += 2) {
        const m = onSegment([c[i - 2], c[i - 1]], [c[i], c[i + 1]], p, f).m;
        if (m <= far && m < (near.get(name) ?? Infinity)) near.set(name, m);
      }
    }
  }
  const sorted = [...near].sort((a, b) => a[1] - b[1]);
  if (!sorted.length) return null;
  const best = sorted[0][1];
  const kept = previous ? near.get(previous) : undefined;
  if (previous && kept !== undefined && kept <= reach && kept <= best + 3) return previous;
  const [name, m] = sorted[0];
  if (!name || m > reach || (sorted[1] && sorted[1][1] < m + CLEAR_M)) return null;
  return name;
}
