// A hike card: name, park, distance, climb, time, difficulty and how far away it is. Names and
// parks sit on one line; a long one is set smaller rather than wrapped or cut (design gates).
import { cardCoverHtml } from "../park/covers";
import { isBigText } from "../shared/text-zoom";
import { formatDistance, formatDuration, formatElevation } from "../shared";
import type { HikeSummary } from "./search-data";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export const DIFFICULTY_LABEL: Record<HikeSummary["difficulty"], string> = {
  easy: "Easy",
  moderate: "Moderate",
  hard: "Hard",
  unknown: "Unrated",
};

const BOOKMARK = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path class="bookmark-shape" d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;

/**
 * A card opens the hike; its bookmark opens "Save to a list". `meta` adds one line under the
 * stats (a date on Completed); `saved` paints the bookmark filled.
 */
export function cardHtml(h: HikeSummary, index: number, awayM: number | null, opts: { saved?: boolean; meta?: string; digits?: number; awayDigits?: number; hidePark?: string | null } = {}): string {
  const park = (h.park ?? h.agency) === opts.hidePark ? null : h.park ?? h.agency;
  return `<div class="card" data-i="${index}">
    <button type="button" class="card-open">
      ${cardCoverHtml(h)}
      <span class="card-name" data-min="10.5">${esc(h.name)}</span>
      ${park ? `<span class="card-park" data-min="10.5">${esc(park)}</span>` : ""}
      <span class="card-stats"><span>${formatDistance(h.distanceM, undefined, { digits: opts.digits })}</span>${h.climbM === null ? "" : `<span>${formatElevation(h.climbM)}</span>`}${
        h.hours === null ? "" : `<span>${formatDuration(h.hours * 3600)}</span>`
      }</span>
      <span class="card-foot"><span class="card-diff"><span class="diff-mark diff-${h.difficulty}"></span>${DIFFICULTY_LABEL[h.difficulty]}</span>${h.closedKm ? `<span class="card-closed">Part closed</span>` : ""}${
        awayM === null ? "" : `<span class="card-away">${formatDistance(awayM, undefined, { digits: opts.awayDigits })} away</span>`
      }</span>
      ${opts.meta ? `<span class="card-meta">${esc(opts.meta)}</span>` : ""}
    </button>
    <button type="button" class="card-save" data-hike="${esc(h.id)}" aria-pressed="${Boolean(opts.saved)}" aria-label="Save ${esc(h.name)} to a list">${BOOKMARK}</button>
  </div>`;
}

/**
 * Sets each card name or park, and any .fit-line element, that overflows its line in smaller
 * type, down to its data-min size (12 px by default). Only a line too long even then wraps, and
 * a name that long has words enough for balanced lines.
 */
export function fitNames(scope: HTMLElement) {
  const big = isBigText();
  for (const el of scope.querySelectorAll<HTMLElement>(".card-name:not([data-fit]), .card-park:not([data-fit]), .fit-line:not([data-fit])")) {
    const floor = Number(el.dataset.min) || 12;
    const width = el.clientWidth;
    if (!width) continue;
    el.dataset.fit = "1";
    if (el.scrollWidth <= width) continue;
    // Big text: wrap, balanced, in as many lines as it takes; never shrink below what the reader chose.
    if (big) {
      el.classList.add("card-line-long");
      continue;
    }
    // A card title long enough to give two lines of five words or more each wraps at its own
    // size first (the widow rule), and only shrinks when it would need three lines or more.
    if (el.classList.contains("card-name") && wordCount(el) >= 10 && wrapsInTwo(el)) continue;
    let size = parseFloat(getComputedStyle(el).fontSize);
    size = Math.max(floor, Math.floor(((size * width) / el.scrollWidth) * 2) / 2);
    el.style.fontSize = `${size}px`;
    while (el.scrollWidth > width && size > floor) {
      size -= 0.5;
      el.style.fontSize = `${size}px`;
    }
    if (el.scrollWidth > width) el.classList.add("card-line-long");
  }
}

const wordCount = (el: HTMLElement) => (el.textContent ?? "").trim().split(/\s+/).length;

/** Lets the element wrap, balanced, and keeps that when it takes two lines at most. */
function wrapsInTwo(el: HTMLElement): boolean {
  el.classList.add("card-line-long");
  const line = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
  if (el.getBoundingClientRect().height <= line * 2 + 1) return true;
  el.classList.remove("card-line-long");
  return false;
}

/** Fits again after the width changed (rotation, a resized window). */
export function refitNames(scope: HTMLElement) {
  for (const el of scope.querySelectorAll<HTMLElement>("[data-fit]")) {
    delete el.dataset.fit;
    el.style.fontSize = "";
    el.classList.remove("card-line-long");
  }
  fitNames(scope);
}
