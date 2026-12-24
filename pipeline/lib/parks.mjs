// Park outlines for the region pack (norcal-parks.json, FORMAT.md): one MultiPolygon per park in
// the search file, built from the PAD-US units that name it, so the app can tell from a track
// which parks it entered (PARITY row 46). Plain ES module; the app can copy `parksAt` as it is.
import { agencyOf } from "./padus.mjs";

const KX = 111320; // metres per degree of longitude at the equator
const KY = 110540; // metres per degree of latitude

// Signed area in square metres, positive when the ring runs counter-clockwise (lon east, lat north).
export function ringArea(ring) {
  if (ring.length < 3) return 0;
  const k = Math.cos((ring[0][1] * Math.PI) / 180) * KX * KY;
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return (s / 2) * k;
}

export function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Douglas-Peucker in local metres on a closed ring (first point repeated last). Returns a closed
// ring; the caller decides what to do when it collapses under 4 points.
export function simplifyRing(ring, tolM) {
  const n = ring.length;
  if (n <= 4) return ring;
  const kx = Math.cos((ring[0][1] * Math.PI) / 180) * KX;
  const px = ring.map((p) => p[0] * kx);
  const py = ring.map((p) => p[1] * KY);
  const keep = new Uint8Array(n);
  // Split the ring at its first point and the point farthest from it.
  let far = 0, best = -1;
  for (let i = 1; i < n - 1; i++) {
    const d = (px[i] - px[0]) ** 2 + (py[i] - py[0]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  keep[0] = keep[far] = keep[n - 1] = 1;
  const tol2 = tolM * tolM;
  const stack = [[0, far], [far, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const dx = px[b] - px[a], dy = py[b] - py[a];
    const len2 = dx * dx + dy * dy;
    let idx = -1, dmax = -1;
    for (let i = a + 1; i < b; i++) {
      let d;
      if (len2 === 0) d = (px[i] - px[a]) ** 2 + (py[i] - py[a]) ** 2;
      else {
        const t = Math.max(0, Math.min(1, ((px[i] - px[a]) * dx + (py[i] - py[a]) * dy) / len2));
        d = (px[a] + t * dx - px[i]) ** 2 + (py[a] + t * dy - py[i]) ** 2;
      }
      if (d > dmax) { dmax = d; idx = i; }
    }
    if (dmax > tol2) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return ring.filter((_, i) => keep[i]);
}

// 5 decimals, no repeated points, closed.
function tidy(ring) {
  const out = [];
  for (const [x, y] of ring) {
    const p = [+x.toFixed(5), +y.toFixed(5)];
    const q = out[out.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
  }
  if (out.length > 1) {
    const [a, z] = [out[0], out[out.length - 1]];
    if (a[0] !== z[0] || a[1] !== z[1]) out.push([a[0], a[1]]);
  }
  return out;
}

function ringBox(ring) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of ring) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

// One PAD-US feature's flat ring list (ArcGIS: outer rings clockwise, holes counter-clockwise)
// as polygons [outer, ...holes], each hole under the smallest outer that holds it.
export function featurePolygons(rings) {
  const outers = [];
  const holes = [];
  for (const r of rings) {
    if (r.length < 4) continue;
    const a = ringArea(r);
    if (a < 0) outers.push({ ring: r, area: -a, box: ringBox(r), holes: [] });
    else if (a > 0) holes.push({ ring: r, area: a, box: ringBox(r) });
  }
  for (const h of holes) {
    let home = null;
    const [x, y] = h.ring[0];
    for (const o of outers) {
      if (o.area <= h.area || h.box[0] < o.box[0] || h.box[2] > o.box[2] || h.box[1] < o.box[1] || h.box[3] > o.box[3]) continue;
      if (!inRing(x, y, o.ring)) continue;
      if (!home || o.area < home.area) home = o;
    }
    // A counter-clockwise ring no outer holds is an outer ring wound the other way.
    if (home) home.holes.push(h);
    else outers.push({ ring: [...h.ring].reverse(), area: h.area, box: h.box, holes: [] });
  }
  return outers;
}

// The PAD-US units behind each park of the search file (job 2.5 rules, as hike-build.mjs and
// curated-join.mjs assign them): every feature whose unit name and agency are the park's own, at
// every tier parkAt ranks (fee, designation, easement and the rest, proclamation), since a start
// on any of them names the park; plus, for a park that is a pipeline/curated/parks.yml row, the
// units that row lists (a curated hike takes its row's park when the unit at its start is not one
// of them).
export function parkUnits(parks, features, rows = []) {
  const byKey = new Map();
  const byName = new Map();
  for (const f of features) {
    const k = `${f.a.Unit_Nm}|${agencyOf(f.a) ?? ""}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(f);
    if (!byName.has(f.a.Unit_Nm)) byName.set(f.a.Unit_Nm, []);
    byName.get(f.a.Unit_Nm).push(f);
  }
  const rowByKey = new Map(rows.map((r) => [`${r.name}|${r.agency ?? ""}`, r]));
  return parks.map((p) => {
    const k = `${p.name}|${p.agency ?? ""}`;
    const set = new Set(byKey.get(k) ?? []);
    for (const n of rowByKey.get(k)?.padus ?? []) for (const f of byName.get(n) ?? []) set.add(f);
    return { park: p, features: [...set] };
  });
}

// Outline of one park from its features: rings simplified to `tolM` metres, outer rings or holes
// under `minAreaM2` dropped (unless one holds a `keep` point, the start of one of the park's hikes,
// or every polygon is that small, when the largest stays),
// polygons wholly inside another polygon of the same park dropped (a wilderness inside its forest,
// fee land inside its proclamation boundary), and polygons wholly outside the region's `box`
// dropped (the service returns a unit's parts in other states too). Rings come out
// counter-clockwise outside, clockwise holes (RFC 7946), closed, at least 4 points.
export function outline(features, { tolM = 20, minAreaM2 = 1e4, box = null, keep = [] } = {}) {
  const stats = { rings: 0, droppedSmall: 0, droppedCollapsed: 0, droppedInside: 0, droppedOutside: 0, keptSmall: 0 };
  let polys = [];
  for (const f of features) {
    for (const o of featurePolygons(f.rings)) {
      stats.rings += 1 + o.holes.length;
      if (box && (o.box[2] < box[0] || o.box[0] > box[2] || o.box[3] < box[1] || o.box[1] > box[3])) {
        stats.droppedOutside++;
        continue;
      }
      const outer = clean(o.ring, -1, tolM);
      if (!outer) { stats.droppedCollapsed++; continue; }
      const holes = [];
      for (const h of o.holes) {
        if (h.area < minAreaM2) { stats.droppedSmall++; continue; }
        const r = clean(h.ring, 1, tolM);
        // A hole that simplification moved outside its outer ring is dropped with it.
        if (!r || !inRing(r[0][0], r[0][1], outer)) { stats.droppedCollapsed++; continue; }
        holes.push(r);
      }
      polys.push({ rings: [outer, ...holes], area: o.area, box: ringBox(outer) });
    }
  }
  if (!polys.length) return { polys: [], bbox: null, stats };
  polys.sort((a, b) => b.area - a.area);
  const holds = (p) => keep.some(([x, y]) => x >= p.box[0] && x <= p.box[2] && y >= p.box[1] && y <= p.box[3] && inPolygon(x, y, p.rings));
  const big = polys.filter((p) => p.area >= minAreaM2 || (holds(p) && ++stats.keptSmall));
  stats.droppedSmall += polys.length - big.length;
  if (!big.length) {
    big.push(polys[0]);
    stats.droppedSmall--;
    stats.keptSmall++;
  }
  // Largest first, so a polygon is only tested against bigger ones already kept.
  const kept = [];
  for (const p of big) {
    // Inside: every point of its outer ring and the middle of every edge inside the bigger one (a
    // sliver sharing the bigger one's edge fails on its other side), no point of the bigger one's
    // rings inside it (an edge or a hole of the bigger one would cut into it), and every hike
    // start it holds inside the bigger one too.
    const ring = p.rings[0];
    const probes = [...ring, ...ring.slice(1).map(([x, y], i) => [(x + ring[i][0]) / 2, (y + ring[i][1]) / 2]), ...keep.filter(([x, y]) => inPolygon(x, y, p.rings))];
    const covered = kept.some((q) => q.box[0] <= p.box[0] && q.box[1] <= p.box[1] && q.box[2] >= p.box[2] && q.box[3] >= p.box[3] && probes.every(([x, y]) => inPolygon(x, y, q.rings)) && !q.rings.some((r) => r.some(([x, y]) => x > p.box[0] && x < p.box[2] && y > p.box[1] && y < p.box[3] && inRing(x, y, ring))));
    if (covered) stats.droppedInside++;
    else kept.push(p);
  }
  polys = kept;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of polys) {
    w = Math.min(w, p.box[0]); s = Math.min(s, p.box[1]); e = Math.max(e, p.box[2]); n = Math.max(n, p.box[3]);
  }
  return { polys: polys.map((p) => p.rings), bbox: [w, s, e, n], stats };
}

// Simplify, tidy and wind a ring: sign -1 for an outer ring (counter-clockwise out), 1 for a hole.
function clean(ring, sign, tolM) {
  let r = tidy(simplifyRing(ring, tolM));
  if (r.length < 4 || Math.abs(ringArea(r)) === 0) r = tidy(ring);
  if (r.length < 4 || Math.abs(ringArea(r)) === 0) return null;
  const a = ringArea(r);
  if ((sign < 0 && a < 0) || (sign > 0 && a > 0)) r.reverse();
  return r;
}

export function inPolygon(x, y, rings) {
  if (!inRing(x, y, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) if (inRing(x, y, rings[i])) return false;
  return true;
}

// The ids of the parks holding a point, from the parks file as the app reads it: the park's
// bbox first, then each polygon's own box (worked out once per park), then the polygon (inside
// its outer ring and outside its holes). Polygons of one park may overlap; inside any one is
// inside the park.
const polyBoxes = new WeakMap();
export function parksAt(parks, lon, lat) {
  const out = [];
  for (const p of parks) {
    const [w, s, e, n] = p.bbox;
    if (lon < w || lon > e || lat < s || lat > n) continue;
    let boxes = polyBoxes.get(p);
    if (!boxes) polyBoxes.set(p, (boxes = p.polys.map((rings) => ringBox(rings[0]))));
    for (let i = 0; i < p.polys.length; i++) {
      const b = boxes[i];
      if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      if (inPolygon(lon, lat, p.polys[i])) {
        out.push(p.id);
        break;
      }
    }
  }
  return out;
}

// Metres from a point to the nearest edge of a park's outline (0 inside), looking only at rings
// whose box comes within `maxM`; Infinity when none does.
export function distanceToPark(park, lon, lat, maxM = 50) {
  if (park.polys.some((rings) => inPolygon(lon, lat, rings))) return 0;
  const kx = Math.cos((lat * Math.PI) / 180) * KX;
  const dLon = maxM / kx, dLat = maxM / KY;
  let best = Infinity;
  for (const rings of park.polys) for (const ring of rings) {
    const [w, s, e, n] = ringBox(ring);
    if (lon < w - dLon || lon > e + dLon || lat < s - dLat || lat > n + dLat) continue;
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - lon) * kx, ay = (ring[i - 1][1] - lat) * KY;
      const bx = (ring[i][0] - lon) * kx, by = (ring[i][1] - lat) * KY;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
  }
  return best;
}

// norcal-parks.json from the search file's parks, the PAD-US features and the parks.yml rows.
// `search` is the search file ({ parks, hikes }); opts: { tolM, minAreaM2, box } as `outline`
// takes them. A small polygon holding the start of one of the park's hikes is kept; so is one its
// walk passes through when the start lies outside the park (the park came from the walk or from
// parks.yml), read with `walkOf(hike)`, which returns the walk's [lon, lat] points or null.
export function buildParks(region, search, features, rows, opts, walkOf = null) {
  const totals = { rings: 0, droppedSmall: 0, droppedCollapsed: 0, droppedInside: 0, droppedOutside: 0, keptSmall: 0 };
  const keep = new Map();
  const hikesOf = new Map();
  for (const h of search.hikes ?? []) {
    if (!h.parkId) continue;
    if (!keep.has(h.parkId)) { keep.set(h.parkId, []); hikesOf.set(h.parkId, []); }
    keep.get(h.parkId).push(h.start);
    hikesOf.get(h.parkId).push(h);
  }
  const parks = [];
  const without = [];
  let walksRead = 0;
  for (const { park, features: fs } of parkUnits(search.parks, features, rows)) {
    const pts = keep.get(park.id) ?? [];
    let o = outline(fs, { ...opts, keep: pts });
    if (walkOf && o.polys.length) {
      const before = pts.length;
      for (const h of hikesOf.get(park.id) ?? []) {
        if (o.polys.some((rings) => inPolygon(h.start[0], h.start[1], rings))) continue;
        const walk = walkOf(h);
        walksRead++;
        if (walk) for (const q of walk) pts.push(q);
      }
      if (pts.length > before) o = outline(fs, { ...opts, keep: pts });
    }
    for (const k of Object.keys(totals)) totals[k] += o.stats[k];
    if (!o.polys.length) {
      without.push(park.id);
      continue;
    }
    parks.push({ id: park.id, name: park.name, agency: park.agency, bbox: o.bbox, polys: o.polys });
  }
  return { file: { format: 1, region, built: new Date().toISOString(), parks }, without, totals: { ...totals, walksRead } };
}

// Google encoded polyline (precision 5, latitude first, as hikes.mjs `encodePolyline` writes it)
// to [lon, lat] points.
export function decodePolyline(str) {
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (let k = 0; k < 2; k++) {
      let shift = 0, result = 0, b;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += d;
      else lon += d;
    }
    pts.push([lon / 1e5, lat / 1e5]);
  }
  return pts;
}

// A park's kind, from its own name first, then PAD-US's designation code. Null when neither says.
const NAMED_TYPES = [
  "National Recreation Area", "National Wildlife Refuge", "National Historical Park", "National Historic Site", "National Seashore", "National Monument", "National Forest", "National Park",
  "State Historic Park", "State Recreation Area", "State Natural Reserve", "State Beach", "State Forest", "State Park", "State Reserve",
  "Open Space Preserve", "Regional Preserve", "Regional Park", "Regional Shoreline", "County Park", "Wildlife Area", "Ecological Reserve", "Recreation Area", "Wilderness", "Preserve",
];
const CODED_TYPES = { NP: "National park", NM: "National monument", NF: "National forest", NRA: "National recreation area", NWR: "National wildlife refuge", WA: "Wilderness", SP: "State park", SW: "State wilderness", SREC: "State recreation area", LP: "Local park" };

export function parkType(name, features = []) {
  const low = name.toLowerCase();
  const named = NAMED_TYPES.find((t) => low.includes(t.toLowerCase()));
  if (named) return named[0] + named.slice(1).toLowerCase();
  // The designation most of its units carry, the biggest unit breaking a tie.
  const acres = new Map();
  for (const f of features) if (CODED_TYPES[f.a.Des_Tp]) acres.set(f.a.Des_Tp, (acres.get(f.a.Des_Tp) ?? 0) + (f.a.GIS_Acres ?? 1));
  const top = [...acres].sort((a, b) => b[1] - a[1])[0];
  return top ? CODED_TYPES[top[0]] : null;
}

// A point inside a polygon: the middle of the widest stretch across it, on nine latitudes.
export function labelPoint(rings) {
  const [, s, , n] = ringBox(rings[0]);
  let best = null;
  for (let k = 1; k <= 9; k++) {
    const y = s + ((n - s) * k) / 10;
    const xs = [];
    for (const ring of rings) for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
      if (ay > y !== by > y) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    // Middle latitudes win over wider stretches near the top or bottom.
    const weight = 1 - Math.abs(k - 5) / 8;
    for (let i = 1; i < xs.length; i += 2) {
      const score = (xs[i] - xs[i - 1]) * weight;
      if (!best || score > best.score) best = { score, point: [(xs[i] + xs[i - 1]) / 2, y] };
    }
  }
  return (best?.point ?? rings[0][0]).map((v) => +v.toFixed(5));
}

// bbox, label and type on each park of the search file, from its outline and PAD-US units.
export function addParkFields(search, parksFile, features, rows = []) {
  const outlines = new Map(parksFile.parks.map((p) => [p.id, p]));
  for (const { park, features: units } of parkUnits(search.parks, features, rows)) {
    const o = outlines.get(park.id);
    park.bbox = o?.bbox ?? null;
    park.label = o ? labelPoint(o.polys[0]) : null;
    park.type = parkType(park.name, units);
  }
}
