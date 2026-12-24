// Read the trail subset of an OSM extract (paths, tracks and hiking route relations) through
// osmium's OPL text format, and assemble route relations into lines.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { run } from "./util.mjs";

// The trail layer's ways (HANDOFF job 1.2). Sidewalks and crossings are footways too; they are
// street furniture, not trails, and the basemap already draws them.
export const TRAIL_HIGHWAYS = new Set(["path", "footway", "track", "bridleway", "steps"]);
export const STREET_FOOTWAYS = new Set(["sidewalk", "crossing", "traffic_island"]);
export const ROUTE_TYPES = new Set(["hiking", "foot"]);
// Members that are the route itself. Alternatives, excursions and approaches are left out of
// the line and its length, as are stops and guideposts.
const MAIN_ROLES = new Set(["", "main", "forward", "backward"]);

// Multi-use paths mapped as cycleways count when walkers are allowed on them (paved regional
// trails such as the Lafayette-Moraga Trail are highway=cycleway with foot=designated).
const FOOT_ON_CYCLEWAY = new Set(["yes", "designated", "permissive", "official"]);

// Roads closed to cars (a gated park road, the paved walk down to Vikingsholm) are walked like
// trails: service, unclassified, residential and living streets with motor_vehicle, motorcar or
// vehicle set to no, or access=no with walkers allowed. Never driveways.
const CAR_FREE_ROADS = new Set(["service", "unclassified", "residential", "living_street"]);
const carFree = (t) =>
  CAR_FREE_ROADS.has(t.highway) && t.service !== "driveway" && !["no", "private"].includes(t.foot) &&
  (["no"].includes(t.motor_vehicle) || t.motorcar === "no" || t.vehicle === "no" || (["no", "private"].includes(t.access) && FOOT_ON_CYCLEWAY.has(t.foot)));

export function isTrailWay(tags) {
  if (tags.highway === "cycleway") return FOOT_ON_CYCLEWAY.has(tags.foot);
  if (CAR_FREE_ROADS.has(tags.highway)) return carFree(tags);
  return TRAIL_HIGHWAYS.has(tags.highway) && !(tags.highway === "footway" && STREET_FOOTWAYS.has(tags.footway));
}

// Keep only trail ways and hiking route relations (with every member they reference).
export async function filterTrails(inPbf, outPbf) {
  await run("osmium", [
    "tags-filter", inPbf,
    `w/highway=${[...TRAIL_HIGHWAYS, "cycleway"].join(",")}`,
    "w/motor_vehicle=no", "w/motorcar=no", "w/vehicle=no", "w/access=no,private",
    `r/route=${[...ROUTE_TYPES].join(",")}`,
    "--overwrite", "--no-progress", "-o", outPbf,
  ]);
}

const unescape = (s) => (s.includes("%") ? s.replace(/%([0-9a-fA-F]+)%/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))) : s);

function parseTags(field) {
  const tags = {};
  if (!field) return tags;
  for (const kv of field.split(",")) {
    const eq = kv.indexOf("=");
    if (eq > 0) tags[unescape(kv.slice(0, eq))] = unescape(kv.slice(eq + 1));
  }
  return tags;
}

// Way nodes with locations: n<id>x<lon>y<lat>, comma separated.
function parseNodes(field) {
  const parts = field ? field.split(",") : [];
  const ids = new Float64Array(parts.length);
  const coords = new Float64Array(parts.length * 2);
  let k = 0;
  for (const p of parts) {
    const x = p.indexOf("x");
    const y = p.indexOf("y");
    if (x < 0 || y < 0) continue; // node without a location (outside the extract)
    ids[k] = Number(p.slice(1, x));
    coords[2 * k] = Number(p.slice(x + 1, y));
    coords[2 * k + 1] = Number(p.slice(y + 1));
    k++;
  }
  return { ids: ids.subarray(0, k), coords: coords.subarray(0, 2 * k) };
}

function parseMembers(field) {
  if (!field) return [];
  return field.split(",").map((m) => {
    const at = m.indexOf("@");
    return { type: m[0], ref: Number(m.slice(1, at)), role: unescape(m.slice(at + 1)) };
  });
}

// A semicolon in an OSM name means several names. The name shown is joined with " / "; a way
// with more than one keeps them in `names`, so the hike index can put it in each of those trails.
export const joinNames = (s) => [...new Set(s.split(";").map((n) => n.trim()).filter(Boolean))].join(" / ");
export function splitNames(tags) {
  if (tags.name?.includes(";")) {
    const names = [...new Set(tags.name.split(";").map((n) => n.trim()).filter(Boolean))];
    if (names.length > 1) tags.names = names;
    tags.name = names.join(" / ");
  }
  if (tags.ref?.includes(";")) tags.ref = joinNames(tags.ref);
  return tags;
}

// Stream ways and relations from a filtered PBF. Node locations are added to the ways.
export async function readTrails(pbf) {
  if (!existsSync(pbf)) throw new Error(`missing ${pbf}`);
  const ways = new Map();
  const relations = new Map();
  const child = spawn("osmium", ["add-locations-to-ways", pbf, "-f", "opl,add_metadata=false", "-o", "-", "--no-progress"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`osmium add-locations-to-ways exited with ${code}`))));
  });
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    const kind = line[0];
    if (kind !== "w" && kind !== "r") continue;
    const fields = line.split(" ");
    const id = Number(fields[0].slice(1));
    let tags = {};
    let rest = null;
    for (const f of fields) {
      if (f[0] === "T") tags = splitNames(parseTags(f.slice(1)));
      else if (f[0] === "N" || f[0] === "M") rest = f.slice(1);
    }
    if (kind === "w") ways.set(id, { id, tags, ...parseNodes(rest) });
    else relations.set(id, { id, tags, members: parseMembers(rest) });
  }
  await done;
  return { ways, relations };
}

// Member ways of a route relation, following child relations (super-relations), main roles only.
export function routeWays(rel, relations, seen = new Set()) {
  if (seen.has(rel.id)) return [];
  seen.add(rel.id);
  const out = [];
  for (const m of rel.members) {
    if (!MAIN_ROLES.has(m.role)) continue;
    if (m.type === "w") out.push(m.ref);
    else if (m.type === "r" && relations.has(m.ref)) out.push(...routeWays(relations.get(m.ref), relations, seen));
  }
  return [...new Set(out)];
}

// Join ways that share end nodes into as few lines as possible. Returns arrays of
// { ids, coords } where coords is a flat [lon, lat, lon, lat, ...] array.
export function mergeLines(wayList) {
  const pieces = wayList.filter((w) => w.ids.length >= 2).map((w) => ({ ids: Array.from(w.ids), coords: Array.from(w.coords), used: false }));
  const byEnd = new Map();
  const addEnd = (node, piece) => {
    if (!byEnd.has(node)) byEnd.set(node, []);
    byEnd.get(node).push(piece);
  };
  for (const p of pieces) {
    addEnd(p.ids[0], p);
    addEnd(p.ids.at(-1), p);
  }
  const take = (node) => {
    const list = byEnd.get(node);
    if (!list) return null;
    const p = list.find((q) => !q.used);
    if (p) p.used = true;
    return p ?? null;
  };
  const reversed = (p) => {
    const coords = [];
    for (let i = p.ids.length - 1; i >= 0; i--) coords.push(p.coords[2 * i], p.coords[2 * i + 1]);
    return { ids: [...p.ids].reverse(), coords };
  };
  // Segments are collected in order and flattened once, so long routes stay linear in time.
  const lines = [];
  for (const start of pieces) {
    if (start.used) continue;
    start.used = true;
    const back = [start];
    const front = [];
    let headNode = start.ids[0];
    let tailNode = start.ids.at(-1);
    for (let grew = true; grew; ) {
      grew = false;
      const tail = take(tailNode);
      if (tail) {
        const t = tail.ids[0] === tailNode ? tail : reversed(tail);
        back.push(t);
        tailNode = t.ids.at(-1);
        grew = true;
      }
      const head = take(headNode);
      if (head) {
        const h = head.ids.at(-1) === headNode ? head : reversed(head);
        front.push(h);
        headNode = h.ids[0];
        grew = true;
      }
    }
    const ids = [];
    const coords = [];
    for (const seg of [...front.reverse(), ...back]) {
      const skip = ids.length ? 1 : 0; // the junction node is already in the line
      for (let i = skip; i < seg.ids.length; i++) {
        ids.push(seg.ids[i]);
        coords.push(seg.coords[2 * i], seg.coords[2 * i + 1]);
      }
    }
    lines.push({ ids, coords });
  }
  return lines;
}

const EARTH_R = 6371008.8;
const rad = Math.PI / 180;

export function haversine(lon1, lat1, lon2, lat2) {
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function lineLength(coords) {
  let m = 0;
  for (let i = 2; i < coords.length; i += 2) m += haversine(coords[i - 2], coords[i - 1], coords[i], coords[i + 1]);
  return m;
}

// [[lon, lat], ...] with 6 decimals (about 0.1 m), for GeoJSON output.
export function toPositions(coords) {
  const out = [];
  for (let i = 0; i < coords.length; i += 2) out.push([+coords[i].toFixed(6), +coords[i + 1].toFixed(6)]);
  return out;
}

// Stream ways from a PBF, keeping those keep(tags, coords) accepts. Used for the road connectors,
// where holding every road in the region would be wasteful.
export async function readWays(pbf, keep) {
  if (!existsSync(pbf)) throw new Error(`missing ${pbf}`);
  const ways = new Map();
  const child = spawn("osmium", ["add-locations-to-ways", pbf, "-f", "opl,add_metadata=false", "-o", "-", "--no-progress"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`osmium add-locations-to-ways exited with ${code}`))));
  });
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    if (line[0] !== "w") continue;
    const fields = line.split(" ");
    let tags = {};
    let rest = null;
    for (const f of fields) {
      if (f[0] === "T") tags = parseTags(f.slice(1));
      else if (f[0] === "N") rest = f.slice(1);
    }
    const nodes = parseNodes(rest);
    if (nodes.ids.length >= 2 && keep(tags, nodes.coords)) ways.set(Number(fields[0].slice(1)), { id: Number(fields[0].slice(1)), tags, ...nodes });
  }
  await done;
  return ways;
}
