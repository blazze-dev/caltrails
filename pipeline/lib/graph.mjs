// The trail graph pack file (job 2.2): reader, nearest-edge lookup and router. Plain ES module
// with no Node imports, so the app can run the same code on the phone (Phase 6 route builder).
//
// File layout, little endian:
//   bytes 0-3   "SBG1"
//   bytes 4-7   uint32 H, length of the JSON header
//   bytes 8..   H bytes of UTF-8 JSON: { version, region, built, box, vertices, edges, names,
//               kinds, sections: { name: [byteOffset, byteLength] } }
//   sections, each starting on an 8-byte boundary:
//     vertexLon, vertexLat  Int32 x V   microdegrees (1e-6 degree, about 0.1 m)
//     edgeFrom, edgeTo      Uint32 x E  vertex indexes
//     edgeLength            Float32 x E metres, measured on the full OSM geometry
//     edgeWay               Uint32 x E  OSM way id
//     edgeName              Uint32 x E  index into header.names (0 is the empty name)
//     edgeGeom              Uint32 x (E + 1) byte offsets into `geometry`; edge e spans
//                           geometry[edgeGeom[e] .. edgeGeom[e + 1])
//     edgeUp, edgeDown      Uint16 x E  decimetres of climb and descent from `from` to `to`,
//                           from the terrain pack sampled every 10 m, 3 m threshold
//     edgeKind              Uint8 x E   bits 0-2 highway (header.kinds; 6 a road on a hiking route,
//                           7 a road connector between trail pieces), bit 3 informal=yes,
//                           bits 4-6 sac_scale (0 unknown, 1 hiking ... 6 difficult_alpine)
//     geometry              the points between an edge's two vertexes (simplified to 2 m), each
//                           as two zigzag varints: microdegree deltas of lon then lat from the
//                           previous point, starting from the edge's `from` vertex
// Every edge can be walked both ways. Ways tagged foot=no or private, or access=no or private
// without a foot=yes style override, are not in the file.

const MAGIC = 0x31474253; // "SBG1" read as a little-endian uint32
const R = 6371008.8;
const RAD = Math.PI / 180;

export function haversine(lon1, lat1, lon2, lat2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Open a graph from an ArrayBuffer holding the whole file.
export function readGraph(buffer) {
  const dv = new DataView(buffer);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("not a CalTrails graph file (SBG1)");
  const headerLength = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, headerLength)));
  const sec = (name, Type) => {
    const [offset, length] = header.sections[name];
    return new Type(buffer, offset, length / Type.BYTES_PER_ELEMENT);
  };
  const g = {
    header,
    V: header.vertices,
    E: header.edges,
    names: header.names,
    vertexLon: sec("vertexLon", Int32Array),
    vertexLat: sec("vertexLat", Int32Array),
    edgeFrom: sec("edgeFrom", Uint32Array),
    edgeTo: sec("edgeTo", Uint32Array),
    edgeLength: sec("edgeLength", Float32Array),
    edgeWay: sec("edgeWay", Uint32Array),
    edgeName: sec("edgeName", Uint32Array),
    edgeGeom: sec("edgeGeom", Uint32Array),
    edgeUp: sec("edgeUp", Uint16Array),
    edgeDown: sec("edgeDown", Uint16Array),
    edgeKind: sec("edgeKind", Uint8Array),
    geometry: sec("geometry", Uint8Array),
  };
  // Adjacency (compressed rows): the edges at each vertex.
  const degree = new Uint32Array(g.V + 1);
  for (let e = 0; e < g.E; e++) {
    degree[g.edgeFrom[e] + 1]++;
    if (g.edgeTo[e] !== g.edgeFrom[e]) degree[g.edgeTo[e] + 1]++;
  }
  for (let v = 0; v < g.V; v++) degree[v + 1] += degree[v];
  const adj = new Uint32Array(degree[g.V]);
  const fill = degree.slice(0, g.V);
  for (let e = 0; e < g.E; e++) {
    adj[fill[g.edgeFrom[e]]++] = e;
    if (g.edgeTo[e] !== g.edgeFrom[e]) adj[fill[g.edgeTo[e]]++] = e;
  }
  g.adjStart = degree;
  g.adj = adj;
  g.grid = null; // built on the first nearest() call
  return g;
}

// An edge's full drawn line from its `from` vertex to its `to` vertex, as flat [lon, lat, ...].
export function edgeCoords(g, e) {
  const out = [];
  let lon = g.vertexLon[g.edgeFrom[e]];
  let lat = g.vertexLat[g.edgeFrom[e]];
  out.push(lon / 1e6, lat / 1e6);
  const bytes = g.geometry;
  let p = g.edgeGeom[e];
  const end = g.edgeGeom[e + 1];
  const varint = () => {
    let result = 0;
    let shift = 0;
    let b;
    do {
      b = bytes[p++];
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return result % 2 === 1 ? -(result + 1) / 2 : result / 2;
  };
  while (p < end) {
    lon += varint();
    lat += varint();
    out.push(lon / 1e6, lat / 1e6);
  }
  out.push(g.vertexLon[g.edgeTo[e]] / 1e6, g.vertexLat[g.edgeTo[e]] / 1e6);
  return out;
}

const CELL = 0.01; // degrees, about 1 km

function buildGrid(g) {
  const [w, s, e, n] = g.header.box;
  const cols = Math.ceil((e - w) / CELL) + 1;
  const rows = Math.ceil((n - s) / CELL) + 1;
  const cellOf = (lon, lat) => Math.min(rows - 1, Math.max(0, Math.floor((lat - s) / CELL))) * cols + Math.min(cols - 1, Math.max(0, Math.floor((lon - w) / CELL)));
  // Two passes over edge bounding boxes: count, then fill.
  const boxes = new Float64Array(g.E * 4);
  const counts = new Uint32Array(cols * rows + 1);
  for (let ed = 0; ed < g.E; ed++) {
    const c = edgeCoords(g, ed);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < c.length; i += 2) {
      if (c[i] < x0) x0 = c[i];
      if (c[i] > x1) x1 = c[i];
      if (c[i + 1] < y0) y0 = c[i + 1];
      if (c[i + 1] > y1) y1 = c[i + 1];
    }
    boxes.set([x0, y0, x1, y1], ed * 4);
    const a = cellOf(x0, y0), b = cellOf(x1, y1);
    for (let r = Math.floor(a / cols); r <= Math.floor(b / cols); r++) for (let k = a % cols; k <= b % cols; k++) counts[r * cols + k + 1]++;
  }
  for (let i = 0; i < cols * rows; i++) counts[i + 1] += counts[i];
  const items = new Uint32Array(counts[cols * rows]);
  const fill = counts.slice(0, cols * rows);
  for (let ed = 0; ed < g.E; ed++) {
    const a = cellOf(boxes[ed * 4], boxes[ed * 4 + 1]), b = cellOf(boxes[ed * 4 + 2], boxes[ed * 4 + 3]);
    for (let r = Math.floor(a / cols); r <= Math.floor(b / cols); r++) for (let k = a % cols; k <= b % cols; k++) items[fill[r * cols + k]++] = ed;
  }
  g.grid = { cols, rows, cellOf, start: counts, items };
}

// Connected components: trails that meet a road end there, since roads are not in the graph,
// so the graph falls into pieces. comp[v] is a vertex's piece, km[c] the trail length in it.
export function components(g) {
  if (g.comp) return g.comp;
  const comp = new Int32Array(g.V).fill(-1);
  const km = [];
  const stack = new Uint32Array(g.V);
  for (let s = 0; s < g.V; s++) {
    if (comp[s] >= 0) continue;
    const c = km.length;
    km.push(0);
    let top = 0;
    stack[top++] = s;
    comp[s] = c;
    while (top) {
      const u = stack[--top];
      for (let i = g.adjStart[u]; i < g.adjStart[u + 1]; i++) {
        const e = g.adj[i];
        const v = g.edgeFrom[e] === u ? g.edgeTo[e] : g.edgeFrom[e];
        if (comp[v] < 0) {
          comp[v] = c;
          stack[top++] = v;
        }
      }
    }
  }
  for (let e = 0; e < g.E; e++) km[comp[g.edgeFrom[e]]] += g.edgeLength[e] / 1000;
  g.comp = { of: comp, km: Float64Array.from(km) };
  return g.comp;
}

// The nearest point on each connected piece within `maxM` metres of (lon, lat), nearest first.
// Each: { edge, along (metres from the edge's `from` vertex), distanceM, lon, lat, comp }.
export function snaps(g, lon, lat, maxM = 500) {
  if (!g.grid) buildGrid(g);
  const { of } = components(g);
  const { cols, rows, start, items } = g.grid;
  const [w, s] = g.header.box;
  const kx = 111320 * Math.cos(lat * RAD);
  const ky = 110540;
  const reach = Math.ceil(maxM / (CELL * Math.min(kx, ky))) + 1;
  const cx = Math.floor((lon - w) / CELL);
  const cy = Math.floor((lat - s) / CELL);
  const seen = new Set();
  const best = new Map(); // component -> snap
  for (let r = Math.max(0, cy - reach); r <= Math.min(rows - 1, cy + reach); r++) {
    for (let k = Math.max(0, cx - reach); k <= Math.min(cols - 1, cx + reach); k++) {
      const cell = r * cols + k;
      for (let i = start[cell]; i < start[cell + 1]; i++) {
        const ed = items[i];
        if (seen.has(ed)) continue;
        seen.add(ed);
        const comp = of[g.edgeFrom[ed]];
        const c = edgeCoords(g, ed);
        let walked = 0;
        let drawn = 0;
        for (let j = 2; j < c.length; j += 2) drawn += haversine(c[j - 2], c[j - 1], c[j], c[j + 1]);
        for (let j = 2; j < c.length; j += 2) {
          const ax = (c[j - 2] - lon) * kx, ay = (c[j - 1] - lat) * ky;
          const bx = (c[j] - lon) * kx, by = (c[j + 1] - lat) * ky;
          const dx = bx - ax, dy = by - ay;
          const len2 = dx * dx + dy * dy;
          const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
          const d = Math.hypot(ax + t * dx, ay + t * dy);
          const seg = haversine(c[j - 2], c[j - 1], c[j], c[j + 1]);
          const prev = best.get(comp);
          if (d <= maxM && (!prev || d < prev.distanceM)) {
            // `along` is scaled from the drawn (simplified) line to the edge's measured length.
            const scale = drawn > 0 ? g.edgeLength[ed] / drawn : 1;
            best.set(comp, {
              edge: ed,
              along: (walked + t * seg) * scale,
              distanceM: d,
              lon: c[j - 2] + t * (c[j] - c[j - 2]),
              lat: c[j - 1] + t * (c[j + 1] - c[j - 1]),
              comp,
            });
          }
          walked += seg;
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => a.distanceM - b.distanceM);
}

// The nearest point on any edge within `maxM` metres of (lon, lat), or null.
export function nearest(g, lon, lat, maxM = 500) {
  return snaps(g, lon, lat, maxM)[0] ?? null;
}

// Route between two places given as coordinates. Each end snaps onto a piece of the graph both
// ends share, choosing the pair with the least total snap distance, so a stray fragment next
// to a trailhead (a parking-lot path) does not strand the route. Returns route()'s result plus
// { from, to } snaps, or null when no shared piece lies within `maxM` of both ends.
export function routeBetween(g, a, b, maxM = 500) {
  const sa = snaps(g, a.lon, a.lat, maxM);
  const sb = new Map(snaps(g, b.lon, b.lat, maxM).map((s) => [s.comp, s]));
  let pick = null;
  for (const x of sa) {
    const y = sb.get(x.comp);
    if (y && (!pick || x.distanceM + y.distanceM < pick[0].distanceM + pick[1].distanceM)) pick = [x, y];
  }
  if (!pick) return null;
  const r = route(g, pick[0], pick[1]);
  return r && { ...r, from: pick[0], to: pick[1] };
}

// The part of an edge's line between two distances from its `from` vertex (measured lengths),
// in the order given, so a > b walks the edge backwards.
function subline(g, e, a, b) {
  const c = edgeCoords(g, e);
  let drawn = 0;
  const cum = [0];
  for (let j = 2; j < c.length; j += 2) cum.push((drawn += haversine(c[j - 2], c[j - 1], c[j], c[j + 1])));
  const scale = g.edgeLength[e] > 0 ? drawn / g.edgeLength[e] : 1;
  const at = (m) => {
    const d = Math.max(0, Math.min(drawn, m * scale));
    let j = 1;
    while (j < cum.length - 1 && cum[j] < d) j++;
    const t = cum[j] > cum[j - 1] ? (d - cum[j - 1]) / (cum[j] - cum[j - 1]) : 0;
    return [j, c[2 * (j - 1)] + t * (c[2 * j] - c[2 * (j - 1)]), c[2 * (j - 1) + 1] + t * (c[2 * j + 1] - c[2 * (j - 1) + 1])];
  };
  const [ja, xa, ya] = at(Math.min(a, b));
  const [jb, xb, yb] = at(Math.max(a, b));
  const out = [xa, ya];
  for (let j = ja; j < jb; j++) out.push(c[2 * j], c[2 * j + 1]);
  out.push(xb, yb);
  if (a > b) {
    const rev = [];
    for (let i = out.length - 2; i >= 0; i -= 2) rev.push(out[i], out[i + 1]);
    return rev;
  }
  return out;
}

// Binary min-heap of (key, value) on typed arrays.
class Heap {
  constructor() {
    this.keys = new Float64Array(1024);
    this.vals = new Uint32Array(1024);
    this.size = 0;
  }
  push(k, v) {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      const vals = new Uint32Array(this.size * 2);
      vals.set(this.vals);
      this.keys = keys;
      this.vals = vals;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= k) break;
      this.keys[i] = this.keys[p];
      this.vals[i] = this.vals[p];
      i = p;
    }
    this.keys[i] = k;
    this.vals[i] = v;
  }
  pop() {
    const top = this.vals[0];
    const k = this.keys[--this.size];
    const v = this.vals[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.keys[c + 1] < this.keys[c]) c++;
      if (this.keys[c] >= k) break;
      this.keys[i] = this.keys[c];
      this.vals[i] = this.vals[c];
      i = c;
    }
    this.keys[i] = k;
    this.vals[i] = v;
    return top;
  }
}

// Shortest path along trails between two snapped points (from nearest()). A* on measured length
// with a straight-line heuristic. Returns { coords, distanceM, lengthM, upM, downM, edges } or
// null when the two points are not connected, or (with maxM) when every path costs more than maxM.
// weight(e), when given, multiplies an edge's length into its cost and must be 1 or more (so the
// heuristic stays a lower bound); distanceM is then the cost and lengthM the metres walked.
export function route(g, from, to, maxM = Infinity, weight = null) {
  const f = weight ?? (() => 1);
  const S = g.V;
  const T = g.V + 1;
  const dist = new Float64Array(g.V + 2).fill(Infinity);
  const viaEdge = new Int32Array(g.V + 2).fill(-1);
  const viaVertex = new Int32Array(g.V + 2).fill(-1);
  const done = new Uint8Array(g.V + 2);
  const heap = new Heap();
  const tLon = to.lon, tLat = to.lat;
  const h = (v) => (v >= g.V ? 0 : haversine(g.vertexLon[v] / 1e6, g.vertexLat[v] / 1e6, tLon, tLat));
  const relax = (v, d, edge, prev) => {
    if (d < dist[v]) {
      dist[v] = d;
      viaEdge[v] = edge;
      viaVertex[v] = prev;
      heap.push(d + h(v), v);
    }
  };
  const eA = from.edge, eB = to.edge;
  dist[S] = 0;
  relax(g.edgeFrom[eA], from.along * f(eA), eA, S);
  relax(g.edgeTo[eA], (g.edgeLength[eA] - from.along) * f(eA), eA, S);
  if (eA === eB) relax(T, Math.abs(from.along - to.along) * f(eA), eA, S);
  while (heap.size) {
    if (heap.keys[0] > maxM) break; // the heuristic never overestimates, so nothing shorter is left
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === T) break;
    if (u === g.edgeFrom[eB]) relax(T, dist[u] + to.along * f(eB), eB, u);
    if (u === g.edgeTo[eB]) relax(T, dist[u] + (g.edgeLength[eB] - to.along) * f(eB), eB, u);
    for (let i = g.adjStart[u]; i < g.adjStart[u + 1]; i++) {
      const e = g.adj[i];
      const v = g.edgeFrom[e] === u ? g.edgeTo[e] : g.edgeFrom[e];
      if (!done[v]) relax(v, dist[u] + g.edgeLength[e] * f(e), e, u);
    }
  }
  if (!Number.isFinite(dist[T])) return null;

  // Walk back from T to S, then build the line forwards.
  const steps = [];
  for (let v = T; v !== S; v = viaVertex[v]) steps.push([viaVertex[v], viaEdge[v], v]);
  steps.reverse();
  const coords = [];
  const edges = [];
  let up = 0;
  let down = 0;
  let walked = 0;
  const parts = []; // [edge, from, to] metres along the edge actually walked, for shape reading
  const add = (part) => {
    for (let i = coords.length ? 2 : 0; i < part.length; i++) coords.push(part[i]);
  };
  const near = (x, y) => Math.abs(x - y) < 1e-6;
  for (const [a, e, b] of steps) {
    const len = g.edgeLength[e];
    // Distances along e (from its `from` vertex) where this step starts and ends. The costs
    // decide which end was used, which also settles edges whose two ends are one vertex.
    let startAt, endAt;
    if (a === S && b === T) {
      startAt = from.along;
      endAt = to.along;
    } else if (a === S) {
      startAt = from.along;
      endAt = b === g.edgeFrom[e] && near(dist[b], from.along * f(e)) ? 0 : len;
    } else if (b === T) {
      startAt = a === g.edgeFrom[e] && near(dist[T], dist[a] + to.along * f(e)) ? 0 : len;
      endAt = to.along;
    } else {
      startAt = a === g.edgeFrom[e] ? 0 : len;
      endAt = len - startAt;
    }
    add(subline(g, e, startAt, endAt));
    edges.push(e);
    walked += Math.abs(endAt - startAt);
    parts.push([e, Math.min(startAt, endAt), Math.max(startAt, endAt)]);
    const share = len > 0 ? Math.abs(endAt - startAt) / len : 0;
    if (endAt >= startAt) {
      up += (g.edgeUp[e] / 10) * share;
      down += (g.edgeDown[e] / 10) * share;
    } else {
      up += (g.edgeDown[e] / 10) * share;
      down += (g.edgeUp[e] / 10) * share;
    }
  }
  return { coords, distanceM: dist[T], lengthM: walked, upM: up, downM: down, edges, parts };
}
