// Elevation profile: one line over distance, the lowest and highest point in a caption below,
// and a marker you drag (or move with the arrow keys) that reports where along the route it sits.
import { formatDistance, formatElevation } from "../shared";
import { bindScrub } from "../shared/scrub";

export interface ProfileData {
  /** Metres from the start, rising. */
  d: number[];
  /** Metres above sea level at each d. */
  e: number[];
  /** Named places along the route, by metres from the start (the summit and low point are found here). */
  places?: Array<{ atM: number; name: string }>;
}

export interface Mark {
  /** Index into the profile's d and e. */
  i: number;
  label: string;
  kind: "high" | "low" | "place";
  /** A place sits in band 0 or 1 at the top with a leader down to its point; the summit and low point label their own point. */
  band: 0 | 1 | null;
  /** Label box from and to, in px across the chart. */
  from: number;
  to: number;
}

const LABEL_CHARS = 20;
const clip = (s: string) => {
  const chars = [...s];
  return chars.length > LABEL_CHARS ? `${chars.slice(0, LABEL_CHARS - 1).join("")}\u2026` : s;
};

/**
 * The labels on a profile: the summit and the low point first, then named places, each kept only
 * when its label does not touch one already placed (about 6.6 px a character at 12 px).
 */
export function profileMarks(data: ProfileData, width: number, fmt: (m: number) => string): Mark[] {
  const n = data.e.length;
  if (n < 2) return [];
  const total = data.d[n - 1] || 1;
  let hi = 0;
  let lo = 0;
  for (let i = 1; i < n; i++) {
    if (data.e[i] > data.e[hi]) hi = i;
    if (data.e[i] < data.e[lo]) lo = i;
  }
  const at = (d: number) => {
    let a = 0;
    let b = n - 1;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (data.d[mid] < d) a = mid + 1;
      else b = mid;
    }
    return a;
  };
  const wanted: Array<Pick<Mark, "i" | "label" | "kind">> = [{ i: hi, label: `High ${fmt(data.e[hi])}`, kind: "high" }];
  if (lo !== hi && data.e[hi] - data.e[lo] >= 10) wanted.push({ i: lo, label: `Low ${fmt(data.e[lo])}`, kind: "low" });
  for (const p of data.places ?? []) wanted.push({ i: at(Math.min(p.atM, total)), label: clip(p.name), kind: "place" });
  const placed: Mark[] = [];
  const touches = (m: Mark, from: number, to: number) => from < m.to + 6 && to > m.from - 6;
  for (const m of wanted) {
    const px = (data.d[m.i] / total) * width;
    const half = ([...m.label].length * 6.6 + 10) / 2;
    const from = Math.max(0, Math.min(px - half, width - half * 2));
    const to = from + half * 2;
    if (m.kind !== "place") {
      if (!placed.some((q) => q.band === null && touches(q, from, to))) placed.push({ ...m, band: null, from, to });
      continue;
    }
    // A leader falls from the label to the point, so it must miss the summit and low point labels.
    if (placed.some((q) => q.band === null && px > q.from - 2 && px < q.to + 2)) continue;
    const band = ([0, 1] as const).find((b) => !placed.some((q) => q.band === b && touches(q, from, to)));
    if (band !== undefined) placed.push({ ...m, band, from, to });
  }
  return placed;
}

const HEIGHT = 176;
const TOP = 56; // room for the readout and two bands of place labels
const BOTTOM = 24; // room for the distance labels

export function mountProfile(el: HTMLElement, data: ProfileData, onMove: (distanceM: number) => void) {
  const total = data.d[data.d.length - 1] ?? 0;
  // A loop, not a spread: a long trail's profile can pass the engine's argument limit.
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of data.e) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const pad = Math.max(10, (hi - lo) * 0.08);
  const y0 = lo - pad;
  const y1 = hi + pad;
  let at = -1;

  el.innerHTML = `<div class="profile-chart" tabindex="0" role="slider" aria-label="Elevation along the route" aria-valuemin="0" aria-valuemax="${Math.round(total)}">
      <svg class="profile-svg" height="${HEIGHT}" aria-hidden="true"></svg>
      <p class="profile-readout" hidden></p>
    </div>
    <p class="profile-range">Lowest ${formatElevation(lo)}, highest ${formatElevation(hi)}</p>`;
  const chart = el.querySelector<HTMLElement>(".profile-chart")!;
  const svg = el.querySelector<SVGSVGElement>(".profile-svg")!;
  const readout = el.querySelector<HTMLElement>(".profile-readout")!;

  const marksSvg = (w: number, x: (d: number) => number, y: (e: number) => number) =>
    profileMarks(data, w, formatElevation)
      .map((m) => {
        const px = x(data.d[m.i]);
        const py = y(data.e[m.i]);
        const tx = (m.from + m.to) / 2;
        const ty = m.band === null ? Math.max(12, py - 9) : 12 + m.band * 14;
        const leader = m.band === null ? "" : `<line class="profile-leader" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${ty + 4}" y2="${py.toFixed(1)}"/>`;
        const text = m.label.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
        return `<g class="profile-mark" data-kind="${m.kind}">${leader}<circle class="profile-mark-dot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.5"/><text class="profile-mark-label" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle">${text}</text></g>`;
      })
      .join("");

  const draw = () => {
    const w = Math.max(200, chart.clientWidth);
    const x = (d: number) => (total ? (d / total) * w : 0);
    const y = (e: number) => TOP + (1 - (e - y0) / (y1 - y0)) * (HEIGHT - TOP - BOTTOM);
    const line = data.d.map((d, i) => `${i ? "L" : "M"}${x(d).toFixed(1)},${y(data.e[i]).toFixed(1)}`).join("");
    const base = HEIGHT - BOTTOM;
    svg.setAttribute("viewBox", `0 0 ${w} ${HEIGHT}`);
    svg.setAttribute("width", String(w));
    svg.innerHTML = `
      <path class="profile-area" d="${line}L${x(total).toFixed(1)},${base}L0,${base}Z"/>
      <path class="profile-line" d="${line}"/>
      <text class="profile-label" x="0" y="${HEIGHT - 6}">0</text>
      <text class="profile-label" x="${w}" y="${HEIGHT - 6}" text-anchor="end">${formatDistance(total)}</text>
      ${marksSvg(w, x, y)}
      <g class="profile-marker" ${at < 0 ? 'visibility="hidden"' : ""}><line class="profile-rule" y1="${TOP - 4}" y2="${base}"/><circle class="profile-dot" r="5.5"/></g>`;
    if (at >= 0) place(at);
  };

  const place = (i: number) => {
    at = i;
    const w = Math.max(200, chart.clientWidth);
    const px = total ? (data.d[i] / total) * w : 0;
    const py = TOP + (1 - (data.e[i] - y0) / (y1 - y0)) * (HEIGHT - TOP - BOTTOM);
    const g = svg.querySelector<SVGGElement>(".profile-marker")!;
    g.removeAttribute("visibility");
    g.querySelector("line")!.setAttribute("x1", String(px));
    g.querySelector("line")!.setAttribute("x2", String(px));
    g.querySelector("circle")!.setAttribute("cx", String(px));
    g.querySelector("circle")!.setAttribute("cy", String(py));
    const text = `${formatDistance(data.d[i])} in, ${formatElevation(data.e[i])}`;
    readout.hidden = false;
    readout.textContent = text;
    readout.style.left = `${Math.min(Math.max(px, 0), w)}px`;
    readout.dataset.edge = px < w * 0.2 ? "start" : px > w * 0.8 ? "end" : "";
    chart.setAttribute("aria-valuenow", String(Math.round(data.d[i])));
    chart.setAttribute("aria-valuetext", text);
    onMove(data.d[i]);
  };

  const nearest = (d: number) => {
    let lo2 = 0;
    let hi2 = data.d.length - 1;
    while (lo2 < hi2) {
      const mid = (lo2 + hi2) >> 1;
      if (data.d[mid] < d) lo2 = mid + 1;
      else hi2 = mid;
    }
    return lo2 > 0 && d - data.d[lo2 - 1] < data.d[lo2] - d ? lo2 - 1 : lo2;
  };

  const fromPointer = (e: PointerEvent) => {
    const r = chart.getBoundingClientRect();
    place(nearest(((e.clientX - r.left) / r.width) * total));
  };
  // Sideways to scrub, up and down to scroll, a tap commits on lift (design plan B5).
  bindScrub(chart, {
    move: (clientX) => fromPointer({ clientX } as PointerEvent),
    begin: () => {
      const was = at;
      return () => was >= 0 && place(was);
    },
  });
  chart.addEventListener("keydown", (e) => {
    const step = Math.max(1, Math.round(data.d.length / 50));
    if (e.key === "ArrowRight") place(Math.min(data.d.length - 1, Math.max(0, at) + step));
    else if (e.key === "ArrowLeft") place(Math.max(0, (at < 0 ? 0 : at) - step));
    else return;
    e.preventDefault();
  });
  new ResizeObserver(draw).observe(chart);
  draw();
  return { redraw: draw, point: () => at };
}
