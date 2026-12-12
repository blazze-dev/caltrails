// The recap's track as the page reads it: hike.json rows, looked up by distance along.
import type { HikeJson, TrackRow } from "../../app/src/share/format";

export type At = { lon: number; lat: number; e: number | null; s: number; d: number; i: number };

export class Track {
  readonly rows: TrackRow[];
  readonly total: number;
  readonly lo: number;
  readonly hi: number;
  readonly hasElevation: boolean;

  constructor(hike: HikeJson) {
    this.rows = hike.track;
    this.total = this.rows.length ? this.rows[this.rows.length - 1][4] : 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const r of this.rows) {
      if (r[2] == null) continue;
      lo = Math.min(lo, r[2]);
      hi = Math.max(hi, r[2]);
    }
    this.hasElevation = Number.isFinite(lo);
    this.lo = this.hasElevation ? lo : 0;
    this.hi = this.hasElevation ? hi : 0;
  }

  /** The first row at or past `d`. */
  private index(d: number): number {
    let lo = 0;
    let hi = this.rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.rows[mid][4] < d) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** The point `d` metres along, between the two rows around it. */
  at(d: number): At {
    const x = Math.max(0, Math.min(this.total, d));
    const i = this.index(x);
    const b = this.rows[i];
    const a = this.rows[Math.max(0, i - 1)];
    const span = b[4] - a[4];
    const f = span > 0 ? (x - a[4]) / span : 1;
    const lerp = (p: number, q: number) => p + (q - p) * f;
    const e = a[2] != null && b[2] != null ? lerp(a[2], b[2]) : (b[2] ?? a[2]);
    return { lon: lerp(a[0], b[0]), lat: lerp(a[1], b[1]), e, s: lerp(a[3], b[3]), d: x, i };
  }

  /** Bearing in degrees from the point at `d` to the point `ahead` metres further on. */
  bearing(d: number, ahead: number): number {
    const p = this.at(Math.max(0, Math.min(d, this.total - ahead)));
    const q = this.at(Math.min(this.total, p.d + ahead));
    const rad = Math.PI / 180;
    const y = Math.sin((q.lon - p.lon) * rad) * Math.cos(q.lat * rad);
    const x = Math.cos(p.lat * rad) * Math.sin(q.lat * rad) - Math.sin(p.lat * rad) * Math.cos(q.lat * rad) * Math.cos((q.lon - p.lon) * rad);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }

  coords(): Array<[number, number]> {
    return this.rows.map((r) => [r[0], r[1]]);
  }
}
