// Small pieces of markup shared by the Phase 4 views (sections.ts, summary.ts): escaping, a
// number with its unit set small, durations, dates, one-line names, and every milestone's words.
// Numbers and units come from units.ts only.
import { distanceParts, elevationParts, formatNumber, joinParts, roundParts, type Parts, type Units } from "../shared";
import { fitLine } from "../live/fit";
import { EVEREST, type Crossing, type RecordKind, type Series } from "./milestones";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A number, then a no-break space and its unit set small; no space before a slash ("19:12/mi"). */
export const num = (p: Parts) => `${esc(p.value)}${p.unit.startsWith("/") ? "" : " "}<span class="you-unit">${esc(p.unit)}</span>`;

/** "1 h 56 min" with the units set small. */
export function dur(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} <span class="you-unit">min</span>`;
  return `${h} <span class="you-unit">h</span> ${m} <span class="you-unit">min</span>`;
}

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
/** "Nov 8, 2026". */
export const dayOf = (t: number) => DAY.format(t);

/**
 * One-line text for names that can be long (hike titles, park names): set smaller down to the
 * element's data-min, then cut after a whole word with the full name kept (live/fit.ts, the rule
 * every screen uses). A name marked data-wrap with ten words or more wraps instead, in balanced
 * lines, which then hold five words or more each (HANDOFF rule 9). Runs on every
 * [data-fit-text] in `scope`, again when its width changes.
 */
export function fitAll(scope: HTMLElement): void {
  for (const el of scope.querySelectorAll<HTMLElement>("[data-fit-text]")) {
    const text = el.dataset.fitText!;
    el.classList.remove("you-wrapped");
    fitLine(el, text);
    if (el.hasAttribute("data-wrap") && el.hasAttribute("title") && text.split(/\s+/).length >= 10) {
      el.textContent = text;
      el.removeAttribute("title");
      el.removeAttribute("aria-label");
      el.classList.add("you-wrapped");
    }
  }
}

/** An element whose text fitAll fits to one line; `cls` and `min` as the caller needs. */
export const fitText = (tag: string, cls: string, text: string, min = 13, wrapLong = false) =>
  `<${tag} class="${cls}" data-fit-text="${esc(text)}" data-min="${min}"${wrapLong ? " data-wrap" : ""}>${esc(text)}</${tag}>`;

// ---- milestone words -----------------------------------------------------------------------

export const SERIES_NAME: Record<Series, string> = { hikes: "Hikes", distance: "Distance", climb: "Climb", parks: "Park stamps" };

/** A threshold as the screen writes it: 25, or 100 mi, or 10,000 ft. */
export function thresholdText(series: Series, n: number, units: Units): string {
  if (series === "distance") return joinParts(roundParts(n, "distance", units));
  if (series === "climb") return joinParts(roundParts(n, "elevation", units));
  return formatNumber(n);
}

/** Where a series stands against its next threshold: 12 of 25, or 48.2 of 50 mi. */
export function progressText(series: Series, value: number, n: number, units: Units): string {
  // Nothing yet reads "0", not "0.00".
  const now = value <= 0 ? "0" : series === "distance" ? distanceParts(value, units).value : series === "climb" ? elevationParts(value, units).value : formatNumber(value);
  return `${now} of ${thresholdText(series, n, units)}`;
}

/** A series' total when every threshold is earned. */
export function totalText(series: Series, value: number, units: Units): string {
  if (series === "distance") return joinParts(distanceParts(value, units));
  if (series === "climb") return joinParts(elevationParts(value, units));
  return formatNumber(value);
}

/** What a lifetime threshold is called: Your first hike, 50 mi in total, 5 park stamps in total. */
export function crossingTitle(c: Pick<Crossing, "series" | "n">, units: Units): string {
  const t = thresholdText(c.series, c.n, units);
  if (c.series === "hikes") return c.n === 1 ? "Your first hike" : `${t} hikes in total`;
  if (c.series === "parks") return c.n === 1 ? "Your first park stamp" : `${t} park stamps in total`;
  return c.series === "distance" ? `${t} in total` : `${t} climbed in total`;
}

/** The one line under a crossing, when it has one worth saying. */
export const crossingDetail = (c: Pick<Crossing, "series" | "n">, units: Units): string | null =>
  c.series === "climb" && c.n === EVEREST[units] ? "The height of Everest" : null;

export const RECORD_NAME: Record<RecordKind, string> = { distance: "Longest hike", climb: "Most climb", high: "Highest point" };

/** A record's value with its unit set small. */
export const recordValue = (kind: RecordKind, m: number, units: Units) => num(kind === "distance" ? distanceParts(m, units) : elevationParts(m, units));
export const recordValueText = (kind: RecordKind, m: number, units: Units) => joinParts(kind === "distance" ? distanceParts(m, units) : elevationParts(m, units));
