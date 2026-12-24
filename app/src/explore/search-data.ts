// The one place that knows the layout of the region's search files, norcal-search.json and
// norcal-places.json, as pipeline/FORMAT.md (format 1) defines them. Everything else in Explore
// reads HikeSummary, Park and Place. When FORMAT.md changes a field, only this file changes.

export const SEARCH_FORMAT = 1;

export type Difficulty = "easy" | "moderate" | "hard" | "unknown";
export type Shape = "loop" | "lollipop" | "out-and-back" | "point-to-point" | "unknown";
export type LonLat = [number, number];
export type Bbox = [number, number, number, number];

/** The attraction kinds FORMAT.md names (job 2.5). */
export const ATTRACTIONS = ["waterfall", "viewpoint", "peak", "lake", "river", "beach", "cave", "hot_spring"] as const;
export type Attraction = (typeof ATTRACTIONS)[number];

/** Shade share at or over which a hike counts as "mostly shaded" (filter sheet and Ask). */
export const MOSTLY_SHADED = 0.6;

export interface HikeSummary {
  id: string;
  name: string;
  /** Long trails are found by name but are not hikes: lists, sorts and filters leave them out. */
  longTrail: boolean;
  source: "curated" | "route" | "trail";
  curated: boolean;
  parkId: string | null;
  park: string | null;
  agency: string | null;
  /** Where the hike starts; distance from you and the distance sort measure to it. */
  start: LonLat;
  /** Middle of the line, for map labels. */
  centre: LonLat;
  bbox: Bbox;
  /** Distance as walked, metres. */
  distanceM: number;
  /** Climb as walked, metres; null where no terrain covers the line. */
  climbM: number | null;
  /** Estimated hours (km / 5 + climb / 600); null when climb is. */
  hours: number | null;
  difficulty: Difficulty;
  shape: Shape;
  attractions: Attraction[];
  dogs: "yes" | "leashed" | "no" | null;
  wheelchair: "yes" | "limited" | "no" | null;
  /** Share of the length paved, 0 to 1; null when too little of it carries a surface tag. */
  paved: number | null;
  /** Share of the walk under canopy 3 m or taller, 0 to 1; null when unmeasured or an older pack. */
  shade: number | null;
  trailhead: { name: string | null; point: LonLat } | null;
  parking: Parking | null;
  /** The closest mapped lot, up to 10 km in a straight line; only when `parking` is null. */
  nearestLot: Lot | null;
  /** Ids of older records merged into this one; Saved, Completed and Recent may still hold them. */
  mergedIds: string[];
  /** Kilometres of the route mapped as closed to walkers; null when none is. */
  closedKm: number | null;
  /** [byteOffset, byteLength] of this hike's record in the geometry file. */
  detail: [number, number];
}

export interface Parking {
  name: string | null;
  point: LonLat;
  /** Metres from the start: walked when `via` is "trail", else straight. Null in an older pack. */
  distM: number | null;
  /** "near" within 500 m of the start, "trail" up to 3 km along the paths. Null in an older pack. */
  via: "near" | "trail" | null;
}

export interface Lot {
  name: string | null;
  point: LonLat;
  distM: number;
}

export interface Park {
  id: string;
  name: string;
  agency: string | null;
  url: string | null;
  centre: LonLat;
  hikes: number;
  /** The outline's box, a point inside it, and "State park" and the like; null in an older pack. */
  bbox: Bbox | null;
  label: LonLat | null;
  type: string | null;
}

/** Old hike id to the record it was merged into, filled as the search file is read. */
const merged = new Map<string, string>();
/** The id a saved, completed or viewed hike goes by now. */
export const currentId = (id: string): string => merged.get(id) ?? id;

/** Index of each hike by its id and by every id merged into it. */
export function hikeIndex(hikes: Array<Pick<HikeSummary, "id" | "mergedIds">>): Map<string, number> {
  const out = new Map<string, number>();
  hikes.forEach((h, i) => (h.mergedIds ?? []).forEach((old) => out.set(old, i)));
  // A record's own id always wins over an old one.
  hikes.forEach((h, i) => out.set(h.id, i));
  return out;
}

export interface Place {
  name: string;
  kind: string;
  point: LonLat;
  population: number | null;
}

export class FormatError extends Error {}

type Raw = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const share = (v: unknown): number | null => (typeof v === "number" && v >= 0 && v <= 1 ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const point = (v: unknown): LonLat | null =>
  Array.isArray(v) && v.length === 2 && num(v[0]) !== null && num(v[1]) !== null ? [v[0] as number, v[1] as number] : null;
const named = (v: unknown) => {
  if (!v || typeof v !== "object") return null;
  const p = point((v as Raw).point);
  return p ? { name: str((v as Raw).name), point: p } : null;
};
const parkingAt = (v: unknown): Parking | null => {
  const p = named(v);
  return p ? { ...p, distM: num((v as Raw).distM), via: oneOf((v as Raw).via, ["near", "trail"] as const) } : null;
};
const lot = (v: unknown): Lot | null => {
  const p = named(v);
  const distM = p ? num((v as Raw).distM) : null;
  return p && distM !== null ? { ...p, distM } : null;
};
const box = (v: unknown): Bbox | null => (Array.isArray(v) && v.length === 4 && v.every((n) => num(n) !== null) ? (v as Bbox) : null);
const oneOf = <T extends string>(v: unknown, values: readonly T[]): T | null => (values.includes(v as T) ? (v as T) : null);

function checkFormat(json: unknown, file: string): Raw {
  if (!json || typeof json !== "object") throw new FormatError(`${file} is not a JSON object`);
  const format = (json as Raw).format;
  if (format !== SEARCH_FORMAT) throw new FormatError(`${file} is format ${String(format)}, this app reads ${SEARCH_FORMAT}`);
  return json as Raw;
}

export function readSearch(json: unknown): { hikes: HikeSummary[]; parks: Park[] } {
  const root = checkFormat(json, "the search file");
  const hikes: HikeSummary[] = [];
  for (const r of (Array.isArray(root.hikes) ? root.hikes : []) as Raw[]) {
    const id = str(r.id);
    const name = str(r.name);
    const start = point(r.start);
    const centre = point(r.centre) ?? start;
    const bbox = box(r.bbox);
    const km = num(r.km);
    const detail = Array.isArray(r.detail) && r.detail.length === 2 ? (r.detail as [number, number]) : null;
    if (!id || !name || !start || !centre || !bbox || km === null || !detail) continue;
    const source = oneOf(r.source, ["curated", "route", "trail"] as const) ?? "trail";
    hikes.push({
      id,
      name,
      longTrail: r.kind === "long-trail",
      source,
      curated: r.curated === true,
      parkId: str(r.parkId),
      park: str(r.park),
      agency: str(r.agency),
      start,
      centre,
      bbox,
      distanceM: km * 1000,
      climbM: num(r.climbM),
      hours: num(r.timeH),
      difficulty: oneOf(r.difficulty, ["easy", "moderate", "hard"] as const) ?? "unknown",
      shape: oneOf(r.shape, ["loop", "lollipop", "out-and-back", "point-to-point"] as const) ?? "unknown",
      attractions: Array.isArray(r.attractions) ? [...new Set(r.attractions.filter((a): a is Attraction => (ATTRACTIONS as readonly unknown[]).includes(a)))] : [],
      dogs: oneOf(r.dogs, ["yes", "leashed", "no"] as const),
      wheelchair: oneOf(r.wheelchair, ["yes", "limited", "no"] as const),
      paved: num(r.pavedShare),
      shade: share(r.shade),
      trailhead: named(r.trailhead),
      parking: parkingAt(r.parking),
      nearestLot: r.parking ? null : lot(r.nearestLot),
      mergedIds: Array.isArray(r.mergedIds) ? r.mergedIds.filter((x): x is string => typeof x === "string" && x !== id) : [],
      closedKm: (num(r.closedKm) ?? 0) > 0 ? (r.closedKm as number) : null,
      detail,
    });
  }
  const parks: Park[] = [];
  for (const r of (Array.isArray(root.parks) ? root.parks : []) as Raw[]) {
    const id = str(r.id);
    const name = str(r.name);
    const centre = point(r.centre);
    if (id && name && centre)
      parks.push({ id, name, agency: str(r.agency), url: str(r.url), centre, hikes: num(r.hikes) ?? 0, bbox: box(r.bbox), label: point(r.label), type: str(r.type) });
  }
  merged.clear();
  const live = new Set(hikes.map((h) => h.id));
  for (const h of hikes) for (const old of h.mergedIds) if (!live.has(old)) merged.set(old, h.id);
  return { hikes, parks };
}

export function readPlaces(json: unknown): Place[] {
  const root = checkFormat(json, "the places file");
  const out: Place[] = [];
  for (const r of (Array.isArray(root.places) ? root.places : []) as Raw[]) {
    const name = str(r.name);
    const p = point(r.point);
    if (name && p) out.push({ name, kind: str(r.kind) ?? "place", point: p, population: num(r.population) });
  }
  return out;
}

/** One hike's record in the geometry file (norcal-geometry.jsonl), read with File.slice. */
export interface HikeDetail {
  id: string;
  /** The walk as [lon, lat] lines: one for a hike that follows its shape, more for a network. */
  lines: LonLat[][];
  /** Heights every stepM metres along the lines end to end (the way out only for out-and-back). */
  profile: { stepM: number; elevM: number[] } | null;
  highM: number | null;
  lowM: number | null;
  description: string | null;
  descriptionSource: string | null;
  agencyUrl: string | null;
  agencyKm: number | null;
  distanceBasis: "one way" | "round trip" | "loop" | null;
  attractions: Array<{ kind: Attraction; name: string | null; point: LonLat; atKm: number | null }>;
}

/** Google encoded polyline, precision 5, latitude first (pipeline/lib/hikes.mjs encodePolyline). */
export function decodePolyline(s: string): LonLat[] {
  const out: LonLat[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = s.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < s.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}

export function readDetail(json: unknown): HikeDetail {
  const r = checkFormat(json, "the geometry record");
  const profile = r.profile as Raw | null;
  const steps = profile && num(profile.stepM);
  const elev = profile && Array.isArray(profile.elevM) ? (profile.elevM as unknown[]).map((v) => num(v) ?? NaN) : null;
  return {
    id: str(r.id) ?? "",
    lines: (Array.isArray(r.lines) ? r.lines : []).filter((l): l is string => typeof l === "string").map(decodePolyline),
    profile: steps && elev && elev.length > 1 && elev.every(Number.isFinite) ? { stepM: steps, elevM: elev } : null,
    highM: num(r.highM),
    lowM: num(r.lowM),
    description: str(r.description),
    descriptionSource: str(r.descriptionSource),
    agencyUrl: str(r.agencyUrl),
    agencyKm: num(r.agencyKm),
    distanceBasis: oneOf(r.distanceBasis, ["one way", "round trip", "loop"] as const),
    attractions: (Array.isArray(r.attractions) ? (r.attractions as Raw[]) : [])
      .map((a) => ({ kind: a.kind as Attraction, name: str(a.name), point: point(a.point), atKm: num(a.atKm) }))
      .filter((a): a is HikeDetail["attractions"][number] => a.point !== null && (ATTRACTIONS as readonly string[]).includes(a.kind)),
  };
}
