// Park stamps (Phase 4, PARITY row 46): the parks your tracks went into, read from the region
// pack's park outlines (norcal-parks.json, pipeline/FORMAT.md: PAD-US units grouped per park, ids
// equal to norcal-search.json parks[].id). A hike stamps a park when at least 3 of its good fixes,
// or 200 m of it, lie inside the outline. A box test first, then point in polygon.
//
// Pure, with no imports, so it runs in Node as it is (app/src/you/test/check-milestones.mjs).
// stampSvg is the one drawing of a stamp, used on the You tab, the stamps page and the summary.

export type Ring = Array<[number, number]>;
export type ParkOutline = {
  id: string;
  name: string;
  agency: string | null;
  /** [west, south, east, north]. */
  bbox: [number, number, number, number];
  /** Polygons, each an outer ring then its holes, [lon, lat]. */
  polys: Ring[][];
};
export type ParksFile = { format: number; region: string; built: string; parks: ParkOutline[] };

/** What a hike's facts keep of a park it stamped: enough to show the stamp without the file. */
export type ParkHit = { id: string; name: string; agency: string | null };

export const MIN_POINTS_INSIDE = 3;
export const MIN_METRES_INSIDE = 200;

const RAD = Math.PI / 180;
const R = 6371008.8;
const metresBetween = (a: readonly [number, number], b: readonly [number, number]) => {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A ring's edges sorted into bands of latitude, so a point is tested against the few edges level
 * with it instead of every edge (a national forest's ring has thousands). Built on first use.
 */
class BandedRing {
  private s: number;
  private h: number;
  private start: Int32Array;
  private edges: Int32Array;
  private ring: Ring;
  constructor(ring: Ring, box: Box) {
    this.ring = ring;
    const n = ring.length;
    const bands = Math.max(1, Math.min(512, Math.ceil(n / 12)));
    this.s = box[1];
    this.h = Math.max((box[3] - box[1]) / bands, 1e-12);
    const band = (y: number) => Math.min(bands - 1, Math.max(0, Math.floor((y - this.s) / this.h)));
    const count = new Int32Array(bands + 1);
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [a, b] = [band(ring[i][1]), band(ring[j][1])];
      for (let k = Math.min(a, b); k <= Math.max(a, b); k++) count[k + 1]++;
    }
    for (let k = 0; k < bands; k++) count[k + 1] += count[k];
    this.start = count;
    this.edges = new Int32Array(count[bands]);
    const fill = count.slice(0, bands);
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [a, b] = [band(ring[i][1]), band(ring[j][1])];
      for (let k = Math.min(a, b); k <= Math.max(a, b); k++) this.edges[fill[k]++] = i;
    }
  }
  contains(x: number, y: number): boolean {
    const ring = this.ring;
    const n = ring.length;
    const bands = this.start.length - 1;
    const k = Math.min(bands - 1, Math.max(0, Math.floor((y - this.s) / this.h)));
    let inside = false;
    for (let e = this.start[k]; e < this.start[k + 1]; e++) {
      const i = this.edges[e];
      const j = i === 0 ? n - 1 : i - 1;
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
}

type Box = [number, number, number, number];
const boxOf = (ring: Ring): Box => {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
};
const inBox = (x: number, y: number, b: Box) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

type Indexed = ParkOutline & { boxes: Box[]; banded: Array<Array<BandedRing | null>> };

export class ParkIndex {
  /** Changes when the pack's park file changes, so cached stamps are read again. */
  readonly sig: string;
  private parks: Indexed[];
  private byId: Map<string, Indexed>;

  constructor(file: ParksFile) {
    if (!file || !Array.isArray(file.parks)) throw new Error("not a parks file");
    this.sig = `${file.region}:${file.built}:${file.parks.length}`;
    this.parks = file.parks.map((p) => ({ ...p, boxes: p.polys.map((rings) => boxOf(rings[0] ?? [])), banded: p.polys.map((rings) => rings.map(() => null)) }));
    this.byId = new Map(this.parks.map((p) => [p.id, p]));
  }

  static parse(text: string): ParkIndex {
    return new ParkIndex(JSON.parse(text) as ParksFile);
  }

  get size(): number {
    return this.parks.length;
  }

  get(id: string): ParkOutline | undefined {
    return this.byId.get(id);
  }

  private ringHas(p: Indexed, k: number, r: number, x: number, y: number): boolean {
    const ring = p.polys[k][r];
    if (ring.length < 48) return inRing(x, y, ring);
    let b = p.banded[k][r];
    if (!b) b = p.banded[k][r] = new BandedRing(ring, r === 0 ? p.boxes[k] : boxOf(ring));
    return b.contains(x, y);
  }

  private inside(p: Indexed, x: number, y: number): boolean {
    if (!inBox(x, y, p.bbox)) return false;
    for (let k = 0; k < p.polys.length; k++) {
      if (!inBox(x, y, p.boxes[k])) continue;
      const rings = p.polys[k];
      if (!rings.length || !this.ringHas(p, k, 0, x, y)) continue;
      let hole = false;
      for (let r = 1; r < rings.length && !hole; r++) hole = this.ringHas(p, k, r, x, y);
      if (!hole) return true;
    }
    return false;
  }

  /** Metres of the step a to b inside the park, when exactly one end is: the crossing found by halving. */
  private partInside(p: Indexed, a: readonly [number, number], b: readonly [number, number], aIn: boolean): number {
    let lo = 0; // fraction along a to b still on a's side
    let hi = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      const m = this.inside(p, a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid);
      if (m === aIn) lo = mid;
      else hi = mid;
    }
    const f = (lo + hi) / 2;
    return metresBetween(a, b) * (aIn ? f : 1 - f);
  }

  /**
   * The parks a track stamps, from its good fixes in order ([lon, lat]). A step counts in full
   * when both its ends are inside, and up to the outline when one is.
   */
  stampsFor(points: ReadonlyArray<readonly [number, number]>): ParkHit[] {
    if (!points.length) return [];
    let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of points) {
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
    const out: ParkHit[] = [];
    for (const p of this.parks) {
      const b = p.bbox;
      if (b[0] > e || b[2] < w || b[1] > n || b[3] < s) continue;
      let count = 0;
      let metres = 0;
      let prev: boolean | null = null;
      for (let i = 0; i < points.length; i++) {
        const now = this.inside(p, points[i][0], points[i][1]);
        if (now) count++;
        if (i > 0 && (now || prev)) metres += now && prev ? metresBetween(points[i - 1], points[i]) : this.partInside(p, points[i - 1], points[i], !!prev);
        prev = now;
        if (count >= MIN_POINTS_INSIDE || metres >= MIN_METRES_INSIDE) break;
      }
      if (count >= MIN_POINTS_INSIDE || metres >= MIN_METRES_INSIDE) out.push({ id: p.id, name: p.name, agency: p.agency ?? null });
    }
    return out;
  }
}

/** A park you have a stamp for: when you first went, how often, and on which hikes. */
export type Stamp = ParkHit & { firstVisit: number; visits: number; hikes: string[] };

/** Stamps from every hike's parks, newest first visit first. A hike is one visit. */
export function collectStamps(hikes: ReadonlyArray<{ hikeId: string; startedAt: number; parks: readonly ParkHit[] }>): Stamp[] {
  const order = [...hikes].sort((a, b) => a.startedAt - b.startedAt || (a.hikeId < b.hikeId ? -1 : 1));
  const byId = new Map<string, Stamp>();
  for (const h of order)
    for (const p of h.parks) {
      const s = byId.get(p.id);
      if (s) {
        s.visits++;
        s.hikes.push(h.hikeId);
      } else byId.set(p.id, { ...p, firstVisit: h.startedAt, visits: 1, hikes: [h.hikeId] });
    }
  return [...byId.values()].sort((a, b) => b.firstVisit - a.firstVisit || (a.id < b.id ? -1 : 1));
}

// ---- the stamp -------------------------------------------------------------------------------
//
// A round ink stamp: a heavy ring that prints a little unevenly, a fine ring inside it, and the
// park's own outline in the middle, solid, as a rubber stamp prints a shape. Each park sits at its
// own small tilt and its own breaks in the ring, as a hand would press it, the same every time.
// One colour, currentColor, so it reads in every theme; the stylesheet gives it the button colour
// where that holds 7:1 on the ground.

const attr = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A small whole number from a string, the same every time. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The park's outline as one path, fitted into a circle of radius r around (cx, cy), north up. */
export function outlinePath(park: ParkOutline, cx: number, cy: number, r: number): string {
  const [w, s, e, n] = park.bbox;
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const spanX = Math.max((e - w) * k, 1e-9);
  const spanY = Math.max(n - s, 1e-9);
  // The box's diagonal fits the circle, so no corner of the shape leaves it.
  const scale = (2 * r) / Math.hypot(spanX, spanY);
  const ox = cx - (spanX * scale) / 2;
  const oy = cy - (spanY * scale) / 2;
  // Pieces too small to see at this size are left out, and points closer than half a unit merged.
  const minSpan = Math.max(spanX, spanY) * scale * 0.025;
  let d = "";
  let kept = 0;
  for (const rings of park.polys)
    for (const ring of rings) {
      const b = boxOf(ring);
      if (Math.max((b[2] - b[0]) * k, b[3] - b[1]) * scale < minSpan) continue;
      let last: [number, number] | null = null;
      let part = "";
      let pts = 0;
      for (const [x, y] of ring) {
        const px = ox + (x - w) * k * scale;
        const py = oy + (n - y) * scale;
        if (last && Math.abs(px - last[0]) < 0.5 && Math.abs(py - last[1]) < 0.5) continue;
        part += `${pts ? "L" : "M"}${px.toFixed(1)} ${py.toFixed(1)}`;
        last = [px, py];
        pts++;
      }
      if (pts >= 3) {
        d += `${part}Z`;
        kept += pts;
      }
      if (kept > 1600) return d;
    }
  return d;
}

let uid = 0;

/**
 * The stamp, as inline SVG `size` px square. `park` draws its outline; without one (the pack is
 * not there yet) a pair of peaks stands in. `empty` draws the dashed ring of a stamp not yet had.
 * `label` names it for a screen reader; leave it out where the text beside it already does.
 */
export function stampSvg(opts: { id: string; park?: ParkOutline | null; size: number; empty?: boolean; label?: string }): string {
  const { size } = opts;
  const a11y = opts.label ? `role="img" aria-label="${attr(opts.label)}"` : `aria-hidden="true"`;
  const open = `<svg class="you-stamp-art${opts.empty ? " is-empty" : ""}" viewBox="0 0 100 100" width="${size}" height="${size}" ${a11y} focusable="false">`;
  if (opts.empty)
    return `${open}<circle cx="50" cy="50" r="45" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="7 6"/></svg>`;
  const h = hash(opts.id);
  const tilt = ((h % 13) - 6) * 1.1; // -6.6 to 6.6 degrees
  // Three breaks in the heavy ring (its length is 289), each 1.5 to 3.5 long, spread round it.
  let gaps = "";
  let left = 2 * Math.PI * 46;
  for (let i = 0; i < 3; i++) {
    const dash = 60 + ((h >>> (4 + i * 6)) % 40);
    const gap = 1.5 + ((h >>> (8 + i * 5)) % 5) * 0.5;
    gaps += `${dash} ${gap} `;
    left -= dash + gap;
  }
  gaps += `${Math.max(1, left).toFixed(1)} 0`;
  const clip = `sb-clip-${++uid}`;
  const shape = opts.park ? outlinePath(opts.park, 50, 50, 30) : "";
  const middle = shape
    ? `<defs><clipPath id="${clip}"><circle cx="50" cy="50" r="36"/></clipPath></defs>
       <path d="${shape}" clip-path="url(#${clip})" fill="currentColor" fill-rule="nonzero" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>`
    : `<path d="M25 65 41 39l8.5 13 7-10L75 65Z" fill="currentColor"/>`;
  return `${open}<g transform="rotate(${tilt.toFixed(1)} 50 50)"><circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" stroke-width="4.5" stroke-dasharray="${gaps.trim()}"/><circle cx="50" cy="50" r="39.5" fill="none" stroke="currentColor" stroke-width="1.5"/>${middle}</g></svg>`;
}
