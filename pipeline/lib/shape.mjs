// Hike shape and direction (job 2.3). A hike's ways are split at the hike's own junctions into
// segments; the segments form a small graph, and its shape is read from that graph:
//   no cycle, a simple path      out-and-back (point-to-point when the route says roundtrip=no)
//   no cycle, branching          out-and-back over every branch
//   a cycle, tails under 5%      loop
//   a cycle with longer tails    lollipop
// The walk is the hike as drawn for the trail page: from the start, along a path, round a loop,
// or up the stick and round the loop of a lollipop. The start is the end nearer an OSM trailhead
// (else parking) within 500 m, else the lower end.
import { haversine } from "./osm.mjs";

export const ACCESS_M = 500;
const TAIL_SHARE = 0.05;
const LOOP_M = 50;
// A line whose ends meet through other trails within 10% of its length (and 1 km) is a loop.
const CLOSE_SHARE = 0.1;
const CLOSE_MAX_M = 1000;

function totalLength(c) {
  let m = 0;
  for (let i = 2; i < c.length; i += 2) m += haversine(c[i - 2], c[i - 1], c[i], c[i + 1]);
  return m;
}
const MAIN_SHARE = 0.9;

// Split the hike's ways at nodes the hike meets more than once. Segment: { a, b, coords, m }
// with a and b node ids and coords a flat [lon, lat, ...] array from a to b.
export function segmentsOf(wayList) {
  const count = new Map();
  for (const w of wayList) for (const id of w.ids) count.set(id, (count.get(id) ?? 0) + 1);
  const segs = [];
  for (const w of wayList) {
    if (w.ids.length < 2) continue;
    let start = 0;
    let coords = [w.coords[0], w.coords[1]];
    let m = 0;
    for (let i = 1; i < w.ids.length; i++) {
      if (w.ids[i] === w.ids[i - 1]) continue;
      coords.push(w.coords[2 * i], w.coords[2 * i + 1]);
      m += haversine(w.coords[2 * i - 2], w.coords[2 * i - 1], w.coords[2 * i], w.coords[2 * i + 1]);
      if (i === w.ids.length - 1 || count.get(w.ids[i]) > 1) {
        segs.push({ a: w.ids[start], b: w.ids[i], coords, m });
        start = i;
        coords = [w.coords[2 * i], w.coords[2 * i + 1]];
        m = 0;
      }
    }
  }
  return segs;
}

// Components, degrees and the 2-core (what is left after peeling dead ends) of the segments.
function analyse(segs) {
  const deg = new Map();
  const at = new Map(); // node -> segment indexes
  segs.forEach((s, i) => {
    for (const n of [s.a, s.b]) {
      deg.set(n, (deg.get(n) ?? 0) + 1);
      if (!at.has(n)) at.set(n, []);
      at.get(n).push(i);
    }
  });
  // Components by segment.
  const comp = new Int32Array(segs.length).fill(-1);
  const comps = [];
  for (let i = 0; i < segs.length; i++) {
    if (comp[i] >= 0) continue;
    const c = comps.length;
    const list = [];
    const stack = [i];
    comp[i] = c;
    while (stack.length) {
      const j = stack.pop();
      list.push(j);
      for (const n of [segs[j].a, segs[j].b]) for (const k of at.get(n)) if (comp[k] < 0) { comp[k] = c; stack.push(k); }
    }
    comps.push({ segs: list, m: list.reduce((acc, j) => acc + segs[j].m, 0) });
  }
  // Peel degree-1 nodes: the segments removed are tails, the rest is the 2-core.
  const d = new Map(deg);
  const tail = new Uint8Array(segs.length);
  const queue = [...d].filter(([, v]) => v === 1).map(([n]) => n);
  while (queue.length) {
    const n = queue.pop();
    if (d.get(n) !== 1) continue;
    const j = at.get(n).find((k) => !tail[k]);
    if (j === undefined) continue;
    tail[j] = 1;
    d.set(n, 0);
    const other = segs[j].a === n ? segs[j].b : segs[j].a;
    d.set(other, d.get(other) - (other === n ? 0 : 1));
    if (d.get(other) === 1) queue.push(other);
  }
  return { deg, at, comps, comp, tail };
}

// Walk a chain of segments from node `from`, following unused segments in `allowed` through
// nodes of degree 2 (within `allowed`). Returns { coords, nodes: [..], used: [...] }.
function chain(segs, at, allowed, from, stopAt = null) {
  const used = new Set();
  const coords = [];
  let node = from;
  for (;;) {
    const next = (at.get(node) ?? []).find((k) => allowed.has(k) && !used.has(k));
    if (next === undefined) break;
    used.add(next);
    const s = segs[next];
    const forward = s.a === node;
    const c = forward ? s.coords : reverse(s.coords);
    for (let i = coords.length ? 2 : 0; i < c.length; i++) coords.push(c[i]);
    node = forward ? s.b : s.a;
    if (node === from || node === stopAt) break;
  }
  return { coords, end: node, used };
}

export function reverse(c) {
  const out = new Array(c.length);
  for (let i = 0; i < c.length; i += 2) {
    out[c.length - 2 - i] = c[i];
    out[c.length - 1 - i] = c[i + 1];
  }
  return out;
}

// Rotate a closed line (first point equals last) to start at point index k.
function rotate(c, k) {
  if (k === 0) return c;
  const open = c.slice(0, -2);
  const out = [...open.slice(2 * k), ...open.slice(0, 2 * k)];
  out.push(out[0], out[1]);
  return out;
}

// access(lon, lat) -> { kind: "trailhead" | "parking", m } or null within ACCESS_M.
// elevation(lon, lat) -> metres or null. Both supplied by the caller.
// Returns { shape, walk: [flat coords...] (one or more pieces), tails: [flat coords] (the stick of
// a lollipop, walked twice), coreM, tailM, totalM, simple (walk follows the topology), and for a
// walk that does not follow it, tail (1 for each segment on a dead end, 0 on a closed part) }.
export function shapeOf(segs, { access, elevation, roundtrip, close, route = false, roadAt = () => false }) {
  const { deg, at, comps, tail } = analyse(segs);
  const totalM = comps.reduce((a, c) => a + c.m, 0);
  comps.sort((x, y) => y.m - x.m);
  const main = comps[0];
  const mainSet = new Set(main.segs);
  const core = main.segs.filter((j) => !tail[j]);
  const tails = main.segs.filter((j) => tail[j]);
  const coreM = core.reduce((a, j) => a + segs[j].m, 0);
  const tailM = tails.reduce((a, j) => a + segs[j].m, 0);
  const pick = (points, ends = true) => {
    // Best start among candidate points: a trailhead within 500 m, else parking, else none. Among
    // the ends of a line with equal rank, the lower end (both ends at trailheads: start low).
    // Round a loop, the point nearest the trailhead or parking, else the lowest point.
    let best = null;
    for (const [i, lon, lat] of points) {
      const a = access(lon, lat);
      const rank = a ? (a.kind === "trailhead" ? 0 : 1) : 2;
      const e = elevation(lon, lat) ?? Infinity;
      const key = [rank, ends || !a ? e : a.m];
      if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && key[1] < best.key[1])) best = { i, key };
    }
    return best?.i;
  };
  const nodePoint = (n) => {
    const s = segs[at.get(n)[0]];
    return s.a === n ? [s.coords[0], s.coords[1]] : [s.coords.at(-2), s.coords.at(-1)];
  };
  const mainOnly = main.m >= MAIN_SHARE * totalM;
  const fallback = (shape) => {
    // Pieces as drawn, each turned to start at its better end, the main piece first.
    const pieces = [];
    for (const c of comps) {
      const ends = new Map();
      for (const j of c.segs) for (const n of [segs[j].a, segs[j].b]) if (deg.get(n) === 1) ends.set(n, true);
      const set = new Set(c.segs);
      const startNodes = [...ends.keys()];
      const from = startNodes.length ? startNodes[pick(startNodes.map((n, i) => [i, ...nodePoint(n)]))] : segs[c.segs[0]].a;
      // Depth-first along the component, each segment once, joined where they touch.
      let rest = new Set(set);
      let node = from;
      while (rest.size) {
        const r = chain(segs, at, rest, node);
        if (!r.used.size) {
          node = segs[rest.values().next().value].a;
          continue;
        }
        pieces.push(r.coords);
        for (const k of r.used) rest.delete(k);
        node = r.end;
      }
    }
    return { shape, walk: pieces, tails: [], coreM, tailM, totalM, simple: false, tail };
  };

  if (!mainOnly) return fallback(core.length ? "loop" : "out-and-back");

  if (!core.length) {
    const ends = main.segs.flatMap((j) => [segs[j].a, segs[j].b]).filter((n, i, a) => deg.get(n) === 1 && a.indexOf(n) === i);
    const branching = main.segs.some((j) => deg.get(segs[j].a) > 2 || deg.get(segs[j].b) > 2);
    if (branching || ends.length !== 2) return fallback("out-and-back");
    const start = ends[pick(ends.map((n, i) => [i, ...nodePoint(n)]))];
    const walk = chain(segs, at, mainSet, start).coords;
    // Ends within 50 m that OSM does not join (both at one parking lot, say) walk as a loop.
    if (haversine(walk[0], walk[1], walk.at(-2), walk.at(-1)) <= LOOP_M) return { shape: "loop", walk: [walk], tails: [], coreM, tailM, totalM, simple: true };
    // Ends joined by other trails over a short path (a loop closed by a differently named trail)
    // walk as a loop through that path: close(fromLon, fromLat, toLon, toLat, maxM) -> coords.
    const limit = Math.min(CLOSE_SHARE * main.m, CLOSE_MAX_M);
    const link = roundtrip !== "no" && close ? close(walk.at(-2), walk.at(-1), walk[0], walk[1], limit) : null;
    if (link) return { shape: "loop", walk: [[...walk, ...link.slice(2)]], tails: [], coreM, tailM, totalM, simple: true, linkM: totalLength(link) };
    // A route relation whose two ends, at least 1 km apart, each reach a trailhead, parking or a
    // road is a through route, walked one way: the Bumpass Hell Trail relation runs on from the
    // basin to the road at the Kings Creek picnic area. OSM's roundtrip=yes keeps it out-and-back.
    const endsApart = haversine(walk[0], walk[1], walk.at(-2), walk.at(-1));
    const reaches = (x, y) => !!access(x, y) || roadAt(x, y);
    const through = route && roundtrip !== "yes" && endsApart >= 1000 && reaches(walk[0], walk[1]) && reaches(walk.at(-2), walk.at(-1));
    return { shape: roundtrip === "no" || through ? "point-to-point" : "out-and-back", walk: [walk], tails: [], coreM, tailM, totalM, simple: true, through: !!through && roundtrip !== "no" };
  }

  const coreSet = new Set(core);
  const simpleCycle = core.every((j) => [segs[j].a, segs[j].b].every((n) => (at.get(n) ?? []).filter((k) => coreSet.has(k)).length === 2 || segs[j].a === segs[j].b));
  if (tailM <= TAIL_SHARE * main.m) {
    if (!simpleCycle) return fallback("loop");
    const ring = chain(segs, at, coreSet, segs[core[0]].a).coords;
    const points = [];
    for (let i = 0; i < ring.length / 2 - 1; i++) points.push([i, ring[2 * i], ring[2 * i + 1]]);
    const k = pick(points, false) ?? 0;
    return { shape: "loop", walk: [rotate(ring, k)], tails: [], coreM, tailM, totalM, simple: true };
  }

  // Lollipop: one stick from a dead end to the loop.
  const leaves = [...new Set(tails.flatMap((j) => [segs[j].a, segs[j].b]))].filter((n) => deg.get(n) === 1);
  if (!simpleCycle || leaves.length !== 1) return fallback("lollipop");
  const tailSet = new Set(tails);
  const stick = chain(segs, at, tailSet, leaves[0]);
  const ring = chain(segs, at, coreSet, stick.end).coords;
  const walk = [...stick.coords, ...ring.slice(2)];
  return { shape: "lollipop", walk: [walk], tails: [stick.coords], coreM, tailM, totalM, simple: true };
}
