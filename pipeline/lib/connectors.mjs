// Road connectors for the trail graph (job 2.4, pre-approved by the overseer 2026-11-28): where a
// trail ends at a road and another trail piece starts across or along it, the short stretch of
// low-traffic road between them joins the graph, flagged, so routes can cross it and trails
// still win ties (the router charges connectors 1.5 times their length).
//
// Roads allowed: residential, unclassified, service (not driveways or drive-throughs),
// living_street, pedestrian; primary, secondary and tertiary only with foot=yes or designated or
// a sidewalk tag; never motorway or trunk; never foot=no or private, or access=no or private
// without a foot override. Only the road stretches on a shortest road path of at most MAX_M
// between two different trail pieces are kept, so city grids stay out.
import { haversine, readWays } from "./osm.mjs";

const MAX_M = 800; // longest road walk joining two trail pieces
const ATTACH_M = 30; // a trail end this close to a road node joins it
const NEAR_M = 600; // roads considered: within this of a trail end
const LOW = new Set(["residential", "unclassified", "service", "living_street", "pedestrian"]);
const BIG = new Set(["primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link"]);
const NO = new Set(["no", "private"]);
const FOOT_OPEN = new Set(["yes", "designated", "permissive", "official", "destination"]);
const SIDEWALK = new Set(["both", "left", "right", "yes", "separate"]);

export function connectorRoad(t) {
  if (NO.has(t.foot)) return false;
  if (NO.has(t.access) && !FOOT_OPEN.has(t.foot)) return false;
  if (t.area === "yes") return false;
  if (LOW.has(t.highway)) return !(t.highway === "service" && (t.service === "driveway" || t.service === "drive-through"));
  if (BIG.has(t.highway)) return FOOT_OPEN.has(t.foot) || SIDEWALK.has(t.sidewalk) || SIDEWALK.has(t["sidewalk:both"]) || SIDEWALK.has(t["sidewalk:left"]) || SIDEWALK.has(t["sidewalk:right"]);
  return false;
}

// Sort node ids (with a parallel value) and look them up by binary search.
function sortedIndex(ids, values) {
  const order = Uint32Array.from({ length: ids.length }, (_, i) => i);
  order.sort((a, b) => ids[a] - ids[b]);
  const sid = new Float64Array(ids.length);
  const sval = new Int32Array(ids.length);
  for (let i = 0; i < order.length; i++) {
    sid[i] = ids[order[i]];
    sval[i] = values[order[i]];
  }
  const find = (id) => {
    let lo = 0, hi = sid.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sid[mid] < id) lo = mid + 1;
      else if (sid[mid] > id) hi = mid - 1;
      else return mid;
    }
    return -1;
  };
  return { sid, sval, find };
}

class Heap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const { k, v } = this;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const { k, v } = this;
    const top = v[0];
    const lk = k.pop();
    const lv = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

// chosen: the trail ways going into the graph ({ id, tags, ids, coords }). Returns pseudo-ways in
// the same shape (tags.connector = "road" or "link") and counts.
export async function roadConnectors(chosen, roadsPbf) {
  const t0 = performance.now();
  // Trail pieces: ways joined through shared nodes (union-find over a sorted node list).
  let total = 0;
  for (const w of chosen) total += w.ids.length;
  const nodeIds = new Float64Array(total);
  const nodeWay = new Int32Array(total);
  let k = 0;
  chosen.forEach((w, wi) => {
    for (let i = 0; i < w.ids.length; i++) {
      nodeIds[k] = w.ids[i];
      nodeWay[k++] = wi;
    }
  });
  const trailNodes = sortedIndex(nodeIds, nodeWay);
  const parent = Int32Array.from({ length: chosen.length }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const { sid, sval } = trailNodes;
  for (let i = 1; i < sid.length; i++) if (sid[i] === sid[i - 1]) parent[find(sval[i])] = find(sval[i - 1]);
  const pieceOf = (wi) => find(wi);

  // Trail ends: a way's end node no other way (and not the way itself) shares.
  const ends = [];
  const CELL = 0.005;
  const endCells = new Map();
  chosen.forEach((w, wi) => {
    for (const at of [0, w.ids.length - 1]) {
      const id = w.ids[at];
      let i = trailNodes.find(id);
      while (i > 0 && sid[i - 1] === id) i--;
      let n = 0;
      for (let j = i; j < sid.length && sid[j] === id; j++) n++;
      if (n !== 1) continue;
      const e = { id, lon: w.coords[2 * at], lat: w.coords[2 * at + 1], piece: pieceOf(wi) };
      ends.push(e);
      const key = `${Math.floor(e.lon / CELL)}/${Math.floor(e.lat / CELL)}`;
      if (!endCells.has(key)) endCells.set(key, []);
      endCells.get(key).push(e);
    }
  });
  const reach = Math.ceil(NEAR_M / (CELL * 85000));
  const nearEnd = (lon, lat) => {
    const cx = Math.floor(lon / CELL), cy = Math.floor(lat / CELL);
    for (let dx = -reach; dx <= reach; dx++) for (let dy = -reach; dy <= reach; dy++) if (endCells.has(`${cx + dx}/${cy + dy}`)) return true;
    return false;
  };

  // Candidate roads: allowed classes with a node near a trail end.
  const roads = await readWays(roadsPbf, (t, coords) => {
    if (!connectorRoad(t)) return false;
    for (let i = 0; i < coords.length; i += 2) if (nearEnd(coords[i], coords[i + 1])) return true;
    return false;
  });
  const roadList = [...roads.values()];

  // Road graph: nodes by id, edges between consecutive nodes.
  let rTotal = 0;
  for (const r of roadList) rTotal += r.ids.length;
  const rIds = new Float64Array(rTotal);
  k = 0;
  for (const r of roadList) for (let i = 0; i < r.ids.length; i++) rIds[k++] = r.ids[i];
  const sorted = Float64Array.from(rIds).sort();
  const uniq = [];
  for (let i = 0; i < sorted.length; i++) if (i === 0 || sorted[i] !== sorted[i - 1]) uniq.push(sorted[i]);
  const nodeIndex = Float64Array.from(uniq);
  const idx = (id) => {
    let lo = 0, hi = nodeIndex.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (nodeIndex[mid] < id) lo = mid + 1;
      else if (nodeIndex[mid] > id) hi = mid - 1;
      else return mid;
    }
    return -1;
  };
  const N = nodeIndex.length;
  const lon = new Float64Array(N), lat = new Float64Array(N);
  const eFrom = [], eTo = [], eLen = [], eRoad = [], eSeg = [];
  roadList.forEach((r, ri) => {
    for (let i = 0; i < r.ids.length; i++) {
      const a = idx(r.ids[i]);
      lon[a] = r.coords[2 * i];
      lat[a] = r.coords[2 * i + 1];
      if (i > 0) {
        eFrom.push(idx(r.ids[i - 1]));
        eTo.push(a);
        eLen.push(haversine(r.coords[2 * i - 2], r.coords[2 * i - 1], r.coords[2 * i], r.coords[2 * i + 1]));
        eRoad.push(ri);
        eSeg.push(i - 1);
      }
    }
  });
  const E = eFrom.length;
  const deg = new Uint32Array(N + 1);
  for (let e = 0; e < E; e++) {
    deg[eFrom[e] + 1]++;
    deg[eTo[e] + 1]++;
  }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const adj = new Uint32Array(deg[N]);
  const fill = deg.slice(0, N);
  for (let e = 0; e < E; e++) {
    adj[fill[eFrom[e]]++] = e;
    adj[fill[eTo[e]]++] = e;
  }

  // Attachments: road nodes that are trail nodes, and road nodes within ATTACH_M of a trail end.
  const piece = new Int32Array(N).fill(-1);
  const link = new Map(); // road node -> trail end joined by proximity
  for (let i = 0; i < N; i++) {
    const t = trailNodes.find(nodeIndex[i]);
    if (t >= 0) piece[i] = pieceOf(sval[t]);
  }
  const RCELL = 0.001;
  const roadCells = new Map();
  for (let i = 0; i < N; i++) {
    const key = `${Math.floor(lon[i] / RCELL)}/${Math.floor(lat[i] / RCELL)}`;
    if (!roadCells.has(key)) roadCells.set(key, []);
    roadCells.get(key).push(i);
  }
  for (const e of ends) {
    const cx = Math.floor(e.lon / RCELL), cy = Math.floor(e.lat / RCELL);
    let best = null;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of roadCells.get(`${cx + dx}/${cy + dy}`) ?? []) {
        const d = haversine(e.lon, e.lat, lon[i], lat[i]);
        if (d <= ATTACH_M && (!best || d < best.d)) best = { i, d };
      }
    }
    if (best && piece[best.i] < 0) {
      piece[best.i] = e.piece;
      link.set(best.i, e);
    }
  }

  // One search from every attached road node at once; where two pieces' searches meet within
  // MAX_M, the cheapest meeting per pair of pieces becomes a connector.
  const dist = new Float64Array(N).fill(Infinity);
  const label = new Int32Array(N).fill(-1);
  const prevEdge = new Int32Array(N).fill(-1);
  const heap = new Heap();
  let attached = 0;
  for (let i = 0; i < N; i++) {
    if (piece[i] >= 0) {
      dist[i] = 0;
      label[i] = piece[i];
      heap.push(0, i);
      attached++;
    }
  }
  const bridges = new Map();
  const done = new Uint8Array(N);
  while (heap.size) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    for (let j = deg[u]; j < deg[u + 1]; j++) {
      const e = adj[j];
      const v = eFrom[e] === u ? eTo[e] : eFrom[e];
      const nd = dist[u] + eLen[e];
      if (label[v] >= 0 && label[v] !== label[u]) {
        const total = nd + dist[v];
        if (total <= MAX_M) {
          const a = Math.min(label[u], label[v]), b = Math.max(label[u], label[v]);
          const key = `${a}/${b}`;
          if (!bridges.has(key) || total < bridges.get(key).total) bridges.set(key, { u, v, e, total });
        }
      }
      if (nd < dist[v] && nd <= MAX_M) {
        dist[v] = nd;
        label[v] = label[u];
        prevEdge[v] = e;
        heap.push(nd, v);
      }
    }
  }

  // The road segments on each bridge, and links from trail ends to the road.
  const segs = new Map(); // road index -> Set of segment indexes
  const links = new Set();
  const walkBack = (n) => {
    while (prevEdge[n] >= 0) {
      const e = prevEdge[n];
      if (!segs.has(eRoad[e])) segs.set(eRoad[e], new Set());
      segs.get(eRoad[e]).add(eSeg[e]);
      n = eFrom[e] === n ? eTo[e] : eFrom[e];
    }
    if (link.has(n)) links.add(n);
  };
  for (const b of bridges.values()) {
    if (!segs.has(eRoad[b.e])) segs.set(eRoad[b.e], new Set());
    segs.get(eRoad[b.e]).add(eSeg[b.e]);
    walkBack(b.u);
    walkBack(b.v);
  }
  const out = [];
  let metres = 0;
  for (const [ri, set] of segs) {
    const r = roadList[ri];
    const list = [...set].sort((a, b) => a - b);
    let runStart = list[0];
    for (let i = 1; i <= list.length; i++) {
      if (i < list.length && list[i] === list[i - 1] + 1) continue;
      const from = runStart, to = list[i - 1] + 1; // node indexes in the road
      const ids = r.ids.slice(from, to + 1);
      const coords = r.coords.slice(2 * from, 2 * to + 2);
      for (let j = 2; j < coords.length; j += 2) metres += haversine(coords[j - 2], coords[j - 1], coords[j], coords[j + 1]);
      out.push({ id: r.id, tags: { ...r.tags, connector: "road" }, ids, coords });
      if (i < list.length) runStart = list[i];
    }
  }
  for (const n of links) {
    const e = link.get(n);
    out.push({ id: 0, tags: { highway: "footway", connector: "link" }, ids: Float64Array.from([e.id, nodeIndex[n]]), coords: Float64Array.from([e.lon, e.lat, lon[n], lat[n]]) });
  }
  return {
    ways: out,
    stats: { trailEnds: ends.length, roads: roadList.length, roadNodes: N, attached, bridges: bridges.size, pieces: out.length, links: links.size, km: Math.round(metres / 100) / 10, seconds: (performance.now() - t0) / 1000 },
  };
}
