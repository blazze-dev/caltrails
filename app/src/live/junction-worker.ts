// Finds junctions along a route, and routes a leg between two points on the trails, off the main
// thread. The first message hands in the graph pack file (an OPFS File); reading its 49 MB and
// building the adjacency takes longer than a frame on the phone, so it happens here once and the
// graph stays for every later route. The first leg also builds the router's grid (several
// seconds on a phone, pipeline/FORMAT.md), once.
// @ts-expect-error pipeline/lib/graph.mjs is plain JavaScript without type declarations
import * as graphLib from "../../../pipeline/lib/graph.mjs";
import { findJunctions, type EdgeCoords, type GraphLike } from "./junctions";
import type { LL } from "./geo";
import { trailAt } from "./on-trail";

type Leg = { coords: number[]; distanceM: number } | null;
const { readGraph, edgeCoords, routeBetween } = graphLib as {
  readGraph(b: ArrayBuffer): GraphLike;
  edgeCoords: EdgeCoords;
  routeBetween(g: GraphLike, a: { lon: number; lat: number }, b: { lon: number; lat: number }, maxM: number): Leg;
};

let graph: GraphLike | null = null;
let loading: Promise<GraphLike> | null = null;

type Ask = { id: number; file?: File; line?: LL[]; leg?: { from: LL; to: LL; maxM: number }; at?: { point: LL; accM: number | null; previous: string | null } };

self.onmessage = async (event: MessageEvent<Ask>) => {
  const { id, file, line, leg, at } = event.data;
  try {
    // A file comes with the first question, and again when the pack's graph changed: read it anew.
    if (file) {
      graph = null;
      loading = file.arrayBuffer().then((b) => readGraph(b));
    }
    if (!graph) {
      if (!loading) throw new Error("no graph file");
      graph = await loading;
    }
    const t0 = performance.now();
    if (at) {
      (self as unknown as Worker).postMessage({ id, name: trailAt(graph, at.point, at.accM, edgeCoords, at.previous), ms: Math.round(performance.now() - t0) });
      return;
    }
    if (leg) {
      const r = routeBetween(graph, { lon: leg.from[0], lat: leg.from[1] }, { lon: leg.to[0], lat: leg.to[1] }, leg.maxM);
      (self as unknown as Worker).postMessage({ id, leg: r ? { coords: Array.from(r.coords), distanceM: r.distanceM } : null, ms: Math.round(performance.now() - t0) });
      return;
    }
    const junctions = line ? findJunctions(graph, line, edgeCoords) : [];
    (self as unknown as Worker).postMessage({ id, junctions, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    loading = null;
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
