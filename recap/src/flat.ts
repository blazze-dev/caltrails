// The track as a flat drawing, north up, for a browser that cannot run WebGL: the same dot,
// walked part and photos as the 3D map, moved by the same profile.
import type { HikeJson } from "../../app/src/share/format";
import type { Track } from "./track";

const NS = "http://www.w3.org/2000/svg";

export class FlatMap {
  private readonly svg: SVGSVGElement;
  private readonly walked: SVGPathElement;
  private readonly dot: SVGCircleElement;
  private readonly project: (lon: number, lat: number) => [number, number];
  private readonly length: number;
  private readonly cum: number[];

  constructor(host: HTMLElement, hike: HikeJson, private readonly track: Track) {
    const W = 1000;
    const H = 1000;
    const [w, s, e, n] = hike.bounds;
    const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
    const spanX = Math.max((e - w) * k, 1e-6);
    const spanY = Math.max(n - s, 1e-6);
    const box = host.getBoundingClientRect();
    const aspect = box.width / Math.max(1, box.height);
    const vw = aspect >= 1 ? W * aspect : W;
    const vh = aspect >= 1 ? H : H / aspect;
    const pad = 0.12;
    // viewBox units per CSS pixel, so marks keep their size on screen at any width.
    const px = vw / Math.max(1, box.width);
    const scale = Math.min((vw * (1 - 2 * pad)) / spanX, (vh * (1 - 2 * pad)) / spanY);
    const ox = (vw - spanX * scale) / 2;
    const oy = (vh - spanY * scale) / 2;
    this.project = (lon, lat) => [ox + (lon - w) * k * scale, oy + (n - lat) * scale];

    const pts = track.rows.map((r) => this.project(r[0], r[1]));
    this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    this.length = this.cum[this.cum.length - 1] || 1;
    const d = "M" + pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L");

    this.svg = document.createElementNS(NS, "svg");
    this.svg.setAttribute("class", "rc-flat");
    this.svg.setAttribute("viewBox", `0 0 ${vw.toFixed(0)} ${vh.toFixed(0)}`);
    this.svg.setAttribute("role", "img");
    this.svg.setAttribute("aria-label", "Drawing of the route");
    const sw = (n: number) => `stroke-width: ${(n * px).toFixed(2)}`;
    this.svg.innerHTML = `<path class="rc-flat-casing" style="${sw(8)}" d="${d}"/><path class="rc-flat-line" style="${sw(2.5)}" d="${d}"/><path class="rc-flat-walked" style="${sw(5)}" d="${d}"/>`;
    this.walked = this.svg.querySelector(".rc-flat-walked")!;
    this.walked.setAttribute("stroke-dasharray", `0 ${this.length * 2}`);
    for (const p of hike.photos) {
      const [x, y] = this.project(p.lon, p.lat);
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", x.toFixed(1));
      c.setAttribute("cy", y.toFixed(1));
      c.setAttribute("r", (6 * px).toFixed(1));
      c.setAttribute("style", `fill: var(--paper); stroke: var(--ink); stroke-width: ${(2.5 * px).toFixed(1)}`);
      this.svg.append(c);
    }
    // Waypoints as the lane's flag, drawn on its 16 px grid at 1.5 times, so 3 px strokes.
    for (const w of hike.waypoints) {
      const [x, y] = this.project(w.lon, w.lat);
      const g = document.createElementNS(NS, "g");
      g.setAttribute("class", "rc-flat-flag");
      g.setAttribute("transform", `translate(${(x - 6 * px).toFixed(1)} ${(y - 22 * px).toFixed(1)}) scale(${(1.5 * px).toFixed(3)})`);
      g.innerHTML = `<path d="M4 15V2"/><path d="M4 3h8l-2 3 2 3H4"/>`;
      this.svg.append(g);
    }
    this.dot = document.createElementNS(NS, "circle");
    this.dot.setAttribute("r", (11 * px).toFixed(1));
    this.dot.setAttribute("style", `fill: var(--me); stroke: var(--me-halo); stroke-width: ${(4 * px).toFixed(1)}`);
    this.svg.append(this.dot);
    host.append(this.svg);
  }

  setPosition(d: number): void {
    const p = this.track.at(d);
    const [x, y] = this.project(p.lon, p.lat);
    this.dot.setAttribute("cx", x.toFixed(1));
    this.dot.setAttribute("cy", y.toFixed(1));
    const rows = this.track.rows;
    const i = p.i;
    const a = this.cum[Math.max(0, i - 1)];
    const b = this.cum[i];
    const span = rows[i][4] - rows[Math.max(0, i - 1)][4];
    const f = span > 0 ? (d - rows[Math.max(0, i - 1)][4]) / span : 1;
    const len = a + (b - a) * Math.max(0, Math.min(1, f));
    this.walked.setAttribute("stroke-dasharray", `${len.toFixed(1)} ${(this.length * 2).toFixed(0)}`);
  }
}
