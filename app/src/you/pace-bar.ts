// A split's pace as a bar on the hike page (design plan D.6, job 4).
import type { Split } from "../shared/stats";
import { joinParts, paceParts, type Units } from "../shared/units";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Seconds per metre for a split; null when it has no distance or no moving time. */
const paceOf = (x: Split) => (x.distanceM > 0 && x.movingS > 0 ? x.movingS / x.distanceM : null);

/**
 * A table cell holding one bar: the fastest split fills the cell, a slower one is shorter, so a
 * longer bar is a faster mile (the zero is honest: a split 3% slower is 3% shorter). The bar is a
 * picture; its label says the pace in words. A split with no pace gets an empty cell.
 */
export function paceBar(sp: Split, all: Split[], units: Units): string {
  const mine = paceOf(sp);
  const paces = all.map(paceOf).filter((p): p is number => p !== null);
  if (mine === null || !paces.length) return `<td class="you-split-pace"></td>`;
  const share = Math.max(0.08, Math.min(1, Math.min(...paces) / mine));
  const text = paceParts(mine, units);
  const words = text ? `Pace ${joinParts(text)}` : "Pace";
  return `<td class="you-split-pace"><span class="split-bar meter-fill" style="width:${(share * 100).toFixed(1)}%" role="img" aria-label="${esc(words)}"></span></td>`;
}
