// "Your past hikes" on the trail page (design plan D.6, job 7): once you have walked a trail three
// times or more with a recorded track, a strip of the latest five, each a date, a pace bar (a
// longer bar is a faster walk, as in the splits) and the moving time. Nothing is shown before
// that, so a first or second visit stays as short as it was.
import { currentId } from "../explore/search-data";
import { cachedFacts } from "../you/data";
import { allCompleted } from "../lists/user-data";
import { formatDuration, joinParts, paceParts } from "../shared";

export type PastHike = { startedAt: number; movingS: number; distanceM: number };

export const PAST_MIN = 3;
export const PAST_MAX = 5;

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Your recorded hikes on one trail, newest first, from Completed and the facts cached for each track. */
export function pastHikesOn(hikeId: string): PastHike[] {
  const seen = new Set<string>();
  const out: PastHike[] = [];
  for (const c of allCompleted()) {
    if (currentId(c.hikeId) !== currentId(hikeId) || !c.trackId || seen.has(c.trackId)) continue;
    seen.add(c.trackId);
    const f = cachedFacts(c.trackId);
    if (f && f.distanceM > 0 && f.movingS > 0) out.push({ startedAt: f.startedAt, movingS: f.movingS, distanceM: f.distanceM });
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/** The section, or an empty string when there are fewer than three hikes. */
export function pastHikesHtml(all: PastHike[]): string {
  if (all.length < PAST_MIN) return "";
  const paceOf = (p: PastHike) => p.movingS / p.distanceM;
  const best = Math.min(...all.map(paceOf));
  const rows = all.slice(0, PAST_MAX).map((p) => {
    const share = Math.max(0.08, Math.min(1, best / paceOf(p)));
    const pace = paceParts(paceOf(p));
    const words = pace ? `Pace ${joinParts(pace)}` : "Pace";
    return `<li class="past-row"><span class="past-date">${DATE.format(p.startedAt)}</span><span class="past-bar" role="img" aria-label="${words}"><span class="past-fill" style="width:${(share * 100).toFixed(1)}%"></span></span><span class="past-time">${formatDuration(p.movingS)}</span></li>`;
  });
  return `<section class="trail-section trail-past" data-count="${Math.min(all.length, PAST_MAX)}"><h2 class="trail-h2">Your past hikes</h2><ul class="past-list">${rows.join("")}</ul></section>`;
}
