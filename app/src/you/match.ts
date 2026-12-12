// "You did: <hike>" (job 2.13): a track matches a hike when 80% of it lies within 30 m of the
// hike's line (HANDOFF section 7 item 8, a starting rule). Hike lines come from the region pack's
// search and geometry files (pipeline/FORMAT.md, job 2.7): candidates by bounding box from
// norcal-search.json, each line read alone from norcal-geometry.jsonl with File.slice.
//
// One file with no relative imports, so Node can run it in tests (type stripping).

export type LonLat = [number, number];
export type Pt = { lat: number; lon: number };

export type HikeLine = { id: string; name: string; park: string | null; curated: boolean; lines: LonLat[][] };

export type Match = {
  id: string;
  name: string;
  park: string | null;
  /** Share of the track within the tolerance of the hike's line. */
  trackShare: number;
  /** Share of the hike's line within the tolerance of the track, to rank several matches. */
  hikeShare: number;
  curated: boolean;
};

export const MATCH_TOLERANCE_M = 30;
/** At least this share of the track lies within the tolerance of the hike's line (HANDOFF rule). */
export const MATCH_MIN_SHARE = 0.8;
/** And at least this share of the hike's line lies within the tolerance of the track: the walk covered it. */
export const MATCH_MIN_HIKE_SHARE = 0.8;
const R = 6371008.8;
const RAD = Math.PI / 180;

/** Google encoded polyline, precision 5, latitude first (pipeline/lib/hikes.mjs). [lon, lat] out. */
export function decodePolyline(s: string): LonLat[] {
  const out: LonLat[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number => {
    let shift = 0;
    let result = 0;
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

function haversine(a: Pt, b: Pt): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Points every `stepM` metres along a line, ends included. */
export function resample(points: readonly Pt[], stepM = 10): Pt[] {
  if (points.length < 2) return points.map((p) => ({ lat: p.lat, lon: p.lon }));
  const out: Pt[] = [{ lat: points[0].lat, lon: points[0].lon }];
  let along = 0;
  let next = stepM;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const seg = haversine(a, b);
    while (seg > 0 && next <= along + seg) {
      const f = (next - along) / seg;
      out.push({ lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon) });
      next += stepM;
    }
    along += seg;
  }
  const last = points[points.length - 1];
  out.push({ lat: last.lat, lon: last.lon });
  return out;
}

/** Flat metres around a reference latitude; good to well under a metre over a hike's extent. */
function projector(lat0: number, lon0: number) {
  const kx = R * RAD * Math.cos(lat0 * RAD);
  const ky = R * RAD;
  return (p: Pt): [number, number] => [(p.lon - lon0) * kx, (p.lat - lat0) * ky];
}

/** Segments in a grid of `cell` metre squares, for "anything within tol of this point?" questions. */
class SegmentGrid {
  private cells = new Map<string, number[]>();
  private segs: number[] = []; // x1, y1, x2, y2 per segment
  private readonly cell: number;
  constructor(cell: number) {
    this.cell = cell;
  }

  add(a: [number, number], b: [number, number], tol: number): void {
    const id = this.segs.length / 4;
    this.segs.push(a[0], a[1], b[0], b[1]);
    const x0 = Math.floor((Math.min(a[0], b[0]) - tol) / this.cell);
    const x1 = Math.floor((Math.max(a[0], b[0]) + tol) / this.cell);
    const y0 = Math.floor((Math.min(a[1], b[1]) - tol) / this.cell);
    const y1 = Math.floor((Math.max(a[1], b[1]) + tol) / this.cell);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        const list = this.cells.get(k);
        if (list) list.push(id);
        else this.cells.set(k, [id]);
      }
  }

  near(p: [number, number], tol: number): boolean {
    const list = this.cells.get(`${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)}`);
    if (!list) return false;
    const t2 = tol * tol;
    for (const id of list) {
      const ax = this.segs[4 * id];
      const ay = this.segs[4 * id + 1];
      const bx = this.segs[4 * id + 2];
      const by = this.segs[4 * id + 3];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const f = len2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
      const ex = ax + f * dx - p[0];
      const ey = ay + f * dy - p[1];
      if (ex * ex + ey * ey <= t2) return true;
    }
    return false;
  }
}

/** Share of `samples` within `tol` metres of any of `lines`. */
function share(samples: Pt[], lines: Pt[][], project: (p: Pt) => [number, number], tol: number): number {
  if (!samples.length) return 0;
  const grid = new SegmentGrid(tol);
  for (const line of lines) {
    const xy = line.map(project);
    for (let i = 1; i < xy.length; i++) grid.add(xy[i - 1], xy[i], tol);
    if (xy.length === 1) grid.add(xy[0], xy[0], tol);
  }
  let hit = 0;
  for (const s of samples) if (grid.near(project(s), tol)) hit++;
  return hit / samples.length;
}

/**
 * The hike this track did, or null. Both ways round: at least 80% of the track lies within 30 m
 * of the hike's line, and at least 80% of the hike's line lies within 30 m of the track, so a
 * short stroll along the start of a long hike does not count. Several matches: the one whose
 * line the track covers most.
 */
export function matchTrack(
  track: readonly Pt[],
  hikes: readonly HikeLine[],
  opts: { toleranceM?: number; minShare?: number; minHikeShare?: number } = {},
): Match | null {
  const tol = opts.toleranceM ?? MATCH_TOLERANCE_M;
  const min = opts.minShare ?? MATCH_MIN_SHARE;
  const minHike = opts.minHikeShare ?? MATCH_MIN_HIKE_SHARE;
  if (track.length < 2 || !hikes.length) return null;
  const samples = resample(track, 10);
  const mid = samples[samples.length >> 1];
  const project = projector(mid.lat, mid.lon);
  const trackLine = [samples];
  let best: Match | null = null;
  for (const h of hikes) {
    const lines = h.lines.map((l) => l.map(([lon, lat]) => ({ lat, lon })));
    const trackShare = share(samples, lines, project, tol);
    if (trackShare < min) continue;
    const hikeSamples = lines.flatMap((l) => resample(l, 10));
    const hikeShare = share(hikeSamples, trackLine, project, tol);
    if (hikeShare < minHike) continue; // near the line but not the whole hike: a stroll, not "You did"
    const m: Match = { id: h.id, name: h.name, park: h.park, trackShare, hikeShare, curated: h.curated };
    if (!best || better(m, best)) best = m;
  }
  return best;
}

/** Covers more of its line; within 2 points of each other, a curated hike wins. */
function better(a: Match, b: Match): boolean {
  if (Math.abs(a.hikeShare - b.hikeShare) > 0.02) return a.hikeShare > b.hikeShare;
  if (a.curated !== b.curated) return a.curated;
  return a.hikeShare > b.hikeShare || (a.hikeShare === b.hikeShare && a.trackShare > b.trackShare);
}

// ---- reading candidates from the region pack -----------------------------------------------

type SearchHike = {
  id: string;
  name: string;
  kind: string;
  curated?: boolean;
  park?: string | null;
  bbox: [number, number, number, number];
  detail: [number, number];
};
type SearchFile = { format: number; hikes: SearchHike[] };

const parsed = new WeakMap<Blob, Promise<SearchFile>>();

/** norcal-search.json, parsed once per file. Refuses a format it does not know. */
export function readSearch(search: Blob): Promise<SearchFile> {
  let job = parsed.get(search);
  if (!job) {
    job = search.text().then((t) => {
      const j = JSON.parse(t) as SearchFile;
      if (j.format !== 1 || !Array.isArray(j.hikes)) throw new Error(`search file format ${String(j.format)} is not known`);
      return j;
    });
    parsed.set(search, job);
  }
  return job;
}

/** Hikes (not long trails) whose box overlaps the track's box grown by the tolerance. */
export async function hikesNear(
  search: Blob,
  geometry: Blob,
  bounds: [number, number, number, number],
  toleranceM = MATCH_TOLERANCE_M,
): Promise<HikeLine[]> {
  const s = await readSearch(search);
  const padLat = toleranceM / 111_000;
  const padLon = toleranceM / (111_000 * Math.cos(((bounds[1] + bounds[3]) / 2) * RAD));
  const [w, so, e, n] = [bounds[0] - padLon, bounds[1] - padLat, bounds[2] + padLon, bounds[3] + padLat];
  const near = s.hikes.filter((h) => h.kind === "hike" && h.bbox[0] <= e && h.bbox[2] >= w && h.bbox[1] <= n && h.bbox[3] >= so);
  const out: HikeLine[] = [];
  for (const h of near) {
    const [offset, length] = h.detail;
    const rec = JSON.parse(await geometry.slice(offset, offset + length).text()) as { id: string; lines: string[] };
    if (rec.id !== h.id) continue; // a geometry file out of step with the search file
    out.push({ id: h.id, name: h.name, park: h.park ?? null, curated: !!h.curated, lines: rec.lines.map(decodePolyline) });
  }
  return out;
}
