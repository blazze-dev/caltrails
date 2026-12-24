// Parking for a hike's start: a lot within 500 m, else one up to 3 km away along the trail
// graph (distance as walked), else the nearest mapped lot within 10 km, offered as such.
import { nearest } from "./graph.mjs";

export const NEAR_M = 500;
export const TRAIL_M = 3000;
export const FAR_M = 10000;
const SNAP_M = 100;

/** lots: [{ name, point }]; near(lon, lat, maxM): pointIndex over the same lots; g: graph or null. */
export function parkingFinder(g, lots, near) {
  let byEdge = null;
  const index = () => {
    byEdge = new Map();
    for (const lot of lots) {
      const s = nearest(g, lot.point[0], lot.point[1], SNAP_M);
      if (!s) continue;
      if (!byEdge.has(s.edge)) byEdge.set(s.edge, []);
      byEdge.get(s.edge).push({ lot, along: s.along, off: s.distanceM });
    }
    return byEdge;
  };

  // The lot with the shortest walk from a start: Dijkstra over the graph, stopped at 3 km.
  const alongTrail = (lon, lat) => {
    const from = g && nearest(g, lon, lat, 30);
    if (!from) return null;
    const on = byEdge ?? index();
    let best = null;
    const offer = (lot, m) => {
      if (m <= TRAIL_M && (!best || m < best.m)) best = { lot, m };
    };
    for (const l of on.get(from.edge) ?? []) offer(l.lot, Math.abs(l.along - from.along) + l.off);
    const dist = new Map();
    const open = [];
    const push = (v, d) => {
      if (d > TRAIL_M || d >= (dist.get(v) ?? Infinity)) return;
      dist.set(v, d);
      open.push([d, v]);
    };
    push(g.edgeFrom[from.edge], from.along);
    push(g.edgeTo[from.edge], g.edgeLength[from.edge] - from.along);
    while (open.length) {
      let k = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[k][0]) k = i;
      const [d, u] = open[k];
      open[k] = open[open.length - 1];
      open.pop();
      if (d > dist.get(u) || (best && d >= best.m)) continue;
      for (let i = g.adjStart[u]; i < g.adjStart[u + 1]; i++) {
        const e = g.adj[i];
        const forward = g.edgeFrom[e] === u;
        for (const l of on.get(e) ?? []) offer(l.lot, d + (forward ? l.along : g.edgeLength[e] - l.along) + l.off);
        push(forward ? g.edgeTo[e] : g.edgeFrom[e], d + g.edgeLength[e]);
      }
    }
    return best;
  };

  return ([lon, lat]) => {
    const close = near(lon, lat, NEAR_M);
    if (close) return { parking: { name: close.name, point: close.point, distM: Math.round(close.m), via: "near" }, nearestLot: null };
    const walk = alongTrail(lon, lat);
    if (walk) return { parking: { name: walk.lot.name, point: walk.lot.point, distM: Math.round(walk.m), via: "trail" }, nearestLot: null };
    const far = near(lon, lat, FAR_M);
    return { parking: null, nearestLot: far ? { name: far.name, point: far.point, distM: Math.round(far.m) } : null };
  };
}
