// Curated hikes (job 2.4). Two phases, kept apart on purpose:
//   resolve: turn the agency's words into points (overlay points first, then names in OSM), with
//     no distance from the agency and no routing, and list what did not resolve cleanly (the
//     sheet the pointing pass works from);
//   route and compare: route the resolved points along the trail graph, preferring the trails the
//     agency names, read the shape, and compare the walked distance with the agency's figure on
//     the agency's own basis.
// The geometry is never stored: build-region routes the same waypoints.
import { components, edgeCoords, haversine, route, snaps } from "./graph.mjs";
import { findPlaces, normalize } from "./places.mjs";

export const TOLERANCE = 0.1;
const MILE_KM = 1.609344;
const SHAPES = new Set(["loop", "lollipop", "out-and-back", "point-to-point"]);
const BASES = new Set(["one way", "round trip", "loop"]);
const SNAP_START_M = 400; // how far a trailhead may sit from a trail
const SNAP_M = 800; // how far an end or via place may sit from a trail (a waterfall, a meadow)
const OFF_NAMED = 1.6; // cost factor on trails the agency does not name, when it names some
const REUSE = 1.8; // cost factor on edges a loop has already used
const CONNECTOR = 1.5; // cost factor on road connectors, so trails win ties
const SAME_PLACE_M = 300; // two points closer than this are one place
const ACCESS_KINDS = ["trailhead", "parking", "visitor"];
const DESTINATION_KINDS = ["waterfall", "peak", "water", "viewpoint", "beach", "cliff", "cape", "tree", "spring", "cave_entrance", "volcano", "hot_spring", "attraction", "lighthouse", "tower", "bridge"];
// Words that make a via a trail rather than a place ("Snow Creek Trail junction").
const TRAILISH = /\b(trail|trails|fire road|road|junction|jct|connector|cutoff|loop)\b/i;
// Phrases around a place name in an end ("crest of Sweeney Ridge", "end of the Lady Bug Trail").
const AROUND = /^(the\s+)?(top|crest|summit|end|base|foot|edge|head|bottom|brink|rim|far end|end point)\s+of\s+(the\s+)?/i;
const FEDERAL = new Set(["National Park Service", "USDA Forest Service", "Bureau of Land Management"]);

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};
// The agency's own site: the host of its page in parks.yml, or a subdomain of it ("home.nps.gov"
// for "www.nps.gov"). Hosts are compared whole, so "dmv.ca.gov" is not "parks.ca.gov".
const bare = (host) => (host ? host.replace(/^www\./, "") : null);
const sameSite = (host, agencyHost) => !!host && !!agencyHost && (bare(host) === bare(agencyHost) || bare(host).endsWith(`.${bare(agencyHost)}`));
const isNps = (host) => sameSite(host, "nps.gov");
const clean = (s) => String(s ?? "").replace(/\s*[\u2013\u2014]\s*/g, ", ").replace(/\s+/g, " ").trim();
export const slug = (s) => normalize(s).replace(/ /g, "-");
export const keyOf = (park, name) => `${park}/${slug(name ?? "")}`;
const near = (a, b) => haversine(a[0], a[1], b[0], b[1]);

// Problems with one candidate against SCHEMA.md. Fatal ones stop it being routed.
export function validate(c, parksById, group) {
  const fatal = [];
  const minor = [];
  const park = parksById.get(c.park);
  if (!c.name) fatal.push("no name");
  if (!park) fatal.push(`unknown park "${c.park}"`);
  else if (group && park.group !== group) minor.push(`park ${c.park} belongs to group ${park.group}`);
  const host = hostOf(c.url);
  if (!host) fatal.push("no agency url");
  else if (/alltrails/i.test(c.url)) fatal.push("alltrails url");
  else if (park) {
    const ok = sameSite(host, hostOf(park.url)) || (FEDERAL.has(park.agency) && sameSite(host, "recreation.gov"));
    if (!ok) fatal.push(`url ${host} is not the agency's site (${hostOf(park.url)})`);
  }
  const d = c.distance;
  if (!d || typeof d.value !== "number" || !(d.value > 0)) fatal.push("no distance value");
  else if (!["mi", "km"].includes(d.unit)) fatal.push(`distance unit "${d?.unit}"`);
  else if (!BASES.has(d.basis)) fatal.push(`distance basis "${d?.basis}"`);
  if (!SHAPES.has(c.shape)) fatal.push(`shape "${c.shape}"`);
  if (!c.trailhead?.name && !c.trailhead?.point) fatal.push("no trailhead");
  if (!Array.isArray(c.facts) || !c.facts.length) minor.push("no facts");
  if (c.quote && !isNps(host)) minor.push("quote from a site other than nps.gov is dropped");
  for (const [k, v] of Object.entries(c)) if (typeof v === "string" && /[\u2013\u2014]/.test(v)) minor.push(`dash in ${k}`);
  return { fatal, minor };
}

const agencyKm = (d) => d.value * (d.unit === "mi" ? MILE_KM : 1);

// "Big Stump Loop Trail" is "Big Stump Trail" on the map; "Turtle Back Nature Trail" is "Turtle Back".
const baseName = (n) => n.replace(/\s+(loop trail|loop|nature trail|self guided trail|interpretive trail|trail loop|trails|trail)$/, "").trim();
function namesMatching(g, wanted) {
  const want = [...new Set(wanted.map(normalize).filter(Boolean).flatMap((w) => [w, baseName(w)]).filter((w) => w.length > 3))];
  const set = new Set();
  if (!want.length) return set;
  g.names.forEach((n, i) => {
    const k = normalize(n);
    if (!k) return;
    for (const w of want) {
      if (k === w || k === `${w} trail` || w === `${k} trail` || k.startsWith(`${w} `) || (w.length > 6 && k.includes(w))) set.add(i);
    }
  });
  return set;
}

// Snap every waypoint onto one connected piece of the graph, least total snap distance.
function snapAll(g, points) {
  const lists = points.map((p, i) => snaps(g, p[0], p[1], i === 0 ? SNAP_START_M : SNAP_M));
  const missing = lists.findIndex((l) => !l.length);
  if (missing >= 0) return { error: missing === 0 ? `the trailhead is over ${SNAP_START_M} m from any trail` : `waypoint ${missing + 1} is over ${SNAP_M} m from any trail` };
  const pieces = new Map();
  lists.forEach((l, i) => {
    for (const s of l) {
      if (!pieces.has(s.comp)) pieces.set(s.comp, { total: 0, snaps: new Array(points.length).fill(null) });
      const entry = pieces.get(s.comp);
      if (!entry.snaps[i]) {
        entry.snaps[i] = s;
        entry.total += s.distanceM;
      }
    }
  });
  let best = null;
  for (const v of pieces.values()) if (v.snaps.every(Boolean) && (!best || v.total < best.total)) best = v;
  if (!best) return { error: "the points sit on trails that do not connect (a road between them?)" };
  return { snaps: best.snaps };
}

// The named trail as the map draws it near a point: edges carrying the agency's trail names
// that connect, through each other, to one within 400 m.
function namedCluster(g, named, start, comp) {
  const { of } = components(g);
  const close = (v) => haversine(g.vertexLon[v] / 1e6, g.vertexLat[v] / 1e6, start[0], start[1]);
  const edges = new Set();
  const stack = [];
  for (let e = 0; e < g.E; e++) {
    if (!named.has(g.edgeName[e]) || of[g.edgeFrom[e]] !== comp) continue;
    if (close(g.edgeFrom[e]) <= 400 || close(g.edgeTo[e]) <= 400) {
      edges.add(e);
      stack.push(e);
    }
  }
  while (stack.length) {
    const e = stack.pop();
    for (const v of [g.edgeFrom[e], g.edgeTo[e]]) {
      for (let i = g.adjStart[v]; i < g.adjStart[v + 1]; i++) {
        const f = g.adj[i];
        if (!edges.has(f) && named.has(g.edgeName[f])) {
          edges.add(f);
          stack.push(f);
        }
      }
    }
  }
  return edges;
}

function degrees(g, edges) {
  const deg = new Map();
  for (const e of edges) for (const v of [g.edgeFrom[e], g.edgeTo[e]]) deg.set(v, (deg.get(v) ?? 0) + 1);
  return deg;
}

function clusterDistances(g, edges, from) {
  const dist = new Map([[from, 0]]);
  const queue = [[0, from]];
  while (queue.length) {
    queue.sort((a, b) => b[0] - a[0]);
    const [d, u] = queue.pop();
    if (d > dist.get(u)) continue;
    for (let i = g.adjStart[u]; i < g.adjStart[u + 1]; i++) {
      const e = g.adj[i];
      if (!edges.has(e)) continue;
      const v = g.edgeFrom[e] === u ? g.edgeTo[e] : g.edgeFrom[e];
      const nd = d + g.edgeLength[e];
      if (nd < (dist.get(v) ?? Infinity)) {
        dist.set(v, nd);
        queue.push([nd, v]);
      }
    }
  }
  return dist;
}

const vertexPoint = (g, v) => [g.vertexLon[v] / 1e6, g.vertexLat[v] / 1e6];

function entryVertex(g, edges, start) {
  let best = null;
  for (const e of edges) for (const v of [g.edgeFrom[e], g.edgeTo[e]]) {
    const d = near(vertexPoint(g, v), start);
    if (!best || d < best.d) best = { v, d };
  }
  return best?.v ?? null;
}

// The far end of the named trail from a point, wherever the map puts it, or null.
function farEnd(g, named, from, comp) {
  const cluster = namedCluster(g, named, from, comp);
  const entry = cluster.size ? entryVertex(g, cluster, from) : null;
  if (entry === null) return null;
  const dist = clusterDistances(g, cluster, entry);
  const far = [...dist.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  return far === entry ? null : vertexPoint(g, far);
}

// The single cycle the named trail forms, as its edges, or null (no cycle, or several).
function singleCycle(g, edges) {
  const core = new Set(edges);
  const deg = degrees(g, core);
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of [...core]) {
      if (deg.get(g.edgeFrom[e]) === 1 || deg.get(g.edgeTo[e]) === 1) {
        core.delete(e);
        deg.set(g.edgeFrom[e], deg.get(g.edgeFrom[e]) - 1);
        deg.set(g.edgeTo[e], deg.get(g.edgeTo[e]) - 1);
        changed = true;
      }
    }
  }
  if (!core.size) return null;
  for (const e of core) for (const v of [g.edgeFrom[e], g.edgeTo[e]]) if (deg.get(v) !== 2 && g.edgeFrom[e] !== g.edgeTo[e]) return null;
  return core;
}

// The trailhead or parking nearest the named trails inside the park, for a start too generic
// to look up ("main parking lot", "Visitor Center").
function accessNearTrails(g, places, named, box) {
  if (!named.size) return null;
  const pts = [];
  for (let e = 0; e < g.E; e++) {
    if (!named.has(g.edgeName[e])) continue;
    for (const v of [g.edgeFrom[e], g.edgeTo[e]]) {
      const p = vertexPoint(g, v);
      if (p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]) pts.push(p);
    }
  }
  if (!pts.length) return null;
  let best = null;
  for (const p of places.places) {
    if (p.kind !== "trailhead" && p.kind !== "parking") continue;
    const q = p.points[0];
    if (q[0] < box[0] || q[0] > box[2] || q[1] < box[1] || q[1] > box[3]) continue;
    let d = Infinity;
    for (const t of pts) d = Math.min(d, near(q, t));
    const key = d + (p.kind === "trailhead" ? 0 : 75); // a trailhead beats a parking lot 75 m nearer
    if (d <= 400 && (!best || key < best.key)) best = { key, name: p.name ?? `${p.kind === "trailhead" ? "Trailhead" : "Parking"} (unnamed in OSM)`, kind: p.kind, osm: p.osm, point: q };
  }
  if (!best) return null;
  const { key, ...rest } = best;
  return rest;
}

// The best place for a name, and whether another equally good one lies elsewhere.
function lookup(places, name, opts) {
  const all = findPlaces(places, name, opts);
  if (!all.length) return null;
  const best = all[0];
  const rivals = all.filter((p) => p !== best && Math.abs(p.score - best.score) < 1e-9 && near(p.point, best.point) > SAME_PLACE_M);
  return { ...best, rivals: rivals.length };
}

// A trailhead from the agency's words: among trailheads, parking and visitor centres first, then
// any place; the whole name first, then its parts ("Main Parking and Trailhead, Wolverton Road").
function findTrailhead(places, name, box) {
  const parts = [name, ...name.split(/\s*(?:,|\/|;|\(|\)|\bor\b|\band\b|\bat\b|\bnear\b|\boff\b|\bon\b)\s*/i)]
    .map((x) => x.replace(/^(the\s+)?(parking (area|lot)|lot|pullout|turnout)\s+(on|at|near|by|off|before|beyond)\s+(the\s+)?/i, "").trim())
    .filter((x) => x.length > 2);
  const accessOnly = /\b(parking|lot|trailhead|staging|pullout|turnout|entrance|area)\b/i.test(name);
  for (const only of accessOnly ? [ACCESS_KINDS] : [ACCESS_KINDS, null]) {
    for (const part of [...new Set(parts)]) {
      const p = lookup(places, part, { box, trailhead: true, only, prefer: ACCESS_KINDS });
      if (p && (only || p.score >= 0.6)) return { ...p, loose: p.score < 1 };
    }
  }
  return null;
}

// An overlay reference to a point: { osm: "n123" | "w123" | "r123" } or { point: [lon, lat] }.
function overlayPoint(ref, places, g) {
  if (!ref) return null;
  if (Array.isArray(ref.point) && ref.point.length === 2) return { point: ref.point, osm: "overlay point", osmName: null };
  if (typeof ref.osm === "string") {
    const p = places.byOsm.get(ref.osm);
    if (p) return { point: p.points[0], osm: ref.osm, osmName: p.name };
    if (/^w\d+$/.test(ref.osm)) {
      // A trail way from the lookup: its middle vertex.
      const id = Number(ref.osm.slice(1));
      const verts = [];
      for (let e = 0; e < g.E; e++) if (g.edgeWay[e] === id) verts.push(g.edgeFrom[e], g.edgeTo[e]);
      if (verts.length) return { point: vertexPoint(g, verts[Math.floor(verts.length / 2)]), osm: ref.osm, osmName: null };
    }
    const j = ref.osm.match(/^j:(-?[\d.]+),(-?[\d.]+)$/);
    if (j) return { point: [Number(j[1]), Number(j[2])], osm: ref.osm, osmName: null };
  }
  return null;
}

// Phase 1. Points for a candidate from the overlay and the agency's words. No agency distance and
// no routing. Returns { ok, trailhead, end, via, trailNames, named, points, loopMode, issues }.
export function resolve(c, ctx, overlay = null) {
  const { g, places, extents } = ctx;
  const issues = [];
  // A part the curator marked unresolved (checked the agency's words against the map and could
  // not confirm a point) is a miss with the curator's reason; never looked up by name instead.
  // Unpinned vias filed under via_unresolved only stop the name lookup for vias.
  const unresolvedRef = (ref) => ref && typeof ref === "object" && !ref.osm && !ref.point && /^unresolved/i.test(String(ref.source ?? ""));
  if (overlay) {
    const parts = [["trailhead", overlay.trailhead], ["end", overlay.end], ...(overlay.via ?? []).map((v) => ["via", v])];
    const u = parts.find(([, ref]) => unresolvedRef(ref));
    if (u) return { ok: false, curator: true, issues: [{ part: u[0], note: `curator could not pin the ${u[0]}: ${String(u[1].source).replace(/^unresolved,?\s*/i, "")}` }] };
  }
  // Vias the curator could not pin (via_unresolved), or a loop marked unresolved: no name lookup.
  const loopUnresolved = !!overlay && unresolvedRef(overlay.loop);
  const viaLookupOff = !!overlay && !overlay.via && ((Array.isArray(overlay.via_unresolved) && overlay.via_unresolved.length > 0) || loopUnresolved);
  const curatorViaNote = viaLookupOff ? String((loopUnresolved ? overlay.loop : overlay.via_unresolved.find((v) => v?.source))?.source ?? "unresolved").replace(/^unresolved,?\s*/i, "") : null;
  const ext = extents[c.park]?.box;
  if (!ext) return { ok: false, issues: [{ part: "park", note: "the park has no PAD-US extent" }] };
  const box = [ext[0] - 0.03, ext[1] - 0.03, ext[2] + 0.03, ext[3] + 0.03];
  const loop = c.shape === "loop" || c.shape === "lollipop";
  const trailNames = [...(c.trails ?? [])];
  const early = namesMatching(g, [...trailNames, c.name]);

  // Trailhead.
  let trailhead;
  const ot = overlayPoint(overlay?.trailhead, places, g);
  if (overlay?.trailhead && !ot) issues.push({ part: "trailhead", note: `overlay reference ${JSON.stringify(overlay.trailhead)} not found` });
  if (ot) trailhead = { name: c.trailhead.name ?? null, ...ot, source: overlay.trailhead.source ?? null };
  else if (c.trailhead.point) trailhead = { name: c.trailhead.name ?? null, point: c.trailhead.point, osm: "agency point", osmName: null };
  else {
    const th = findTrailhead(places, c.trailhead.name, box);
    if (th) {
      trailhead = { name: c.trailhead.name, point: th.point, osm: th.osm, osmName: th.name };
      if (th.loose) issues.push({ part: "trailhead", note: `"${c.trailhead.name}" matched loosely: OSM "${th.name}" (${th.osm})` });
      if (th.rivals) issues.push({ part: "trailhead", note: `"${c.trailhead.name}" matches ${th.rivals + 1} places; the first was taken (${th.osm})` });
    } else {
      const fallback = accessNearTrails(g, places, early, box);
      if (!fallback) return { ok: false, issues: [...issues, { part: "trailhead", note: `"${c.trailhead.name}" not found in OSM, and no trailhead or parking lies by the named trails` }] };
      trailhead = { name: c.trailhead.name, point: fallback.point, osm: fallback.osm, osmName: fallback.name };
      issues.push({ part: "trailhead", note: `"${c.trailhead.name}" not found by name; the trailhead or parking nearest the named trails was taken: ${fallback.name} (${fallback.osm})` });
    }
  }

  // Vias, in order, each nearest the point before it.
  const via = [];
  if (overlay?.via) {
    for (const ref of overlay.via) {
      const p = overlayPoint(ref, places, g);
      if (p) via.push({ name: ref.name ?? null, ...p, source: ref.source ?? null });
      else issues.push({ part: "via", note: `overlay reference ${JSON.stringify(ref)} not found` });
    }
  } else if (viaLookupOff) {
    issues.push({ part: "via", note: `curator could not pin the vias: ${curatorViaNote}` });
  } else {
    let last = trailhead.point;
    for (const name of c.via ?? []) {
      const junction = /\b(junction|jct|intersection)\b/i.test(name);
      if (junction || (TRAILISH.test(name) && !/\b(lake|falls?|peak|point|bridge|meadow|beach|grove|spring|creek|river)\b/i.test(name.replace(new RegExp(TRAILISH.source, "gi"), "")))) {
        trailNames.push(name.replace(/\s*\b(junction|jct|intersection)\b.*$/i, "").trim());
        if (junction) issues.push({ part: "via", note: `"${name}" is a junction; only its trail name is used, a point would pin it` });
        continue;
      }
      const p = lookup(places, name, { box, near: last });
      if (!p) {
        issues.push({ part: "via", note: `"${name}" not found in OSM` });
        continue;
      }
      if (p.rivals) issues.push({ part: "via", note: `"${name}" matches ${p.rivals + 1} places; the nearest was taken (${p.osm})` });
      if (loop && near(p.point, trailhead.point) < SAME_PLACE_M) {
        issues.push({ part: "via", note: `"${name}" sits at the trailhead, so it does not shape the loop` });
        continue;
      }
      via.push({ name, point: p.point, osm: p.osm, osmName: p.name });
      last = p.point;
    }
  }
  trailNames.push(c.name); // the hike's own name is often its trail's name
  const named = namesMatching(g, trailNames);

  const first = snapAll(g, [trailhead.point]);
  if (first.error) return { ok: false, trailhead, issues: [...issues, { part: "trailhead", note: first.error }] };
  const comp = first.snaps[0].comp;

  // End, or the loop's shape.
  let end = null;
  let points;
  let loopMode = null;
  if (loop) {
    const cluster = overlay?.via ? new Set() : namedCluster(g, named, trailhead.point, comp);
    const cycle = cluster.size ? singleCycle(g, cluster) : null;
    if (overlay?.via?.length) {
      points = [trailhead.point, ...via.map((v) => v.point), trailhead.point];
      loopMode = "overlay places";
    } else if (cycle) {
      const entry = entryVertex(g, cycle, trailhead.point);
      const dist = clusterDistances(g, cycle, entry);
      const far = [...dist.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      const start = c.shape === "loop" ? vertexPoint(g, entry) : trailhead.point;
      let farPoint = vertexPoint(g, far);
      if (far === entry) {
        // A loop drawn as one closed way has a single vertex: aim for the middle of its line.
        const longest = [...cycle].reduce((a, b) => (g.edgeLength[b] > g.edgeLength[a] ? b : a));
        const line = edgeCoords(g, longest);
        const mid = Math.floor(line.length / 4) * 2;
        farPoint = [line[mid], line[mid + 1]];
      }
      points = [start, farPoint, start];
      loopMode = c.shape === "loop" ? "the named trail's own loop, from where it nears the trailhead" : "out to the named trail's loop and round it";
    } else if (via.length) {
      points = [trailhead.point, ...via.map((v) => v.point), trailhead.point];
      loopMode = "via places";
      if (via.length === 1) issues.push({ part: "loop", note: "the loop's direction rests on one place; a second place on the far side would pin it" });
    } else if (viaLookupOff) {
      return { ok: false, curator: true, trailhead, issues: [...issues, { part: "loop", note: `curator could not pin the loop's places: ${curatorViaNote}` }] };
    } else {
      return { ok: false, trailhead, issues: [...issues, { part: "loop", note: "no places set the loop's direction, and the named trails form no single loop on the map" }] };
    }
  } else {
    const oe = overlayPoint(overlay?.end, places, g);
    if (overlay?.end && !oe) issues.push({ part: "end", note: `overlay reference ${JSON.stringify(overlay.end)} not found` });
    if (oe) end = { name: c.end ?? null, ...oe, source: overlay.end.source ?? null };
    else if (c.end) {
      for (const name of [c.end, c.end.replace(AROUND, "")]) {
        const p = lookup(places, name, { box, near: trailhead.point, prefer: DESTINATION_KINDS });
        if (p) {
          end = { name: c.end, point: p.point, osm: p.osm, osmName: p.name };
          if (p.rivals) issues.push({ part: "end", note: `"${c.end}" matches ${p.rivals + 1} places; the nearest the trailhead was taken (${p.osm})` });
          break;
        }
      }
      if (!end && AROUND.test(c.end)) trailNames.push(c.end.replace(AROUND, ""));
    }
    if (!end) {
      const far = farEnd(g, namesMatching(g, trailNames), trailhead.point, comp);
      if (!far) return { ok: false, trailhead, issues: [...issues, { part: "end", note: c.end ? `"${c.end}" not found in OSM, and the named trail has no far end near the trailhead` : "no end place, and the named trail has no far end near the trailhead" }] };
      end = { name: c.end ?? null, point: far, osm: "far end of the named trail", osmName: null };
      issues.push({ part: "end", note: c.end ? `"${c.end}" not found in OSM; the named trail's far end was taken` : "no end named; the named trail's far end was taken" });
    }
    // An end at the start means OSM's trailhead of that name is the trail's far end (Four Mile
    // Trailhead sits at Glacier Point): start from the other end of the named trail.
    if (!ot && !c.trailhead.point && near(end.point, trailhead.point) < SAME_PLACE_M) {
      const other = farEnd(g, named, end.point, comp);
      if (!other || near(other, end.point) < SAME_PLACE_M) return { ok: false, trailhead, issues: [...issues, { part: "trailhead", note: "the trailhead and the end resolve to one place" }] };
      issues.push({ part: "trailhead", note: `"${c.trailhead.name}" resolves next to the end (${trailhead.osmName}); the named trail's other end was taken` });
      trailhead = { ...trailhead, point: other, osm: "far end of the named trail" };
    }
    points = [trailhead.point, ...via.map((v) => v.point), end.point];
  }

  const snapped = snapAll(g, points);
  if (snapped.error) return { ok: false, trailhead, end, via, points, issues: [...issues, { part: "connect", note: snapped.error }] };
  // Route with exactly the trail names stored (build-region routes the stored list again).
  const finalNames = [...new Set(trailNames)];
  return { ok: true, trailhead, end, via, trailNames: finalNames, named: namesMatching(g, finalNames), points, snaps: snapped.snaps, loopMode, issues };
}

// Route legs through the snapped waypoints. Loops pay to reuse an edge, so they come back
// another way when there is one.
function routeLegs(g, snapsList, { named, loop }) {
  const used = new Map();
  const weight = (e) => (named.size && !named.has(g.edgeName[e]) ? OFF_NAMED : 1) * (loop && used.has(e) ? REUSE : 1) * ((g.edgeKind[e] & 7) === 7 ? CONNECTOR : 1);
  const legs = [];
  for (let i = 1; i < snapsList.length; i++) {
    const r = route(g, snapsList[i - 1], snapsList[i], Infinity, weight);
    if (!r) return { error: `no route for leg ${i}` };
    legs.push(r);
    for (const e of r.edges) used.set(e, (used.get(e) ?? 0) + 1);
  }
  const lengthM = legs.reduce((a, r) => a + r.lengthM, 0);
  // Shape the route makes: of the distinct length it covers, the share walked more than once,
  // each edge counted only over the stretch actually walked (a snap edge is partly walked). An
  // out-and-back covers every stretch twice (share 1), a loop once (share 0), a lollipop its
  // stick twice.
  const cover = new Map(); // edge -> list of [from, to] passes
  for (const r of legs) for (const [e, a, b] of r.parts) {
    if (!cover.has(e)) cover.set(e, []);
    cover.get(e).push([a, b]);
  }
  let distinct = 0;
  let again = 0;
  for (const passes of cover.values()) {
    // Union of the passes, and the length covered by two or more of them.
    const ev = [];
    for (const [a, b] of passes) if (b > a) ev.push([a, 1], [b, -1]);
    ev.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
    let depth = 0;
    let last = 0;
    for (const [x, d] of ev) {
      if (depth >= 1) distinct += x - last;
      if (depth >= 2) again += x - last;
      depth += d;
      last = x;
    }
  }
  let roadM = 0;
  for (const e of used.keys()) if ((g.edgeKind[e] & 7) === 7) roadM += g.edgeLength[e];
  const coords = [];
  for (const r of legs) for (let i = coords.length ? 2 : 0; i < r.coords.length; i++) coords.push(r.coords[i]);
  return {
    legs,
    coords,
    edges: legs.flatMap((r) => r.edges),
    lengthM,
    roadM,
    reusedShare: distinct > 0 ? Math.min(1, again / distinct) : 0,
    upM: legs.reduce((a, r) => a + r.upM, 0),
    downM: legs.reduce((a, r) => a + r.downM, 0),
    trailNames: [...new Set(legs.flatMap((r) => r.edges.map((e) => g.names[g.edgeName[e]]).filter(Boolean)))],
  };
}

// Route a curated hike's stored waypoints again (build-region, job 2.7): the same snapping and
// weighting as the curation run, so the walk and its length come out the same.
export function routeWaypoints(g, waypoints, { trails = [], shape }) {
  const snapped = snapAll(g, waypoints);
  if (snapped.error) return { error: snapped.error };
  const loop = shape === "loop" || shape === "lollipop";
  return routeLegs(g, snapped.snaps, { named: namesMatching(g, trails), loop });
}

function describe(c, resolved) {
  if (c.quote && isNps(hostOf(c.url))) return { text: clean(c.quote), source: "National Park Service" };
  const th = c.trailhead.name ?? resolved.trailhead.osmName ?? "the trailhead";
  const end = resolved.end?.name;
  const via = resolved.via.map((v) => v.name).filter(Boolean);
  const past = via.length ? ` past ${via.length > 1 ? `${via.slice(0, -1).join(", ")} and ${via.at(-1)}` : via[0]}` : "";
  const first = {
    "out-and-back": `An out-and-back walk from ${th}${past}${end ? ` to ${end}` : ""}.`,
    "point-to-point": `A one-way walk from ${th}${past}${end ? ` to ${end}` : ""}.`,
    loop: `A loop from ${th}${past}.`,
    lollipop: `A lollipop loop from ${th}${past}.`,
  }[c.shape];
  const facts = (c.facts ?? []).slice(0, 2).map((f) => {
    const s = clean(f).replace(/[.;,:]+$/, "");
    return s ? `${s[0].toUpperCase()}${s.slice(1)}.` : "";
  }).filter(Boolean);
  return { text: [first, ...facts].join(" "), source: null };
}

// Phase 2. One candidate to { hike } or { miss }. ctx: { g, places, parksById, extents }.
export function curateOne(c, ctx, overlay = null) {
  const park = ctx.parksById.get(c.park);
  const km = agencyKm(c.distance);
  const miss = (reason, extra = {}) => ({ miss: { name: c.name, park: c.park, url: c.url, agencyKm: +km.toFixed(2), basis: c.distance.basis, shape: c.shape, reason, overlay: !!overlay, notes: c.notes ?? null, ...extra } });
  const r = resolve(c, ctx, overlay);
  if (!r.ok) return miss(r.curator ? r.issues.at(-1).note : `unresolved: ${r.issues.at(-1).note}`, { trailhead: r.trailhead ?? null, issues: r.issues });
  const loop = c.shape === "loop" || c.shape === "lollipop";
  const legs = routeLegs(ctx.g, r.snaps, { named: r.named, loop });
  if (legs.error) return miss(legs.error, { trailhead: r.trailhead, waypoints: r.points });

  const oneWayM = legs.lengthM;
  const walkedM = c.shape === "out-and-back" ? 2 * oneWayM : oneWayM;
  const comparedM = c.distance.basis === "one way" && !loop ? oneWayM : walkedM;
  const off = (comparedM / 1000 - km) / km;
  const routedShape = !loop ? c.shape : legs.reusedShare < 0.05 ? "loop" : legs.reusedShare < 0.9 ? "lollipop" : "out-and-back";
  const summary = {
    agencyKm: +km.toFixed(2),
    routedKm: +(walkedM / 1000).toFixed(2),
    offPct: +(off * 100).toFixed(1),
    routedShape,
    roadKm: +(legs.roadM / 1000).toFixed(2),
    trailsWalked: legs.trailNames.slice(0, 12),
  };
  const extra = { trailhead: r.trailhead, waypoints: r.points, issues: r.issues, ...summary };
  if (comparedM / 1000 > 2.5 * km) return miss(`route detours to ${summary.routedKm} km against the agency's ${summary.agencyKm} km: the places do not connect directly`, extra);
  if (Math.abs(off) > TOLERANCE) return miss(`routed ${summary.routedKm} km is ${summary.offPct}% from the agency's ${summary.agencyKm} km (${c.distance.basis})`, extra);
  if (loop && routedShape === "out-and-back") return miss("the loop routes as an out-and-back (no second way round found)", extra);

  const d = describe(c, r);
  return {
    hike: {
      id: `c-${c.park}-${slug(c.name)}`,
      name: clean(c.name),
      park: c.park,
      agency: park.agency,
      url: c.url,
      distance: { value: c.distance.value, unit: c.distance.unit, basis: c.distance.basis },
      shape: c.shape,
      ...summary,
      climbM: Math.round(c.shape === "out-and-back" ? legs.upM + legs.downM : legs.upM),
      trailhead: r.trailhead,
      end: r.end,
      via: r.via,
      loopMode: r.loopMode,
      trails: r.trailNames,
      waypoints: r.points.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)]),
      pointsFrom: overlay ? "overlay" : "names",
      issues: r.issues.map((i) => `${i.part}: ${i.note}`),
      gain: c.gain ?? null,
      time: c.time ?? null,
      difficulty: c.difficulty ?? null,
      // Dogs from the agency page, with the sentence that says so (the research's dogs pass).
      dogs: ["yes", "leashed", "no"].includes(c.dogs) ? c.dogs : null,
      dogsSource: ["yes", "leashed", "no"].includes(c.dogs) ? clean(c.dogs_source ?? "") || null : null,
      description: d.text,
      descriptionSource: d.source,
      facts: (c.facts ?? []).map(clean),
      notes: c.notes ?? null,
    },
  };
}
