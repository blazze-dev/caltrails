// Build the trail graph pack file (job 2.2) from the trail subset read by lib/osm.mjs. Layout and
// reader: lib/graph.mjs. A vertex sits at every junction (a node shared by two ways, or met twice
// by one) and at every way end; an edge is the stretch of one way between two vertexes.
import { writeFile } from "node:fs/promises";
import { climb, resample, simplify } from "./hikes.mjs";
import { roadConnectors } from "./connectors.mjs";
import { haversine, isTrailWay, ROUTE_TYPES, routeWays, joinNames } from "./osm.mjs";

export const KINDS = ["other", "path", "footway", "track", "bridleway", "steps", "road", "connector"];
// A walkable cycleway (a paved multi-use path) shares the footway code.
const KIND_CODE = { path: 1, footway: 2, track: 3, bridleway: 4, steps: 5, cycleway: 2, service: 3, unclassified: 3, residential: 3, living_street: 3 };
const SAC = ["", "hiking", "mountain_hiking", "demanding_mountain_hiking", "alpine_hiking", "demanding_alpine_hiking", "difficult_alpine_hiking"];
// Who may pass, when it is not the public. Permit and destination stay walkable: trails that need
// a permit are real hikes.
const NO = new Set(["no", "private", "restricted", "police", "employees", "staff", "military", "delivery", "agricultural"]);
// foot=* overrides access=* (OSM access rules): access=no with foot=yes is open to walkers.
const FOOT_OPEN = new Set(["yes", "designated", "permissive", "official", "destination"]);
// Ways of a hiking route that are roads join the graph so the route stays connected, except
// roads no one walks on.
const NEVER_ROADS = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "construction", "proposed", "raceway", "platform", "bus_guideway", "corridor", "elevator"]);
const SIMPLIFY_M = 2;

export function walkable(tags) {
  if (NO.has(tags.foot)) return false;
  if (FOOT_OPEN.has(tags.foot)) return true;
  return !NO.has(tags.access) && tags.access !== "official"; // foot=official, above, is a marked footpath
}

function zigzag(n) {
  return n < 0 ? -2 * n - 1 : 2 * n;
}

class Bytes {
  constructor() {
    this.buf = new Uint8Array(1 << 20);
    this.length = 0;
  }
  varint(v) {
    if (this.length + 10 > this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    while (v >= 0x80) {
      this.buf[this.length++] = (v % 0x80) | 0x80;
      v = Math.floor(v / 0x80);
    }
    this.buf[this.length++] = v;
  }
}

// trails: { ways, relations } from readTrails(). terrain: an open Terrain (lib/terrain.mjs).
// Returns the file as a Buffer plus counts for the build log.
// roadsPbf, when given, adds road connectors between trail pieces (lib/connectors.mjs).
export async function buildGraph({ ways, relations }, terrain, { region, box, roadsPbf = null }) {
  const t0 = performance.now();
  const stats = { waysIn: ways.size, trailWays: 0, routeRoads: 0, closed: 0, footOverride: 0, area: 0 };

  // Route member ways: hiking routes sometimes follow a road for a stretch.
  const routeMembers = new Set();
  for (const rel of relations.values()) {
    if (!ROUTE_TYPES.has(rel.tags.route)) continue;
    for (const id of routeWays(rel, relations)) routeMembers.add(id);
  }

  const chosen = [];
  for (const w of ways.values()) {
    const t = w.tags;
    if (w.ids.length < 2 || !t.highway) continue;
    const trail = isTrailWay(t);
    const road = !trail && routeMembers.has(w.id) && !NEVER_ROADS.has(t.highway);
    if (!trail && !road) continue;
    if (t.area === "yes") {
      stats.area++;
      continue;
    }
    if (!walkable(t)) {
      stats.closed++;
      continue;
    }
    if (NO.has(t.access) && FOOT_OPEN.has(t.foot)) stats.footOverride++;
    if (trail) stats.trailWays++;
    else stats.routeRoads++;
    w.road = road; // a road on a hiking route keeps kind 6 whatever its highway class
    chosen.push(w);
  }

  let connectors = null;
  if (roadsPbf) {
    connectors = await roadConnectors(chosen, roadsPbf);
    for (const w of connectors.ways) chosen.push(w);
  }

  // Junctions: node ids met more than once across the chosen ways.
  let total = 0;
  for (const w of chosen) total += w.ids.length;
  const all = new Float64Array(total);
  let k = 0;
  for (const w of chosen) {
    all.set(w.ids, k);
    k += w.ids.length;
  }
  all.sort();
  const junction = new Set();
  for (let i = 1; i < all.length; i++) if (all[i] === all[i - 1]) junction.add(all[i]);

  const vertexOf = new Map();
  const vLon = [];
  const vLat = [];
  const vertex = (id, lon, lat) => {
    let v = vertexOf.get(id);
    if (v === undefined) {
      v = vLon.length;
      vertexOf.set(id, v);
      vLon.push(Math.round(lon * 1e6));
      vLat.push(Math.round(lat * 1e6));
    }
    return v;
  };

  const names = [""];
  const nameIndex = new Map([["", 0]]);
  const nameOf = (raw = "") => {
    const s = raw.includes(";") ? joinNames(raw) : raw; // connector roads come in unsplit
    let i = nameIndex.get(s);
    if (i === undefined) {
      i = names.length;
      names.push(s);
      nameIndex.set(s, i);
    }
    return i;
  };

  const edges = []; // { from, to, coords, way, name, kind }
  for (const w of chosen) {
    const t = w.tags;
    const code = t.connector ? 7 : w.road ? 6 : KIND_CODE[t.highway] ?? 6;
    const sac = Math.max(0, SAC.indexOf(t.sac_scale));
    const kind = code | (t.informal === "yes" ? 8 : 0) | (sac << 4);
    const name = nameOf(t.name ?? t.ref ?? "");
    const n = w.ids.length;
    let startNode = 0;
    let coords = [w.coords[0], w.coords[1]];
    for (let i = 1; i < n; i++) {
      if (w.ids[i] === w.ids[i - 1]) continue; // a node listed twice in a row
      coords.push(w.coords[2 * i], w.coords[2 * i + 1]);
      if (i === n - 1 || junction.has(w.ids[i])) {
        const from = vertex(w.ids[startNode], w.coords[2 * startNode], w.coords[2 * startNode + 1]);
        const to = vertex(w.ids[i], w.coords[2 * i], w.coords[2 * i + 1]);
        edges.push({ from, to, coords, way: w.id, name, kind });
        startNode = i;
        coords = [w.coords[2 * i], w.coords[2 * i + 1]];
      }
    }
  }

  // Lengths on the full geometry; climb from terrain every 10 m, walked in terrain tile order so
  // decoded tiles get reused.
  const E = edges.length;
  const lengths = new Float32Array(E);
  const ups = new Uint16Array(E);
  const downs = new Uint16Array(E);
  const order = [...edges.keys()];
  const tileKey = (e) => {
    const c = edges[e].coords;
    return terrain.tileOf(c[0], c[1]).split("/").map(Number);
  };
  const keys = order.map(tileKey);
  order.sort((a, b) => keys[a][1] - keys[b][1] || keys[a][0] - keys[b][0]);
  let samples = 0;
  const CACHE_TILES = 1200;
  for (const e of order) {
    const c = edges[e].coords;
    let len = 0;
    for (let i = 2; i < c.length; i += 2) len += haversine(c[i - 2], c[i - 1], c[i], c[i + 1]);
    lengths[e] = len;
    const p = resample(c);
    const need = new Set();
    for (let i = 0; i < p.length; i += 2) need.add(terrain.tileOf(p[i], p[i + 1]));
    await terrain.loadAll([...need].filter((key) => !terrain.tiles.has(key)));
    const elev = [];
    for (let i = 0; i < p.length; i += 2) elev.push(terrain.sampleLoaded(p[i], p[i + 1]));
    samples += elev.length;
    const { gain, loss } = climb(elev);
    ups[e] = Math.min(65535, Math.round(gain * 10));
    downs[e] = Math.min(65535, Math.round(loss * 10));
    if (terrain.tiles.size > CACHE_TILES) terrain.drop([...terrain.tiles.keys()].slice(0, terrain.tiles.size - CACHE_TILES));
  }

  // Geometry blob: simplified inner points as zigzag varint microdegree deltas.
  const blob = new Bytes();
  const geomStart = new Uint32Array(E + 1);
  let points = 0;
  for (let e = 0; e < E; e++) {
    geomStart[e] = blob.length;
    const c = simplify(edges[e].coords, SIMPLIFY_M);
    let lon = vLon[edges[e].from];
    let lat = vLat[edges[e].from];
    for (let i = 2; i < c.length - 2; i += 2) {
      const x = Math.round(c[i] * 1e6);
      const y = Math.round(c[i + 1] * 1e6);
      blob.varint(zigzag(x - lon));
      blob.varint(zigzag(y - lat));
      lon = x;
      lat = y;
      points++;
    }
  }
  geomStart[E] = blob.length;

  if (edges.some((e) => e.way > 0xffffffff)) throw new Error("an OSM way id no longer fits in 32 bits; widen edgeWay");
  const sections = {
    vertexLon: new Int32Array(vLon),
    vertexLat: new Int32Array(vLat),
    edgeFrom: Uint32Array.from(edges, (e) => e.from),
    edgeTo: Uint32Array.from(edges, (e) => e.to),
    edgeLength: lengths,
    edgeWay: Uint32Array.from(edges, (e) => e.way),
    edgeName: Uint32Array.from(edges, (e) => e.name),
    edgeGeom: geomStart,
    edgeUp: ups,
    edgeDown: downs,
    edgeKind: Uint8Array.from(edges, (e) => e.kind),
    geometry: blob.buf.subarray(0, blob.length),
  };
  const header = {
    version: 1,
    region,
    built: new Date().toISOString(),
    box,
    vertices: vLon.length,
    edges: E,
    names,
    kinds: KINDS,
    sections: {},
  };
  // The header holds the section offsets, which depend on the header's own length: lay out
  // with a placeholder, then once more with the real offsets (the length settles on pass two).
  const align = (n) => (n + 7) & ~7;
  let headerBytes = new TextEncoder().encode(JSON.stringify(header));
  for (let pass = 0; pass < 3; pass++) {
    let offset = align(8 + headerBytes.length);
    for (const [name, arr] of Object.entries(sections)) {
      header.sections[name] = [offset, arr.byteLength];
      offset = align(offset + arr.byteLength);
    }
    const next = new TextEncoder().encode(JSON.stringify(header));
    if (next.length === headerBytes.length) {
      headerBytes = next;
      break;
    }
    headerBytes = next;
  }
  const size = Object.values(header.sections).reduce((m, [o, l]) => Math.max(m, o + l), 0);
  const out = Buffer.alloc(align(size));
  out.writeUInt32LE(0x31474253, 0);
  out.writeUInt32LE(headerBytes.length, 4);
  out.set(headerBytes, 8);
  for (const [name, arr] of Object.entries(sections)) {
    const [offset] = header.sections[name];
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), offset);
  }
  const km = lengths.reduce((a, b) => a + b, 0) / 1000;
  return {
    buffer: out,
    stats: { ...stats, connectors: connectors?.stats ?? null, vertices: vLon.length, edges: E, junctions: junction.size, km: Math.round(km), points, samples, names: names.length, seconds: (performance.now() - t0) / 1000 },
  };
}

export async function writeGraph(path, result) {
  await writeFile(path, result.buffer);
}
