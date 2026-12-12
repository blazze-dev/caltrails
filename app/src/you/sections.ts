// Phase 4 on the You tab: the Milestones section (where each series stands against its next
// threshold, and the three records), the Park stamps section,
// and the page of every stamp. Each record and stamp opens the hike behind it.
import { formatNumber } from "../shared";
import { YOU_ICONS } from "./icons";
import { SERIES, type Milestones } from "./milestones";
import { stampSvg, type ParkIndex, type Stamp } from "./stamps";
import {
  RECORD_NAME,
  SERIES_NAME,
  dayOf,
  esc,
  fitAll,
  fitText,
  progressText,
  recordValue,
  totalText,
} from "./html";

export type HikeLookup = (hikeId: string) => { title: string; startedAt: number } | null;

/** The Milestones section: one meter per series, then the records. */
export function milestonesHtml(ms: Milestones, hike: HikeLookup): string {
  const u = ms.units;
  const rows = SERIES.map((s) => {
    const st = ms.series[s];
    const fig = st.next ? progressText(s, st.value, st.next.n, u) : totalText(s, st.value, u);
    const share = st.next ? Math.max(0, Math.min(1, st.value / st.next.target)) : 1;
    return `<li class="you-ms-row" data-series="${s}">
        <div class="you-ms-line"><span class="you-ms-name">${SERIES_NAME[s]}</span><span class="you-ms-fig" data-v="${s}">${esc(fig)}</span></div>
        <div class="meter you-ms-meter" role="progressbar" aria-label="${SERIES_NAME[s]}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(share * 100)}" aria-valuetext="${esc(fig)}"><div class="meter-fill" style="transform:scaleX(${share.toFixed(4)})"></div></div>
      </li>`;
  }).join("");
  const records = ms.records
    .map((r) => {
      const h = hike(r.hikeId);
      return `<li><button type="button" class="you-record" data-hike="${esc(r.hikeId)}" data-kind="${r.kind}">
          <span class="you-record-top"><span class="you-record-kind">${RECORD_NAME[r.kind]}</span><span class="you-record-value" data-v="${r.kind}">${recordValue(r.kind, r.valueM, u)}</span></span>
          <span class="you-record-hike">${fitText("span", "you-record-title", h?.title ?? "", 12)}<span class="you-record-when">${esc(dayOf(r.startedAt))}</span></span>
        </button></li>`;
    })
    .join("");
  return `<section class="you-section you-ms" aria-labelledby="you-ms-h">
      <h2 id="you-ms-h">Milestones</h2>
      <ul class="you-ms-list">${rows}</ul>
      ${records ? `<ul class="you-records">${records}</ul>` : ""}
    </section>`;
}

/** The newest stamps in a row, at most four, and the way to all of them. */
export function stampStripHtml(stamps: readonly Stamp[], parks: ParkIndex | null): string {
  const head = `<div class="you-section-head"><h2>Park stamps</h2><button type="button" class="you-text-button you-open-stamps">See all</button></div>`;
  if (!stamps.length)
    return `<section class="you-section you-stamps-sec">${head}
      <button type="button" class="you-stamp-none you-open-stamps-2">${stampSvg({ id: "none", size: 48, empty: true })}<span>No park stamps yet</span></button></section>`;
  const shown = stamps.slice(0, 4);
  const count = `${formatNumber(stamps.length)} ${stamps.length === 1 ? "park" : "parks"}`;
  return `<section class="you-section you-stamps-sec">${head}
      <button type="button" class="you-stamp-strip you-open-stamps-2" aria-label="Park stamps, ${esc(count)}">${shown
        .map((s) => `<span class="you-stamp-cell">${stampSvg({ id: s.id, park: parks?.get(s.id), size: 68, label: s.name })}</span>`)
        .join("")}</button></section>`;
}

/** Every stamp, newest first; each opens to the hikes that stamped it. */
export function stampsPageHtml(stamps: readonly Stamp[], parks: ParkIndex | null, hike: HikeLookup, back: string): string {
  const head = `<div class="you-bar"><button type="button" class="you-text-button you-back">${back}You</button></div>
    <h1 class="you-title you-title-screen">Park stamps</h1>`;
  if (!stamps.length)
    return `${head}<div class="you-state you-stamps-empty">${stampSvg({ id: "none", size: 96, empty: true })}
      <h2>No park stamps yet</h2>
      <p>Each park your hikes go into adds its stamp to this page, with the day you first went there.</p></div>`;
  const items = stamps
    .map((s, i) => {
      const visits = `${formatNumber(s.visits)} ${s.visits === 1 ? "visit" : "visits"}`;
      const hikes = [...s.hikes]
        .reverse()
        .map((id) => {
          const h = hike(id);
          return h
            ? `<li><button type="button" class="you-stamp-hike" data-hike="${esc(id)}">${fitText("span", "you-stamp-hike-title", h.title, 12)}<span class="you-stamp-hike-when">${esc(dayOf(h.startedAt))}</span></button></li>`
            : "";
        })
        .join("");
      // The park's name and agency take the full width; the stamp sits under them with the visits.
      return `<li class="you-stamp-item" data-park="${esc(s.id)}">
          <button type="button" class="you-stamp-row" aria-expanded="false" aria-controls="you-stamp-hikes-${i}">
            ${fitText("span", "you-stamp-name", s.name, 14, true)}
            ${s.agency && s.agency !== s.name ? fitText("span", "you-stamp-agency", s.agency, 12) : ""}
            <span class="you-stamp-body">
              <span class="you-stamp-cell">${stampSvg({ id: s.id, park: parks?.get(s.id), size: 72 })}</span>
              <span class="you-stamp-meta"><span class="you-stamp-first">First visit ${esc(dayOf(s.firstVisit))}</span><span class="you-stamp-visits">${esc(visits)}</span></span>
              <span class="you-stamp-open">${YOU_ICONS.chevron}</span>
            </span>
          </button>
          <ul class="you-stamp-hikes" id="you-stamp-hikes-${i}" hidden>${hikes}</ul>
        </li>`;
    })
    .join("");
  return `${head}<p class="you-stamps-count">${formatNumber(stamps.length)} ${stamps.length === 1 ? "park" : "parks"}</p><ul class="you-stamp-list">${items}</ul>`;
}

/** Fits the long names in a view to one line now and whenever its width changes. */
export function keepFitted(el: HTMLElement): () => void {
  let width = el.clientWidth;
  fitAll(el);
  const ro = new ResizeObserver(() => {
    if (el.clientWidth === width) return;
    width = el.clientWidth;
    fitAll(el);
  });
  ro.observe(el);
  return () => ro.disconnect();
}
