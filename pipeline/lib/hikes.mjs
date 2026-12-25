// The hike index (HANDOFF job 1.4). A hike is (a) a hiking route relation, or (b) connected
// trail ways that share one name. Length, gain, shape, effort and difficulty are computed here.
import { walkable } from "./graph-build.mjs";
import { haversine, isTrailWay, lineLength, mergeLines, routeWays, ROUTE_TYPES } from "./osm.mjs";

export const MIN_LENGTH_M = 500;
export const SAMPLE_M = 10;
export const GAIN_THRESHOLD_M = 3;
export const LOOP_M = 50;
// A name-only hike is dropped when this share of its ways already belongs to a route relation
// of the same name, so search does not list the same hike twice.
const DUPLICATE_SHARE = 0.8;

/** Lowercase words in any script, without accents or punctuation. */
export const normalizeName = (s) =>
  s.normalize("NFKD").toLowerCase().replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function unionFind(n) {
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  return { find, union: (a, b) => (parent[find(a)] = find(b)) };
}

/** Metres of these ways that walkers may not use. */
export const closedMetres = (wayList) => wayList.reduce((m, w) => (walkable(w.tags) ? m : m + lineLength(w.coords)), 0);

// Candidate hikes before any terrain work: name, member ways, merged lines.
export function collectHikes({ ways, relations }) {
  const hikes = [];
  const closed = []; // route relations not offered: half or more of their length is closed
  const routeWaySets = new Map(); // normalized name -> [Set of way ids]
  for (const rel of relations.values()) {
    if (!ROUTE_TYPES.has(rel.tags.route)) continue;
    const name = rel.tags.name ?? rel.tags.ref;
    if (!name) continue;
    const ids = routeWays(rel, relations).filter((id) => ways.has(id));
    if (!ids.length) continue;
    const members = ids.map((id) => ways.get(id));
    const shut = closedMetres(members);
    if (shut && shut >= members.reduce((m, w) => m + lineLength(w.coords), 0) / 2) {
      closed.push({ id: `r${rel.id}`, name });
      continue;
    }
    hikes.push({ id: `r${rel.id}`, name, source: "route", tags: rel.tags, ways: ids, lines: mergeLines(ids.map((id) => ways.get(id))) });
    const key = normalizeName(name);
    if (!routeWaySets.has(key)) routeWaySets.set(key, []);
    routeWaySets.get(key).push(new Set(ids));
  }

  const named = [...ways.values()].filter(
    // A path closed to walkers (a private pier, foot=no) is never offered as a trail.
    (w) => w.tags.name && isTrailWay(w.tags) && walkable(w.tags) && w.ids.length >= 2,
  );
  // A way with several names is part of each of those trails that other ways carry alone;
  // when none does, it is a trail under the names joined.
  const alone = new Set(named.filter((w) => !w.tags.names).map((w) => w.tags.name));
  const byName = new Map();
  for (const w of named) {
    const own = (w.tags.names ?? []).filter((n) => alone.has(n));
    for (const name of own.length ? own : [w.tags.name]) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(w);
    }
  }
  let duplicates = 0;
  const taken = new Set();
  // Trails with a way of their own choose an id first, so theirs do not change.
  const groups = [];
  for (const [name, group] of byName) {
    const uf = unionFind(group.length);
    const firstWayAtNode = new Map();
    group.forEach((w, i) => {
      for (const node of w.ids) {
        const j = firstWayAtNode.get(node);
        if (j === undefined) firstWayAtNode.set(node, i);
        else uf.union(i, j);
      }
    });
    const components = new Map();
    group.forEach((w, i) => {
      const root = uf.find(i);
      if (!components.has(root)) components.set(root, []);
      components.get(root).push(w);
    });
    for (const members of components.values()) {
      members.sort((a, b) => a.id - b.id);
      groups.push({ name, members, own: members.filter((w) => !w.tags.names) });
    }
  }
  groups.sort((a, b) => !a.own.length - !b.own.length);
  for (const { name, members, own } of groups) {
    const ids = members.map((w) => w.id);
    const routeSets = routeWaySets.get(normalizeName(name)) ?? [];
    if (routeSets.some((set) => ids.filter((id) => set.has(id)).length >= DUPLICATE_SHARE * ids.length)) {
      duplicates++;
      continue;
    }
    // Two trails made of the same shared ways alone would take one id; the first keeps it.
    const lead = [...own, ...members].find((w) => !taken.has(w.id));
    if (!lead) {
      duplicates++;
      continue;
    }
    taken.add(lead.id);
    hikes.push({ id: `w${lead.id}`, name, source: "trail", ways: ids, lines: mergeLines(members) });
  }
  return { hikes, duplicates, closed };
}

// Points every `step` metres along a flat [lon, lat, ...] line, ends included.
export function resample(coords, step = SAMPLE_M) {
  const out = [coords[0], coords[1]];
  let carry = 0;
  for (let i = 2; i < coords.length; i += 2) {
    const [ax, ay, bx, by] = [coords[i - 2], coords[i - 1], coords[i], coords[i + 1]];
    const seg = haversine(ax, ay, bx, by);
    let d = step - carry;
    while (d <= seg) {
      const t = d / seg;
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      d += step;
    }
    carry = seg - (d - step);
  }
  const n = out.length;
  if (out[n - 2] !== coords.at(-2) || out[n - 1] !== coords.at(-1)) out.push(coords.at(-2), coords.at(-1));
  return out;
}

// Rises and falls along a profile, each counted only once it passes the threshold.
export function climb(elevations, threshold = GAIN_THRESHOLD_M) {
  let gain = 0;
  let loss = 0;
  let ref = null;
  for (const e of elevations) {
    if (e === null || Number.isNaN(e)) continue;
    if (ref === null) ref = e;
    else if (e - ref >= threshold) {
      gain += e - ref;
      ref = e;
    } else if (ref - e >= threshold) {
      loss += ref - e;
      ref = e;
    }
  }
  return { gain, loss };
}

// Douglas-Peucker on a flat [lon, lat, ...] array, tolerance in metres (local flat projection).
export function simplify(coords, tolerance = 5) {
  const n = coords.length / 2;
  if (n <= 2) return coords;
  const lat0 = (coords[1] * Math.PI) / 180;
  const kx = 111320 * Math.cos(lat0);
  const ky = 110540;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = coords[2 * a] * kx, ay = coords[2 * a + 1] * ky;
    const bx = coords[2 * b] * kx, by = coords[2 * b + 1] * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = coords[2 * i] * kx - ax, py = coords[2 * i + 1] * ky - ay;
      const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(coords[2 * i], coords[2 * i + 1]);
  return out;
}

// Google encoded polyline, precision 5, latitude first.
export function encodePolyline(coords) {
  let out = "";
  let plat = 0;
  let plon = 0;
  const enc = (v) => {
    let s = v < 0 ? ~(v << 1) : v << 1;
    let str = "";
    while (s >= 0x20) {
      str += String.fromCharCode((0x20 | (s & 0x1f)) + 63);
      s >>= 5;
    }
    return str + String.fromCharCode(s + 63);
  };
  for (let i = 0; i < coords.length; i += 2) {
    const lat = Math.round(coords[i + 1] * 1e5);
    const lon = Math.round(coords[i] * 1e5);
    out += enc(lat - plat) + enc(lon - plon);
    plat = lat;
    plon = lon;
  }
  return out;
}

export function pointAlong(coords, fraction) {
  const target = lineLength(coords) * fraction;
  let run = 0;
  for (let i = 2; i < coords.length; i += 2) {
    const seg = haversine(coords[i - 2], coords[i - 1], coords[i], coords[i + 1]);
    if (run + seg >= target) {
      const t = seg ? (target - run) / seg : 0;
      return [coords[i - 2] + (coords[i] - coords[i - 2]) * t, coords[i - 1] + (coords[i + 1] - coords[i - 1]) * t];
    }
    run += seg;
  }
  return [coords.at(-2), coords.at(-1)];
}

export function difficultyOf(effort) {
  if (effort < 8) return "easy";
  if (effort <= 16) return "moderate";
  return "hard";
}

const round = (v, d = 0) => (v === null ? null : +v.toFixed(d));

// Everything except gain, which needs terrain: length, bounds, shape, centre, geometry.
export function measure(hike) {
  let lengthM = 0;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  let longest = hike.lines[0];
  for (const line of hike.lines) {
    line.m = lineLength(line.coords);
    lengthM += line.m;
    if (line.m > longest.m) longest = line;
    for (let i = 0; i < line.coords.length; i += 2) {
      w = Math.min(w, line.coords[i]);
      e = Math.max(e, line.coords[i]);
      s = Math.min(s, line.coords[i + 1]);
      n = Math.max(n, line.coords[i + 1]);
    }
  }
  const c = longest.coords;
  const endGap = haversine(c[0], c[1], c.at(-2), c.at(-1));
  return {
    lengthM,
    bounds: [w, s, e, n],
    shape: endGap <= LOOP_M ? "loop" : "out-and-back",
    centre: pointAlong(c, 0.5),
  };
}

export function finish(hike, m, { gain, loss, high, low }) {
  const lengthKm = m.lengthM / 1000;
  // Effort uses the hike as walked: an out-and-back is walked twice, and every descent on the
  // way out is climbed on the way back.
  const distanceKm = m.shape === "loop" ? lengthKm : 2 * lengthKm;
  const climbM = m.shape === "loop" ? gain : gain + loss;
  const effort = distanceKm + climbM / 100;
  return {
    id: hike.id,
    name: hike.name,
    source: hike.source,
    centre: m.centre.map((v) => round(v, 5)),
    bounds: m.bounds.map((v) => round(v, 5)),
    lengthKm: round(lengthKm, 2),
    distanceKm: round(distanceKm, 2),
    gainM: round(gain),
    lossM: round(loss),
    climbM: round(climbM),
    highM: round(high),
    lowM: round(low),
    shape: m.shape,
    pieces: hike.lines.length,
    effort: round(effort, 1),
    difficulty: difficultyOf(effort),
    ways: hike.ways,
    geometry: hike.lines.map((l) => encodePolyline(simplify(l.coords))),
  };
}
