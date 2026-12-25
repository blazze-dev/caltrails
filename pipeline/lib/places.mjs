// Named places from the clipped extract, for turning an agency's words ("Happy Isles", "Vernal
// Fall", "Cataract Falls") into points (job 2.4). osmium exports the features with geometry,
// multipolygon lakes included; each keeps a few representative points.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { haversine } from "./osm.mjs";
import { run } from "./util.mjs";

const FILTERS = [
  "nwr/highway=trailhead",
  "nwr/amenity=parking,ranger_station,shelter",
  "nwr/natural=peak,saddle,spring,beach,cave_entrance,water,tree,volcano,hot_spring,geyser,arch,rock,stone,cliff,ridge,valley,bay,glacier,cape,dune,wetland,meadow,grassland,scree",
  "nwr/waterway=waterfall,river,stream,rapids",
  "nwr/water",
  "nwr/tourism=viewpoint,attraction,picnic_site,camp_site,information,alpine_hut,wilderness_hut,museum",
  "nwr/historic",
  "nwr/man_made=bridge,tower,lighthouse,dam",
  "nwr/place=locality,hamlet,village,town,island,islet,square",
  "nwr/bridge:name",
  "nwr/leisure=park,nature_reserve,picnic_table",
  "nwr/landuse=meadow,reservoir",
  "nwr/boundary=protected_area,national_park",
  "nwr/building=visitor_centre",
];

// Lowercase words in any script, without accents or punctuation; common abbreviations spelled out.
const WORDS = { footbridge: "bridge", mt: "mount", mtn: "mountain", pt: "point", ft: "fort", st: "saint", rd: "road", hwy: "highway", ck: "creek", cr: "creek", jct: "junction", trl: "trail", tr: "trail", lk: "lake", sp: "state park", n: "north", s: "south", e: "east", w: "west" };
export function normalize(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}+/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => WORDS[w] ?? w)
    .filter((w) => w !== "the")
    .join(" ");
}
// Words that say what kind of place a trailhead is, not which one.
const TRAILHEAD_WORDS = new Set(["trailhead", "th", "parking", "lot", "area", "day", "use", "staging", "entrance", "car", "pullout", "turnout", "gate", "main", "lower", "upper"]);
export const coreWords = (norm) => norm.split(" ").filter((w) => !TRAILHEAD_WORDS.has(w)).join(" ");

function kindOf(t) {
  if (t.highway === "trailhead") return "trailhead";
  if (t.amenity === "parking") return "parking";
  if (t.tourism === "information" || t.building === "visitor_centre" || t.amenity === "ranger_station") return "visitor";
  return t.natural ?? t.waterway ?? (t.water ? "water" : null) ?? t.tourism ?? (t.historic ? "historic" : null) ?? t.man_made ?? t.place ?? t.leisure ?? t.landuse ?? t.boundary ?? (t["bridge:name"] ? "bridge" : "other");
}

const KEEP_TAGS = ["highway", "amenity", "natural", "waterway", "water", "tourism", "historic", "man_made", "place", "leisure", "landuse", "information", "ele", "alt_name", "bridge:name", "access", "operator"];
const tagsOf = (t) => Object.fromEntries(KEEP_TAGS.filter((k) => t[k] !== undefined).map((k) => [k, t[k]]));

function samplePoints(geometry) {
  const pts = [];
  const take = (ring, max) => {
    const step = Math.max(1, Math.floor(ring.length / max));
    for (let i = 0; i < ring.length; i += step) pts.push(ring[i]);
  };
  if (geometry.type === "Point") pts.push(geometry.coordinates);
  else if (geometry.type === "LineString") take(geometry.coordinates, 40);
  else if (geometry.type === "Polygon") take(geometry.coordinates[0], 60);
  else if (geometry.type === "MultiPolygon") for (const poly of geometry.coordinates) take(poly[0], 30);
  else if (geometry.type === "MultiLineString") for (const line of geometry.coordinates) take(line, 20);
  return pts.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]);
}

// Export once per clip into work/<id>-places.geojsonl, then read it.
export async function readPlaces(osmPbf, workDir, id) {
  const filtered = `${workDir}/${id}-named.osm.pbf`;
  const out = `${workDir}/${id}-places.geojsonl`;
  if (!existsSync(out) || statSync(out).mtimeMs < statSync(osmPbf).mtimeMs) {
    await run("osmium", ["tags-filter", osmPbf, ...FILTERS, "--overwrite", "--no-progress", "-o", filtered]);
    await run("osmium", ["export", filtered, "-f", "geojsonseq", "--geometry-types=point,linestring,polygon", "-a", "type,id", "--overwrite", "--no-progress", "-o", out]);
  }
  const places = [];
  for await (const line of createInterface({ input: createReadStream(out), crlfDelay: Infinity })) {
    const text = line.replace(/^\x1e/, "");
    if (!text) continue;
    const f = JSON.parse(text);
    const t = f.properties ?? {};
    const name = t.name ?? t["bridge:name"];
    const points = samplePoints(f.geometry);
    if (!points.length) continue;
    if (!name) {
      // Unnamed trailheads and parking still mark where a hike can start.
      const kind = kindOf(t);
      if ((kind === "trailhead" || kind === "parking") && !["private", "no", "customers"].includes(t.access)) {
        places.push({ name: null, norm: "", kind, osm: `${t["@type"]?.[0] ?? "x"}${t["@id"] ?? ""}`, tags: tagsOf(t), points: [points.reduce((a, b) => [a[0] + b[0] / points.length, a[1] + b[1] / points.length], [0, 0])] });
      }
      continue;
    }
    const osm = `${t["@type"]?.[0] ?? "x"}${t["@id"] ?? ""}`;
    const tags = tagsOf(t);
    places.push({ name, norm: normalize(name), kind: kindOf(t), osm, tags, points });
    // OSM lists several names with semicolons ("Vikingsholm Castle;Vikingsholm"): each one is a
    // name the place goes by.
    if (name.includes(";")) for (const part of name.split(";").map((x) => x.trim()).filter(Boolean)) places.push({ name: part, norm: normalize(part), kind: kindOf(t), osm, tags, points, alt: true });
    if (t.alt_name) places.push({ name: t.alt_name, norm: normalize(t.alt_name), kind: kindOf(t), osm, tags, points, alt: true });
    // A bridge carrying a named trail keeps its own name too ("Vernal Fall Bridge").
    if (t["bridge:name"] && t.name) places.push({ name: t["bridge:name"], norm: normalize(t["bridge:name"]), kind: "bridge", osm, tags, points });
  }
  return places;
}

// Index by word for quick lookups.
export function placeIndex(places) {
  const byWord = new Map();
  const byOsm = new Map();
  places.forEach((p) => {
    if (!byOsm.has(p.osm)) byOsm.set(p.osm, p);
  });
  places.forEach((p, i) => {
    if (!p.norm) return;
    for (const w of new Set(p.norm.split(" "))) {
      if (!byWord.has(w)) byWord.set(w, []);
      byWord.get(w).push(i);
    }
  });
  return { places, byWord, byOsm };
}

const inBox = (p, [w, s, e, n]) => p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n;

// The last word of a name often says what the place is. A query and a place whose names end in
// different feature words ("East Peak" and "East Peak Creek") are different places.
const FEATURE = new Map(Object.entries({
  peak: "summit", mount: "summit", mountain: "summit", summit: "summit", dome: "summit", butte: "summit", knob: "summit", hill: "summit", top: "summit", lookout: "summit",
  lake: "water", lakes: "water", pond: "water", reservoir: "water", pool: "water", tarn: "water",
  fall: "falls", falls: "falls", cascade: "falls", cascades: "falls",
  creek: "stream", river: "stream", brook: "stream", fork: "stream",
  beach: "beach", cove: "beach", bay: "bay", point: "point", head: "point", headland: "point", bluff: "point",
  meadow: "meadow", meadows: "meadow", flat: "meadow", flats: "meadow", spring: "spring", springs: "spring",
  canyon: "canyon", gulch: "canyon", valley: "canyon", ravine: "canyon", hollow: "canyon",
  grove: "grove", bridge: "bridge", cave: "cave", caves: "cave", arch: "arch", tree: "tree", ridge: "ridge", pass: "pass", saddle: "pass", gap: "pass",
}));
const featureOf = (norm) => FEATURE.get(norm.split(" ").at(-1)) ?? null;

// The best place for a name inside a box. Exact names beat names that contain the query (or the
// reverse), which beat a large word overlap. Options:
//   only: kinds to consider (a trailhead looks among trailheads and parking first)
//   prefer: kinds that win ties
//   near, expectM: choose the place and its point whose distance from `near` is closest to
//     expectM (an end lies about a walk's length away, not next to the start)
//   reachM: ignore points farther than this from `near`
// Returns { name, kind, osm, point, score } or null.
export function findPlace(index, name, opts = {}) {
  return findPlaces(index, name, opts)[0] ?? null;
}

// Every place matching the name, best first (same ranking as findPlace).
export function findPlaces(index, name, { box, near = null, expectM = 0, reachM = Infinity, prefer = [], only = null, trailhead = false } = {}) {
  let q = normalize(name);
  if (trailhead) q = coreWords(q) || q;
  const words = q.split(" ").filter(Boolean);
  if (!words.length) return [];
  const fq = featureOf(q);
  const seen = new Set();
  const found = [];
  for (const w of words) {
    for (const i of index.byWord.get(w) ?? []) {
      if (seen.has(i)) continue;
      seen.add(i);
      const p = index.places[i];
      if (only && !only.includes(p.kind)) continue;
      let pts = p.points.filter((pt) => inBox(pt, box));
      if (near && Number.isFinite(reachM)) pts = pts.filter((pt) => haversine(...pt, ...near) <= reachM);
      if (!pts.length) continue;
      const pn = trailhead ? coreWords(p.norm) || p.norm : p.norm;
      const fp = featureOf(pn);
      if (fq && fp && fq !== fp) continue;
      let score;
      if (pn === q) score = 1;
      else if (` ${pn} `.includes(` ${q} `) || ` ${q} `.includes(` ${pn} `)) score = 0.8 * Math.min(pn.length, q.length) / Math.max(pn.length, q.length) + 0.1;
      else {
        const a = new Set(pn.split(" "));
        const shared = words.filter((x) => a.has(x)).length;
        const jaccard = shared / (a.size + words.length - shared);
        if (jaccard < 0.6) continue;
        score = 0.6 * jaccard;
      }
      const rank = prefer.includes(p.kind) ? prefer.length - prefer.indexOf(p.kind) : 0;
      const miss = (pt) => (near ? Math.abs(haversine(...pt, ...near) - expectM) : 0);
      const point = pts.reduce((a, b) => (miss(a) <= miss(b) ? a : b));
      found.push({ key: [score + rank * 0.05, -miss(point)], name: p.name, kind: p.kind, osm: p.osm, point, score });
    }
  }
  found.sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1]);
  return found.map(({ key, ...rest }) => rest);
}
