// The live screen's elevation strip: the route's profile with a "you are here" marker, the part
// walked set darker than the part ahead. Without a route, your own profile so far, the marker at
// its end. One series, so no legend: the heading above names it. A glance strip on the move, so
// it takes no touch; the trail page's profile is the one you drag.

export type StripData = { d: readonly number[]; e: readonly number[] };

const H_PLAIN = 84;
const PAD_BOTTOM = 6;

/** Where on the route the sun sets at your pace, and the last point worth walking to: metres along it, with their labels. */
export type StripMarks = { sunsetM: number | null; turnM: number | null; turnLabel: string };

export function drawStrip(svg: SVGSVGElement, data: StripData | null, atM: number | null, marks: StripMarks | null = null): void {
  const labelled = !!marks && (marks.sunsetM !== null || marks.turnM !== null);
  const H = labelled ? H_PLAIN + 26 : H_PLAIN;
  const PAD_TOP = labelled ? 34 : 8;
  const w = Math.max(200, Math.round(svg.getBoundingClientRect().width || svg.clientWidth || 320));
  svg.setAttribute("viewBox", `0 0 ${w} ${H}`);
  svg.setAttribute("height", String(H));
  if (!data || data.d.length < 2) {
    svg.innerHTML = "";
    return;
  }
  const total = data.d[data.d.length - 1] || 1;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of data.e) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = Math.max(20, hi - lo);
  const y0 = lo - span * 0.08;
  const y1 = lo + span * 1.08;
  const x = (d: number) => (d / total) * w;
  const y = (e: number) => PAD_TOP + (1 - (e - y0) / (y1 - y0)) * (H - PAD_TOP - PAD_BOTTOM);
  const base = H - PAD_BOTTOM;
  // At most one point per pixel column keeps a long route's path small.
  const step = Math.max(1, Math.floor(data.d.length / w));
  const pts: string[] = [];
  for (let i = 0; i < data.d.length; i += step) pts.push(`${x(data.d[i]).toFixed(1)},${y(data.e[i]).toFixed(1)}`);
  pts.push(`${x(total).toFixed(1)},${y(data.e[data.e.length - 1]).toFixed(1)}`);
  const line = `M${pts.join("L")}`;
  const area = `${line}L${w},${base}L0,${base}Z`;
  const at = atM === null ? null : Math.max(0, Math.min(total, atM));
  let marker = "";
  let walked = "";
  if (at !== null) {
    // Kept clear of the edges, so the whole dot shows at the start and at the finish.
    const px = Math.max(7, Math.min(w - 7, x(at)));
    // Height at the marker, between the two samples around it.
    let i = 0;
    while (i + 1 < data.d.length && data.d[i + 1] < at) i++;
    const j = Math.min(i + 1, data.d.length - 1);
    const f = data.d[j] > data.d[i] ? (at - data.d[i]) / (data.d[j] - data.d[i]) : 0;
    const py = y(data.e[i] + f * (data.e[j] - data.e[i]));
    walked = `<clipPath id="strip-walked"><rect x="0" y="0" width="${px.toFixed(1)}" height="${H}"/></clipPath>
      <path class="strip-area-walked" d="${area}" clip-path="url(#strip-walked)"/>`;
    marker = `<line class="strip-rule" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${PAD_TOP - 4}" y2="${base}"/>
      <circle class="strip-dot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="6"/>`;
  }
  // Sunset and the turn-around: a dashed rule each with a label above. The turn label sits left of
  // its rule and the sunset label right of its, flipped when a side has no room; if the two labels
  // would still touch, the sunset label drops to a second row.
  let flags = "";
  if (labelled && marks) {
    const widthOf = (t: string) => t.length * 6.8;
    const items: Array<{ px: number; text: string; cls: string; side: "left" | "right"; row: 0 | 1; from: number; to: number }> = [];
    const place = (m: number, text: string, want: "left" | "right", cls: string) => {
      const px = Math.max(1, Math.min(w - 1, x(Math.max(0, Math.min(total, m)))));
      const tw = widthOf(text);
      let side = want;
      if (side === "left" && px - 4 - tw < 0) side = "right";
      else if (side === "right" && px + 4 + tw > w) side = "left";
      const from = side === "left" ? px - 4 - tw : px + 4;
      const item = { px, text, cls, side, row: 0 as 0 | 1, from, to: from + tw };
      if (items.some((o) => o.row === 0 && item.from < o.to + 6 && item.to > o.from - 6)) item.row = 1;
      items.push(item);
    };
    if (marks.turnM !== null) place(marks.turnM, marks.turnLabel, "left", "strip-turn");
    if (marks.sunsetM !== null) place(marks.sunsetM, "Sunset", "right", "strip-sunset");
    for (const it of items) {
      const tx = it.side === "left" ? it.px - 4 : it.px + 4;
      flags += `<line class="strip-flag-rule ${it.cls}" x1="${it.px.toFixed(1)}" x2="${it.px.toFixed(1)}" y1="2" y2="${base}"/><text class="strip-flag-label" x="${tx.toFixed(1)}" y="${13 + it.row * 14}" text-anchor="${it.side === "left" ? "end" : "start"}">${it.text}</text>`;
    }
  }
  svg.setAttribute("viewBox", `0 0 ${w} ${H}`);
  svg.setAttribute("height", String(H));
  svg.innerHTML = `<path class="strip-area" d="${area}"/>${walked}<path class="strip-line" d="${line}"/>${flags}${marker}`;
}
