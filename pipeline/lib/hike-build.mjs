// The hike index with job 2.3's fixes, and the app's search and geometry files (FORMAT.md).
//   - Gain is measured walking from the start: the end nearer a trailhead, else parking, else
//     the lower end; never the direction OSM drew the line.
//   - Shape is loop, lollipop, out-and-back or point-to-point, read from the hike's own graph
//     (lib/shape.mjs).
//   - Long trails (over 50 km, or part of a long-distance network) are kept, marked
//     kind "long-trail", and are not hikes.
//   - Time is km / 5 + climb / 600 hours; difficulty follows from time and climb.
// Job 2.5 adds the park and agency from the PAD-US unit holding the start, attractions from OSM
// within 150 m of the walk, and dogs and wheelchair from OSM tags on the hike's ways. A value
// OSM does not give stays null (unknown).
import { writeFile } from "node:fs/promises";
import { climb, closedMetres, encodePolyline, MIN_LENGTH_M, normalizeName, pointAlong, resample, simplify } from "./hikes.mjs";
import { nearest, route } from "./graph.mjs";
import { baseName, mergeCandidates } from "./merge.mjs";
import { haversine, lineLength, routeWays, ROUTE_TYPES } from "./osm.mjs";
import { ACCESS_M, segmentsOf, shapeOf } from "./shape.mjs";

export const LONG_TRAIL_KM = 50;
const LONG_NETWORKS = new Set(["nwn", "iwn"]);
const PAVED = new Set(["asphalt", "concrete", "paving_stones", "paved", "sett", "concrete:plates"]);
const PROFILE_STEP_M = 20;

export const timeOf = (km, climbM) => km / 5 + climbM / 600;

// Elevations every `step` metres along a walk's pieces taken end to end (the gap between pieces
// counts nothing), so elevM[i] sits at i * step on the lines. Gaps in the terrain are filled from
// the nearest samples either side; null when no sample has terrain.
export function profileAlong(pieces, elevation, step = 20) {
  const out = [];
  let next = 0; // distance of the next sample from the walk's start
  let walked = 0;
  for (const c of pieces) {
    if (c.length < 2) continue;
    if (!out.length) {
      out.push(elevation(c[0], c[1]));
      next = step;
    }
    for (let i = 2; i < c.length; i += 2) {
      const [ax, ay, bx, by] = [c[i - 2], c[i - 1], c[i], c[i + 1]];
      const seg = lineLength([ax, ay, bx, by]);
      while (seg > 0 && next <= walked + seg) {
        const t = (next - walked) / seg;
        out.push(elevation(ax + (bx - ax) * t, ay + (by - ay) * t));
        next += step;
      }
      walked += seg;
    }
  }
  if (!out.some((e) => e !== null)) return null;
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== null) continue;
    let a = i - 1;
    while (a >= 0 && out[a] === null) a--;
    let b = i + 1;
    while (b < out.length && out[b] === null) b++;
    out[i] = a < 0 ? out[b] : b >= out.length ? out[a] : out[a] + ((out[b] - out[a]) * (i - a)) / (b - a);
  }
  return out.map((e) => Math.round(e));
}
export function difficultyFrom(timeH, climbM) {
  if (timeH < 2 && climbM < 300) return "easy";
  if (timeH > 5 || climbM > 900) return "hard";
  return "moderate";
}

// Route relations that are long trails: over 50 km, in a national or international network, or
// inside a relation that is (a section of the Pacific Crest Trail, say). Their names too, so a
// trail named after one ("Pacific Crest Trail" on a few ways) is a long trail as well.
export function longTrails({ ways, relations }) {
  const lengthKm = new Map();
  for (const rel of relations.values()) {
    if (!ROUTE_TYPES.has(rel.tags.route) && rel.tags.type !== "superroute") continue;
    let m = 0;
    for (const id of routeWays(rel, relations)) {
      const w = ways.get(id);
      if (w) m += lineLength(w.coords);
    }
    lengthKm.set(rel.id, m / 1000);
  }
  const long = new Set();
  for (const [id, km] of lengthKm) {
    const rel = relations.get(id);
    if (km > LONG_TRAIL_KM || LONG_NETWORKS.has(rel.tags.network)) long.add(id);
  }
  // Children of a long trail are sections of it.
  const stack = [...long];
  while (stack.length) {
    const rel = relations.get(stack.pop());
    for (const m of rel?.members ?? []) {
      if (m.type === "r" && relations.has(m.ref) && !long.has(m.ref)) {
        long.add(m.ref);
        stack.push(m.ref);
      }
    }
  }
  const names = new Set();
  for (const id of long) {
    const rel = relations.get(id);
    // Only the trail's own name: "PCT - California Section L" names a section, not a trail.
    if (rel.tags.name && lengthKm.get(id) > LONG_TRAIL_KM) names.add(normalizeName(rel.tags.name));
  }
  return { relations: long, names, lengthKm };
}

const r0 = (v) => (v === null || v === undefined ? null : Math.round(v));
const r1 = (v) => (v === null ? null : +v.toFixed(1));
const r2 = (v) => +v.toFixed(2);
const pt = (p) => [+p[0].toFixed(5), +p[1].toFixed(5)];

// candidates: from collectHikes(). trails: { ways, relations }. terrain: an open Terrain.
// near: { trailhead(lon, lat, m), parking(lon, lat, m) } from lib/access.mjs pointIndex().
// graph: the trail graph (lib/graph.mjs readGraph), to see loops closed by other trails.
// extra: { parkAt(lon, lat), attractionsNear(pieces), parkingFor(start) } for job 2.5's attributes
// and lib/parking.mjs, when given.
// A curated hike's name in one style: title case for the trail names, the words that join them
// ("to", "via", "and") in lowercase after the first word, and "loop" in lowercase as the last
// word only, since "Batteries Loop Trail" is a trail's own name. "Ben Johnson, Return Via Dipsea
// Loop" becomes "Ben Johnson, Return via Dipsea loop". Names from OSM keep their own case.
const JOINERS = new Set(["to", "via", "and"]);
export function hikeTitle(name) {
  const ws = name.split(" ");
  return ws
    .map((w, i) => {
      const low = w.toLowerCase();
      if (i > 0 && (JOINERS.has(low) || (low === "loop" && i === ws.length - 1))) return low;
      return w ? w[0].toUpperCase() + w.slice(1) : w;
    })
    .join(" ");
}

/** Street classes that reach the graph only when closed to cars (osm.mjs CAR_FREE_ROADS). */
const STREET_CLASSES = new Set(["service", "unclassified", "residential", "living_street"]);

/** Street words at the end of a name. "Road" is left out: Marin's fire roads are named that way. */
const STREET_NAME = /\b(avenue|ave|street|st|drive|dr|lane|ln|court|ct|boulevard|blvd|parkway|pkwy|place|pl|circle|terrace)\.?$/i;

/**
 * A way that is a street, not a trail: a street class, or a track that came in with the US Census
 * road import (tiger:cfcc A, roads) under a street's name, such as Hecht Avenue or Bayview Drive.
 * The same import also brought Alta Trail, Miwok Trail and the fire roads, which stay.
 */
const isStreet = (w) =>
  STREET_CLASSES.has(w.tags.highway) || (w.tags.highway === "track" && /^A/.test(w.tags["tiger:cfcc"] ?? "") && STREET_NAME.test(w.tags.name ?? ""));

/**
 * Roads the owner ruled are not hikes (2026-12-09). No tag tells them from Marin's fire roads:
 * Southern Marin Line Road carries the same highway, surface, census class and foot access as Kent
 * Pump Road, and a rule on "Road" names also took Old Stage Road and 19 more trails. So they are
 * named here, each with why. Only hikes built from the index are dropped; curated ones never are.
 */
const NOT_HIKES = new Map([
  ["Sundial Road", "a gravel road to houses on Mount Tamalpais, not a hike (owner, 2026-12-09)"],
  ["Southern Marin Line Road", "a water district service road, not a hike (owner, 2026-12-09)"],
]);

export async function buildIndex(candidates, trails, terrain, near, graph, extra = {}) {
  const { ways } = trails;
  const long = longTrails(trails);
  const access = (lon, lat) => {
    const t = near.trailhead(lon, lat, ACCESS_M);
    if (t) return { kind: "trailhead", m: t.m };
    const p = near.parking(lon, lat, ACCESS_M);
    return p ? { kind: "parking", m: p.m } : null;
  };
  const elevation = (lon, lat) => terrain.sampleLoaded(lon, lat);
  // True when a road connector or link (kind 7 in the graph) touches a vertex within 30 m.
  const roadAt = (lon, lat) => {
    if (!graph) return false;
    const s = nearest(graph, lon, lat, 30);
    if (!s) return false;
    for (const v of [graph.edgeFrom[s.edge], graph.edgeTo[s.edge]]) {
      for (let i = graph.adjStart[v]; i < graph.adjStart[v + 1]; i++) if ((graph.edgeKind[graph.adj[i]] & 7) === 7) return true;
    }
    return (graph.edgeKind[s.edge] & 7) === 7;
  };
  const close = (x0, y0, x1, y1, maxM) => {
    if (!graph || haversine(x0, y0, x1, y1) > maxM) return null;
    const a = nearest(graph, x0, y0, 30);
    const b = nearest(graph, x1, y1, 30);
    if (!a || !b) return null;
    // Other trails only: a road connector does not close a loop.
    const r = route(graph, a, b, maxM, (e) => ((graph.edgeKind[e] & 7) === 7 ? 1e6 : 1));
    return r && r.distanceM <= maxM ? r.coords : null;
  };

  let short = 0;
  let roads = 0;
  const items = [];
  for (const hike of candidates) {
    const wayList = hike.ways.map((id) => ways.get(id)).filter(Boolean);
    // A named street joins the trail graph (job 2.6) but is not a hike by itself: Hecht Avenue
    // listed as an Easy hike (design plan B6). A hiking route relation that runs on
    // such roads stays.
    if (hike.source !== "route" && ((wayList.length && wayList.every(isStreet)) || NOT_HIKES.has(hike.name))) {
      roads++;
      continue;
    }
    items.push({ hike, wayList, park: null });
  }
  const isLongName = (hike) => (hike.source === "route" && long.relations.has(Number(hike.id.slice(1)))) || long.names.has(normalizeName(hike.name));
  // The park of each candidate that shares a base name with another, for the merge.
  const shared = new Map();
  for (const i of items) shared.set(baseName(i.hike.name), (shared.get(baseName(i.hike.name)) ?? 0) + 1);
  if (extra.parkAt) {
    for (const i of items) {
      if (shared.get(baseName(i.hike.name)) < 2 || isLongName(i.hike) || !i.wayList.length) continue;
      const lines = i.wayList.map((w) => w.coords);
      const p = extra.parkAlong?.(lines) ?? extra.parkAt(lines[0][0], lines[0][1]);
      if (p) i.park = `${p.name}|${p.agency ?? ""}`;
    }
  }
  const merged = mergeCandidates(items);
  const work = [];
  for (const { hike, wayList } of merged.items) {
    const segs = segmentsOf(wayList);
    const totalM = segs.reduce((a, s) => a + s.m, 0);
    if (totalM < MIN_LENGTH_M) {
      short++;
      continue;
    }
    work.push({ hike, wayList, segs, totalM, tile: terrain.tileOf(segs[0].coords[0], segs[0].coords[1]).split("/").map(Number) });
  }
  work.sort((a, b) => a.tile[1] - b.tile[1] || a.tile[0] - b.tile[0]);

  const out = [];
  const stats = { short, roads, shapes: {}, simple: 0, fallback: 0, long: 0, samples: 0, missing: 0, closedByGraph: 0 };
  // Strictest tag wins: one stretch where dogs or wheelchairs are not allowed sets the hike.
  const DOGS = { no: "no", leashed: "leashed", yes: "yes", unleashed: "yes", designated: "yes", permissive: "yes" };
  const WHEEL = { no: "no", limited: "limited", yes: "yes", designated: "yes" };
  const fromWays = (wayList, key, map, yesShare) => {
    let all = 0, yes = 0;
    const seen = new Set();
    for (const w of wayList) {
      const m = lineLength(w.coords);
      all += m;
      const v = map[w.tags[key]];
      if (!v) continue;
      seen.add(v);
      if (v === "yes") yes += m;
    }
    if (seen.has("no")) return "no";
    if (seen.has("leashed")) return "leashed";
    if (seen.has("limited")) return "limited";
    return all > 0 && yes >= yesShare * all ? "yes" : null;
  };
  const CACHE_TILES = 1200;
  for (const { hike, wayList, segs, totalM } of work) {
    // Terrain for every segment, then each segment's own climb (used by shapes the walk does
    // not follow exactly).
    const segProfiles = segs.map((s) => resample(s.coords));
    const keys = new Set();
    for (const p of segProfiles) for (let i = 0; i < p.length; i += 2) keys.add(terrain.tileOf(p[i], p[i + 1]));
    await terrain.loadAll([...keys].filter((k) => !terrain.tiles.has(k)));
    for (const k of keys) {
      const tile = terrain.tiles.get(k);
      terrain.tiles.delete(k);
      terrain.tiles.set(k, tile);
    }
    const sh = shapeOf(segs, { access, elevation, roundtrip: hike.tags?.roundtrip, close, route: hike.source === "route", roadAt });
    if (sh.through) stats.through = (stats.through ?? 0) + 1;
    if (sh.linkM !== undefined) stats.closedByGraph++;

    // The walk's profile, every 10 m, pieces end to end.
    const elev = [];
    let walkM = 0;
    for (const piece of sh.walk) {
      walkM += lineLength(piece);
      const p = resample(piece);
      for (let i = 0; i < p.length; i += 2) elev.push(elevation(p[i], p[i + 1]));
    }
    stats.samples += elev.length;
    stats.missing += elev.filter((e) => e === null).length;
    const w = climb(elev);
    const known = elev.filter((e) => e !== null);

    let km;
    let climbM;
    if (sh.simple) {
      stats.simple++;
      if (sh.shape === "out-and-back") [km, climbM] = [2 * walkM, w.gain + w.loss];
      else if (sh.shape === "point-to-point") [km, climbM] = [walkM, w.gain];
      else if (sh.shape === "loop") [km, climbM] = [walkM, w.gain];
      else {
        // Lollipop: up the stick, round the loop, back down the stick (climbing its descents).
        const stick = sh.tails[0];
        const sp = resample(stick);
        const se = [];
        for (let i = 0; i < sp.length; i += 2) se.push(elevation(sp[i], sp[i + 1]));
        const s = climb(se);
        [km, climbM] = [walkM + lineLength(stick), w.gain + s.loss];
      }
    } else {
      stats.fallback++;
      // Per segment: loops count each segment once and half its rises and falls (a closed
      // loop climbs what it descends), dead ends count twice.
      const segClimb = segProfiles.map((p) => {
        const e = [];
        for (let i = 0; i < p.length; i += 2) e.push(elevation(p[i], p[i + 1]));
        return climb(e);
      });
      if (sh.shape === "out-and-back") {
        km = 2 * totalM;
        climbM = segClimb.reduce((a, c) => a + c.gain + c.loss, 0);
      } else {
        km = 0;
        climbM = 0;
        segs.forEach((seg, j) => {
          const c = segClimb[j];
          if (sh.tail[j]) {
            km += 2 * seg.m;
            climbM += c.gain + c.loss;
          } else {
            km += seg.m;
            climbM += (c.gain + c.loss) / 2;
          }
        });
      }
    }
    stats.shapes[sh.shape] = (stats.shapes[sh.shape] ?? 0) + 1;

    const start = [sh.walk[0][0], sh.walk[0][1]];
    const longest = sh.walk.reduce((a, b) => (lineLength(b) > lineLength(a) ? b : a));
    let bw = Infinity, bs = Infinity, be = -Infinity, bn = -Infinity;
    for (const s of segs) for (let i = 0; i < s.coords.length; i += 2) {
      bw = Math.min(bw, s.coords[i]);
      be = Math.max(be, s.coords[i]);
      bs = Math.min(bs, s.coords[i + 1]);
      bn = Math.max(bn, s.coords[i + 1]);
    }
    // Paved share over the hike's ways, when at least half the length carries a surface tag.
    let tagged = 0, paved = 0, all = 0;
    for (const way of wayList) {
      const m = lineLength(way.coords);
      all += m;
      if (way.tags.surface) {
        tagged += m;
        if (PAVED.has(way.tags.surface)) paved += m;
      }
    }
    const isLong =
      totalM / 1000 > LONG_TRAIL_KM ||
      (hike.source === "route" && long.relations.has(Number(hike.id.slice(1)))) ||
      long.names.has(normalizeName(hike.name));
    if (isLong) stats.long++;
    const timeH = known.length ? timeOf(km / 1000, climbM) : null;
    const trailhead = near.trailhead(start[0], start[1], ACCESS_M);
    let park = extra.parkAt ? extra.parkAt(start[0], start[1]) : null;
    // A start on land no public unit holds (a private easement at the forest edge, as at Black
    // Butte) takes the unit holding most of the walk.
    if (!park && extra.parkAlong) {
      park = extra.parkAlong(sh.walk);
      if (park) stats.parkFromWalk = (stats.parkFromWalk ?? 0) + 1;
    }
    const attractions = extra.attractionsNear ? extra.attractionsNear(sh.walk) : [];
    const lot = extra.parkingFor ? extra.parkingFor(pt(start)) : { parking: null, nearestLot: null };
    // Profile every 20 m: every other 10 m sample of each piece, pieces end to end.
    // Along the same 5 m lines the app draws, so the dot and the chart agree.
    const profile = known.length ? profileAlong(sh.walk.map((p) => simplify(p, 5)), elevation, PROFILE_STEP_M) : null;
    out.push({
      id: hike.id,
      name: hike.name,
      source: hike.source,
      kind: isLong ? "long-trail" : "hike",
      start: pt(start),
      centre: pt(pointAlong(longest, 0.5)),
      bounds: [bw, bs, be, bn].map((v) => +v.toFixed(5)),
      lengthKm: r2(totalM / 1000),
      distanceKm: r2(km / 1000),
      gainM: known.length ? r0(w.gain) : null,
      lossM: known.length ? r0(w.loss) : null,
      climbM: known.length ? r0(climbM) : null,
      highM: known.length ? r0(known.reduce((a, b) => (b > a ? b : a))) : null,
      lowM: known.length ? r0(known.reduce((a, b) => (b < a ? b : a))) : null,
      shape: sh.shape,
      walk: sh.simple ? "follows" : "pieces",
      pieces: sh.walk.length,
      timeH: timeH === null ? null : r1(timeH),
      difficulty: timeH === null ? null : difficultyFrom(timeH, climbM),
      pavedShare: all > 0 && tagged >= all / 2 ? +(paved / all).toFixed(2) : null,
      park: park?.name ?? null,
      agency: park?.agency ?? null,
      attractions,
      dogs: fromWays(wayList, "dog", DOGS, 0.5),
      wheelchair: fromWays(wayList, "wheelchair", WHEEL, 0.8),
      trailhead: trailhead ? { name: trailhead.name, point: trailhead.point } : null,
      parking: lot.parking,
      nearestLot: lot.nearestLot,
      ...(hike.mergedIds && { mergedIds: hike.mergedIds }),
      ...(closedMetres(wayList) >= 5 && { closedKm: r2(closedMetres(wayList) / 1000) }),
      ways: hike.ways,
      geometry: sh.walk.map((piece) => encodePolyline(simplify(piece, 5))),
      profile: profile && { stepM: PROFILE_STEP_M, elevM: profile },
    });
    if (terrain.tiles.size > CACHE_TILES) terrain.drop([...terrain.tiles.keys()].slice(0, terrain.tiles.size - CACHE_TILES));
  }
  out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { hikes: out, stats, longNames: [...long.names], merged: merged.groups.filter((g) => out.some((h) => h.id === g.id)) };
}

// norcal-search.json and norcal-geometry.jsonl, as FORMAT.md describes them. Index hikes only
// until job 2.4's curated hikes join in job 2.7. parkUrls: PAD-US unit name -> the agency page
// for it (from pipeline/curated/parks.yml).
export async function writeSearch(region, hikes, files, parkUrls = new Map()) {
  hikes = hikes.map((h) => (h.source === "curated" ? { ...h, name: hikeTitle(h.name) } : h));
  const lines = [];
  const records = [];
  let offset = 0;
  const parks = new Map();
  for (const h of hikes) {
    if (!h.park) continue;
    const key = `${h.park}|${h.agency ?? ""}`;
    if (!parks.has(key)) parks.set(key, { id: `p-${normalizeName(h.park).replace(/ /g, "-")}${h.agency ? "" : "-x"}`, name: h.park, agency: h.agency, url: parkUrls.get(h.park) ?? null, centre: h.start, hikes: 0 });
    if (h.kind === "hike") parks.get(key).hikes++;
  }
  // Two units can share a name in different places; keep ids unique.
  const ids = new Map();
  for (const p of parks.values()) {
    const n = (ids.get(p.id) ?? 0) + 1;
    ids.set(p.id, n);
    if (n > 1) p.id = `${p.id}-${n}`;
  }
  for (const h of hikes) {
    const detail = {
      format: 1,
      id: h.id,
      lines: h.geometry,
      profile: h.profile,
      highM: h.highM,
      lowM: h.lowM,
      description: h.description ?? null,
      descriptionSource: h.descriptionSource ?? null,
      agencyUrl: h.agencyUrl ?? null,
      agencyKm: h.agencyKm ?? null,
      distanceBasis: h.distanceBasis ?? null,
      attractions: h.attractions ?? [],
      ...(h.dogsSource && { dogsSource: h.dogsSource }),
      ways: h.ways,
    };
    const text = JSON.stringify(detail);
    const bytes = Buffer.byteLength(text);
    lines.push(text);
    records.push({
      id: h.id,
      name: h.name,
      kind: h.kind,
      source: h.source,
      curated: h.source === "curated",
      parkId: h.park ? parks.get(`${h.park}|${h.agency ?? ""}`).id : null,
      park: h.park ?? null,
      agency: h.agency ?? null,
      start: h.start,
      centre: h.centre,
      bbox: h.bounds,
      km: h.distanceKm,
      climbM: h.climbM,
      timeH: h.timeH,
      difficulty: h.difficulty,
      shape: h.shape,
      attractions: [...new Set((h.attractions ?? []).map((a) => a.kind))].sort(),
      dogs: h.dogs ?? null,
      wheelchair: h.wheelchair ?? null,
      pavedShare: h.pavedShare,
      trailhead: h.trailhead,
      parking: h.parking,
      nearestLot: h.nearestLot ?? null,
      ...(h.mergedIds && { mergedIds: h.mergedIds }),
      ...(h.closedKm && { closedKm: h.closedKm }),
      detail: [offset, bytes],
    });
    offset += bytes + 1;
  }
  await writeFile(files.geometry, `${lines.join("\n")}\n`);
  const search = { format: 1, region, built: new Date().toISOString(), count: records.length, parks: [...parks.values()].sort((a, b) => a.name.localeCompare(b.name)), hikes: records };
  await writeFile(files.search, JSON.stringify(search));
  return { count: records.length, hikes: records.filter((r) => r.kind === "hike").length, parks: parks.size };
}
