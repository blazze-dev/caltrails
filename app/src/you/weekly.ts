// Twelve weekly bars on the You tab (design plan D.6, job 5): distance hiked in each of the last
// twelve weeks, the current week last, so a person sees at once whether they are keeping a habit.
import type { Hike } from "./data";
import { distanceParts, joinParts, type Units } from "../shared/units";

export const WEEKS = 12;
const WEEK_MS = 7 * 86_400_000;

export type Week = { start: number; distanceM: number; hikes: number };

/** Monday 00:00 local of the week holding `t`. */
export function weekStart(t: number | Date): number {
  const d = new Date(t);
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m.getTime();
}

/** Distance and hike count for each of the last `weeks` weeks, oldest first; the last is this week. */
export function weeklyDistance(hikes: readonly Hike[], now = new Date(), weeks = WEEKS): Week[] {
  const thisWeek = weekStart(now);
  const out: Week[] = Array.from({ length: weeks }, (_, i) => {
    const d = new Date(thisWeek);
    d.setDate(d.getDate() - 7 * (weeks - 1 - i));
    return { start: d.getTime(), distanceM: 0, hikes: 0 };
  });
  for (const h of hikes) {
    if (h.recording) continue;
    const at = h.facts?.startedAt ?? h.startedAt;
    // A week back is the gap between two Mondays in whole weeks (an hour of daylight saving drifts, so round).
    const back = Math.round((thisWeek - weekStart(at)) / WEEK_MS);
    if (back < 0 || back >= weeks) continue;
    const w = out[weeks - 1 - back];
    w.hikes++;
    w.distanceM += h.facts?.distanceM ?? 0;
  }
  return out;
}

const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * The bars as markup: a figure with a heading, twelve bars scaled to the longest week, the longest
 * week's distance at the top, and the first week's date and "This week" along the foot. Empty
 * when no week holds any distance, so a library of unmeasured hikes shows nothing.
 */
export function weeklyBarsHtml(weeks: readonly Week[], units: Units): string {
  const most = Math.max(...weeks.map((w) => w.distanceM));
  if (!(most > 0)) return "";
  const best = weeks.reduce((a, w) => (w.distanceM > a.distanceM ? w : a), weeks[0]);
  const now = weeks[weeks.length - 1];
  const text = (w: Week) => (w.distanceM > 0 ? joinParts(distanceParts(w.distanceM, units)) : "none");
  const summary = `Distance each week, the last ${weeks.length} weeks. This week ${text(now)}. Best week ${text(best)}, starting ${SHORT.format(best.start)}.`;
  const bars = weeks
    .map((w, i) => {
      const share = w.distanceM / most;
      const last = i === weeks.length - 1;
      return `<span class="you-week${last ? " you-week-now" : ""}" data-week="${w.start}" data-m="${Math.round(w.distanceM)}" style="height:${w.distanceM > 0 ? Math.max(4, Math.round(share * 100)) : 0}%"></span>`;
    })
    .join("");
  return `<figure class="you-weeks">
    <figcaption class="you-weeks-title">Distance each week <span class="you-weeks-top">${esc(joinParts(distanceParts(most, units)))}</span></figcaption>
    <div class="you-week-bars" role="img" aria-label="${esc(summary)}">${bars}</div>
    <div class="you-weeks-foot"><span>${esc(SHORT.format(weeks[0].start))}</span><span>This week</span></div>
  </figure>`;
}
