// Small drawings for the You tab: a hike's route as a sketch, and the elevation profile you can
// drag along to move a dot on the map. Plain SVG in the text colours from the stylesheet.
import { distanceParts, elevationParts, joinParts, type SeriesPoint } from "../shared";
import { bindScrub } from "../shared/scrub";

const attr = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A route drawn to fit a square of `size` px, north up, in the route colour. `label` is plain text. */
export function sketchSvg(lines: Array<Array<[number, number]>>, size = 64, pad = 7, labelText = "Route drawing"): string {
  const label = attr(labelText);
  const pts = lines.flat();
  if (pts.length < 2) return `<svg class="you-sketch" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${label}"></svg>`;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const spanX = Math.max((e - w) * k, 1e-6);
  const spanY = Math.max(n - s, 1e-6);
  const scale = (size - 2 * pad) / Math.max(spanX, spanY);
  const ox = (size - spanX * scale) / 2;
  const oy = (size - spanY * scale) / 2;
  const path = lines
    .filter((l) => l.length > 1)
    .map((l) => "M" + l.map(([x, y]) => `${(ox + (x - w) * k * scale).toFixed(1)} ${(oy + (n - y) * scale).toFixed(1)}`).join("L"))
    .join("");
  return `<svg class="you-sketch" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${label}"><path d="${path}" fill="none" stroke="currentColor" stroke-width="${size > 100 ? 3.5 : 2.5}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export interface Profile {
  /** Redraws at the container's current width. */
  draw(): void;
  destroy(): void;
}

/**
 * The elevation profile: distance along, height up. Dragging (or the arrow keys) moves a marker
 * and calls `onScrub` with the point under it, so the map can move its dot.
 */
export function mountProfile(host: HTMLElement, series: SeriesPoint[], onScrub: (p: SeriesPoint | null) => void): Profile {
  const pts = series.filter((p) => p.e != null) as Array<SeriesPoint & { e: number }>;
  host.innerHTML = "";
  if (pts.length < 2) {
    host.hidden = true;
    return { draw() {}, destroy() {} };
  }
  host.hidden = false;
  const total = pts[pts.length - 1].d;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    lo = Math.min(lo, p.e);
    hi = Math.max(hi, p.e);
  }
  // Keep at least 30 m of height on the axis, so a flat walk does not look like a cliff.
  const span = Math.max(hi - lo, 30);
  const mid = (hi + lo) / 2;
  const yLo = mid - span / 2;
  const yHi = mid + span / 2;

  host.innerHTML = `
    <p class="you-readout" aria-live="polite"></p>
    <div class="you-chart" tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="${Math.round(total)}" aria-valuenow="0"
      aria-label="Elevation along the hike">
      <svg class="you-chart-svg" preserveAspectRatio="none"></svg>
      <span class="you-chart-hi"></span><span class="you-chart-lo"></span>
    </div>
    <div class="you-chart-axis"><span>0</span><span class="you-chart-end"></span></div>`;
  const chart = host.querySelector<HTMLElement>(".you-chart")!;
  const svg = host.querySelector<SVGSVGElement>(".you-chart-svg")!;
  const readout = host.querySelector<HTMLElement>(".you-readout")!;
  const labels = () => {
    host.querySelector(".you-chart-hi")!.textContent = joinParts(elevationParts(hi));
    host.querySelector(".you-chart-lo")!.textContent = joinParts(elevationParts(lo));
    host.querySelector(".you-chart-end")!.textContent = joinParts(distanceParts(total));
    readout.textContent = "";
  };
  let width = 0;
  const height = 150;
  let at = -1;

  const x = (d: number) => (total > 0 ? (d / total) * width : 0);
  const y = (e: number) => height - 8 - ((e - yLo) / (yHi - yLo)) * (height - 16);

  const draw = () => {
    width = Math.max(1, chart.clientWidth);
    // At most one point per pixel column.
    const step = Math.max(1, Math.floor(pts.length / width));
    const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const line = thin.map((p, i) => `${i ? "L" : "M"}${x(p.d).toFixed(1)} ${y(p.e).toFixed(1)}`).join("");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.innerHTML =
      `<path class="you-chart-area" d="${line}L${width} ${height}L0 ${height}Z"/>` +
      `<path class="you-chart-line" d="${line}" fill="none" stroke-width="2.5" stroke-linejoin="round"/>` +
      `<line class="you-chart-cursor" y1="0" y2="${height}" x1="0" x2="0" stroke-width="2" visibility="hidden"/>` +
      `<circle class="you-chart-dot" r="6" cx="0" cy="0" stroke-width="3" visibility="hidden"/>`;
    labels();
    if (at >= 0) mark(at);
  };

  const mark = (i: number) => {
    at = i;
    const p = pts[i];
    const cursor = svg.querySelector(".you-chart-cursor")!;
    const dot = svg.querySelector(".you-chart-dot")!;
    cursor.setAttribute("visibility", "visible");
    dot.setAttribute("visibility", "visible");
    cursor.setAttribute("x1", String(x(p.d)));
    cursor.setAttribute("x2", String(x(p.d)));
    dot.setAttribute("cx", String(x(p.d)));
    dot.setAttribute("cy", String(y(p.e)));
    readout.textContent = `At ${joinParts(distanceParts(p.d))}, ${joinParts(elevationParts(p.e))}`;
    chart.setAttribute("aria-valuenow", String(Math.round(p.d)));
    chart.setAttribute("aria-valuetext", readout.textContent);
    onScrub(p);
  };

  const nearest = (d: number) => {
    let a = 0;
    let b = pts.length - 1;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (pts[m].d < d) a = m;
      else b = m;
    }
    return Math.abs(pts[a].d - d) <= Math.abs(pts[b].d - d) ? a : b;
  };
  const fromEvent = (ev: PointerEvent) => {
    const r = chart.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
    mark(nearest(f * total));
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    ev.preventDefault();
    const stepM = total / 50;
    const d = (at >= 0 ? pts[at].d : 0) + (ev.key === "ArrowRight" ? stepM : -stepM);
    mark(nearest(Math.max(0, Math.min(total, d))));
  };
  // Sideways to scrub, up and down to scroll, a tap commits on lift (design plan B5).
  const unbind = bindScrub(chart, {
    move: (clientX) => fromEvent({ clientX } as PointerEvent),
    begin: () => {
      const was = at;
      return () => was >= 0 && mark(was);
    },
  });
  chart.addEventListener("keydown", key);
  const resize = new ResizeObserver(() => {
    if (Math.abs(chart.clientWidth - width) > 1) draw();
  });
  resize.observe(chart);
  draw();
  return {
    draw,
    destroy() {
      resize.disconnect();
      unbind();
      onScrub(null);
    },
  };
}
