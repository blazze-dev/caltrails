// Finds hikes for an AskIntent. Hard constraints narrow the list (the same rules the Explore
// filter chips use: a hike whose value is unknown matches no constraint on it). Soft preferences
// only order what is left. Pure: the caller passes the hikes, the distance to each, and the app's
// own kids and stroller rules, so Node runs this file in app/src/ask/test.
import { MOSTLY_SHADED, type HikeSummary } from "../explore/search-data";
import type { AskIntent, Soft } from "./intent";
import { awayForDrive, driveMinutes, hoursBeforeSunset, resolve, type Resolved } from "./resolve";

/** Share of a hike under canopy that counts as "mostly shaded", the same line as the filter sheet's. */
export const SHADED = MOSTLY_SHADED;

/** A hike as Ask sees it: the search record. */
export type AskHike = HikeSummary;

export interface AskContext {
  now: Date;
  hikes: AskHike[];
  /** Straight-line metres from the origin (you, or a named place) to hike i's start. */
  away: (i: number) => number;
  /** The app's own rules (explore/filters.ts forKids and forStroller). */
  forKids: (h: HikeSummary) => boolean;
  forStroller: (h: HikeSummary) => boolean;
  /** Hike ids already done, for "new to me". */
  doneIds?: ReadonlySet<string>;
  /** First forecast period, when cached. */
  rainChance?: number | null;
  tempC?: number | null;
}

export interface Pick {
  index: number;
  score: number;
  awayM: number;
  driveMin: number;
  /** Hours as the search record gives them (null when unknown). */
  hours: number | null;
  /** Hours left before sunset at the trailhead after the drive and the margin; null when not asked or no sunset. */
  slackHours: number | null;
}

export interface Rule {
  id: string;
  label: string;
  test: (h: AskHike, i: number) => boolean;
}

export interface AskResult {
  /** Hikes that pass every hard rule, best first. */
  ranked: Pick[];
  /** The rule whose removal gives results, when none passed. */
  blockedBy: Rule | null;
  /** Notes the answer must show (rain, heat). */
  notes: string[];
  resolved: Resolved;
  rules: Rule[];
}

export function rulesFor(intent: AskIntent, ctx: AskContext, resolved: Resolved): Rule[] {
  const r: Rule[] = [];
  const add = (id: string, label: string, test: Rule["test"]) => r.push({ id, label, test });
  const num = (v: number | null, lo: number | null, hi: number | null) => v !== null && (lo === null || v >= lo) && (hi === null || v <= hi);
  if (intent.difficulty.length) add("difficulty", "difficulty", (h) => intent.difficulty.includes(h.difficulty));
  if (intent.shape.length) add("shape", "shape", (h) => intent.shape.includes(h.shape));
  if (intent.attractions.length) add("attractions", "what to see", (h) => intent.attractions.some((a) => h.attractions.includes(a)));
  if (intent.minDistanceM !== null || intent.maxDistanceM !== null) add("distance", "length", (h) => num(h.distanceM, intent.minDistanceM, intent.maxDistanceM));
  if (intent.minClimbM !== null || intent.maxClimbM !== null) add("climb", "climb", (h) => num(h.climbM, intent.minClimbM, intent.maxClimbM));
  if (intent.minHours !== null || intent.maxHours !== null) add("hours", "time", (h) => num(h.hours, intent.minHours, intent.maxHours));
  if (resolved.maxAwayM !== null) add("away", "distance from you", (_h, i) => ctx.away(i) <= resolved.maxAwayM!);
  if (intent.dogs) add("dogs", "dogs", (h) => h.dogs === "yes" || h.dogs === "leashed");
  if (intent.kids) add("kids", "kids", (h) => ctx.forKids(h));
  if (intent.stroller) add("stroller", "stroller", (h) => ctx.forStroller(h));
  if (intent.wheelchair) add("wheelchair", "wheelchairs", (h) => h.wheelchair === "yes");
  if (intent.shadeRequired) add("shade", "shade", (h) => h.shade !== null && h.shade >= SHADED);
  if (resolved.finishBySunset) {
    add("sunset", "back before sunset", (h, i) => {
      if (h.hours === null) return false;
      const room = hoursBeforeSunset(resolved.startAt, h.start[1], h.start[0], driveMinutes(ctx.away(i)));
      return room === null || h.hours <= room;
    });
  }
  return r;
}

const WATER = new Set(["lake", "river", "beach", "waterfall"]);
const VIEWS = new Set(["viewpoint", "peak"]);

/** 0 to 1: how well a hike fits one soft preference. Unknown scores 0 and the answer says so. */
function lean(s: Soft, h: AskHike, ctx: AskContext): number {
  switch (s) {
    case "shade":
      return h.shade ?? 0;
    case "views":
      return h.attractions.some((a) => VIEWS.has(a)) ? 1 : 0;
    case "water":
      return h.attractions.some((a) => WATER.has(a)) ? 1 : 0;
    // Curated hikes are the well known ones, so a quiet request leans to the others.
    case "quiet":
      return h.curated ? 0 : 1;
    case "new":
      return ctx.doneIds?.has(h.id) ? 0 : 1;
  }
}

export function runAsk(intent: AskIntent, ctx: AskContext): AskResult {
  const resolved = resolve(intent, ctx.now);
  const rules = rulesFor(intent, ctx, resolved);
  const soft = new Set<Soft>(intent.soft);
  if (intent.notHot) soft.add("shade");
  const reach = resolved.maxAwayM ?? awayForDrive(60);
  const ranked: Pick[] = [];
  const passes = (skip: string | null) => {
    const out: Pick[] = [];
    for (let i = 0; i < ctx.hikes.length; i++) {
      const h = ctx.hikes[i];
      if (h.longTrail) continue;
      let ok = true;
      for (const rule of rules) if (rule.id !== skip && !rule.test(h, i)) { ok = false; break; }
      if (!ok) continue;
      const awayM = ctx.away(i);
      let score = 0;
      for (const s of soft) score += 2 * lean(s, h, ctx);
      score += (h.curated ? 0.5 : 0) + Math.max(0, 1 - awayM / reach);
      const room = resolved.finishBySunset ? hoursBeforeSunset(resolved.startAt, h.start[1], h.start[0], driveMinutes(awayM)) : null;
      out.push({ index: i, score, awayM, driveMin: driveMinutes(awayM), hours: h.hours, slackHours: room !== null && h.hours !== null ? room - h.hours : null });
    }
    return out.sort((a, b) => b.score - a.score || a.awayM - b.awayM || ctx.hikes[a.index].id.localeCompare(ctx.hikes[b.index].id));
  };
  ranked.push(...passes(null));
  let blockedBy: Rule | null = null;
  if (!ranked.length) {
    // Offer to drop the rule that, removed alone, brings results; try the likely culprits first.
    const order = ["sunset", "shade", "kids", "stroller", "wheelchair", "dogs", "hours", "climb", "distance", "away", "attractions", "shape", "difficulty"];
    for (const id of order) {
      const rule = rules.find((x) => x.id === id);
      if (rule && passes(id).length) { blockedBy = rule; break; }
    }
  }
  const notes: string[] = [];
  if (intent.noRain && typeof ctx.rainChance === "number" && ctx.rainChance >= 40) notes.push(`Rain ${ctx.rainChance}% in the forecast.`);
  if (intent.notHot && typeof ctx.tempC === "number" && ctx.tempC >= 29) notes.push("The forecast is hot, so shade ranks first.");
  return { ranked, blockedBy, notes, resolved, rules };
}
