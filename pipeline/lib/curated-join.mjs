// Curated hikes into the app files (job 2.7): each hike in pipeline/curated/<id>.yml is routed
// again through its stored waypoints and measured like an index hike (terrain profile, climb,
// time, difficulty, park, attractions), keeping the agency's facts, description and dogs.
import { existsSync } from "node:fs";
import { routeWaypoints } from "./curate.mjs";
import { climb, encodePolyline, pointAlong, resample, simplify, closedMetres } from "./hikes.mjs";
import { difficultyFrom, profileAlong, timeOf } from "./hike-build.mjs";
import { lineLength } from "./osm.mjs";
import { readYaml } from "./yaml.mjs";

const PAVED = new Set(["asphalt", "concrete", "paving_stones", "paved", "sett", "concrete:plates"]);
// The agency page outranks OSM proximity: a kind the hike's own facts rule out ("Sheer cliffs, no
// beach access" on Chimney Rock) is dropped from its attractions.
const KIND_WORDS = { beach: "beach(es)?", lake: "lakes?", river: "rivers?", waterfall: "(water)?falls?", cave: "caves?", hot_spring: "hot springs?", peak: "(peak|summit)s?", viewpoint: "(viewpoint|view)s?" };
function deniedKinds(texts) {
  const out = new Set();
  const text = texts.filter(Boolean).join(" . ");
  for (const [kind, w] of Object.entries(KIND_WORDS)) {
    if (new RegExp(`\\bno (${w}) access\\b|\\bno access to (the )?(${w})\\b`, "i").test(text)) out.add(kind);
  }
  return out;
}
const WHEEL = { no: "no", limited: "limited", yes: "yes", designated: "yes" };

// ctx: { g, terrain, ways (trail ways by id), parkingFor, parkAt, attractionsNear,
// parksById (pipeline/curated/parks.yml rows) }.
export async function curatedHikes(path, ctx) {
  if (!existsSync(path)) return { hikes: [], failed: [] };
  const doc = readYaml(path);
  const out = [];
  const failed = [];
  for (const h of doc.hikes ?? []) {
    const r = routeWaypoints(ctx.g, h.waypoints, { trails: h.trails ?? [], shape: h.shape });
    if (r.error) {
      failed.push({ id: h.id, reason: r.error });
      continue;
    }
    const walk = r.coords;
    const p = resample(walk);
    const keys = new Set();
    for (let i = 0; i < p.length; i += 2) keys.add(ctx.terrain.tileOf(p[i], p[i + 1]));
    await ctx.terrain.loadAll([...keys].filter((k) => !ctx.terrain.tiles.has(k)));
    const elev = [];
    for (let i = 0; i < p.length; i += 2) elev.push(ctx.terrain.sampleLoaded(p[i], p[i + 1]));
    const known = elev.filter((e) => e !== null);
    const { gain, loss } = climb(elev);
    const oneWayKm = r.lengthM / 1000;
    const km = h.shape === "out-and-back" ? 2 * oneWayKm : oneWayKm;
    const climbM = h.shape === "out-and-back" ? gain + loss : gain;
    const timeH = known.length ? timeOf(km, climbM) : null;
    const start = [walk[0], walk[1]];
    // OSM ways the walk uses (road connectors carry the road's id and count as OSM ways too).
    const wayIds = [...new Set(r.edges.map((e) => ctx.g.edgeWay[e]).filter((id) => id > 0))];
    const wayList = wayIds.map((id) => ctx.ways.get(id)).filter(Boolean);
    let all = 0, tagged = 0, paved = 0, wyes = 0;
    const wseen = new Set();
    for (const w of wayList) {
      const m = lineLength(w.coords);
      all += m;
      if (w.tags.surface) {
        tagged += m;
        if (PAVED.has(w.tags.surface)) paved += m;
      }
      const wv = WHEEL[w.tags.wheelchair];
      if (wv) {
        wseen.add(wv);
        if (wv === "yes") wyes += m;
      }
    }
    const wheelchair = wseen.has("no") ? "no" : wseen.has("limited") ? "limited" : all > 0 && wyes >= 0.8 * all ? "yes" : null;
    // The agency's own park: the PAD-US unit at the start when it is one of the park row's units,
    // else the row itself for a one-park row (a parking lot on a neighbouring land trust parcel
    // is still Castle Rock State Park); a district-wide row keeps the PAD-US unit, or none.
    const row = ctx.parksById?.get(h.park);
    const unit = ctx.parkAt(start[0], start[1]) ?? (ctx.parkAlong ? ctx.parkAlong([walk]) : null);
    const park = unit && (!row || row.padus?.includes(unit.name)) ? unit : row && !row.parks ? { name: row.name, agency: row.agency } : unit && row && unit.agency === row.agency ? unit : row ? { name: null, agency: row.agency } : unit;
    const lot = ctx.parkingFor(start.map((v) => +v.toFixed(5)));
    let bw = Infinity, bs = Infinity, be = -Infinity, bn = -Infinity;
    for (let i = 0; i < walk.length; i += 2) {
      bw = Math.min(bw, walk[i]);
      be = Math.max(be, walk[i]);
      bs = Math.min(bs, walk[i + 1]);
      bn = Math.max(bn, walk[i + 1]);
    }
    out.push({
      id: h.id,
      name: h.name,
      source: "curated",
      kind: "hike",
      start: start.map((v) => +v.toFixed(5)),
      centre: pointAlong(walk, 0.5).map((v) => +v.toFixed(5)),
      bounds: [bw, bs, be, bn].map((v) => +v.toFixed(5)),
      lengthKm: +oneWayKm.toFixed(2),
      distanceKm: +km.toFixed(2),
      gainM: known.length ? Math.round(gain) : null,
      lossM: known.length ? Math.round(loss) : null,
      climbM: known.length ? Math.round(climbM) : null,
      highM: known.length ? Math.round(known.reduce((a, b) => (b > a ? b : a))) : null,
      lowM: known.length ? Math.round(known.reduce((a, b) => (b < a ? b : a))) : null,
      shape: h.shape,
      walk: "follows",
      pieces: 1,
      timeH: timeH === null ? null : +timeH.toFixed(1),
      difficulty: timeH === null ? null : difficultyFrom(timeH, climbM),
      pavedShare: all > 0 && tagged >= all / 2 ? +(paved / all).toFixed(2) : null,
      park: park?.name ?? null,
      agency: park?.agency ?? h.agency ?? null,
      attractions: (() => {
        const denied = deniedKinds([...(h.facts ?? []), h.notes, h.description]);
        return ctx.attractionsNear([walk]).filter((a) => !denied.has(a.kind));
      })(),
      dogs: h.dogs ?? null, // the agency page, from the research's dogs pass
      dogsSource: h.dogsSource ?? null,
      wheelchair,
      // The trailhead the curation resolved (the agency's point, the curator's pin or OSM's), not
      // the snapped start of the line.
      trailhead: { name: h.trailhead?.name ?? h.trailhead?.osmName ?? null, point: (h.trailhead?.point ?? start).map((v) => +v.toFixed(6)) },
      parking: lot.parking,
      nearestLot: lot.nearestLot,
      ...(closedMetres(wayList) >= 5 && { closedKm: +(closedMetres(wayList) / 1000).toFixed(2) }),
      ways: wayIds,
      geometry: [encodePolyline(simplify(walk, 5))],
      profile: known.length ? { stepM: 20, elevM: profileAlong([simplify(walk, 5)], (x, y) => ctx.terrain.sampleLoaded(x, y), 20) } : null,
      description: h.description ?? null,
      descriptionSource: h.descriptionSource ?? null,
      agencyUrl: h.url ?? null,
      agencyKm: h.agencyKm ?? null,
      distanceBasis: h.distance?.basis ?? null,
      routedKm: +km.toFixed(2),
    });
  }
  return { hikes: out, failed };
}
