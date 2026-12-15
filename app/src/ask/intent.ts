// What Ask CalTrails understood from a request. Both the rules parser (parse.ts) and Gemini Nano
// produce this shape, and both pass through normalizeIntent, so nothing the model says reaches
// the search without being checked. Distances are metres, times are hours or minutes as named.
// A field left null or empty means the person did not say; nothing is guessed (rule 3).
import type { Attraction, Difficulty, Shape } from "../explore/search-data";

export type StartWord = "now" | "after-work" | "morning" | "afternoon" | "evening" | "clock";
export type Soft = "shade" | "views" | "water" | "quiet" | "new";

export interface AskStart {
  kind: StartWord;
  /** Days from today when a day was named ("tomorrow" is 1); null for today. */
  dayOffset: number | null;
  /** Clock time, 24-hour, when kind is "clock". */
  hour: number | null;
  minute: number | null;
}

export interface AskIntent {
  difficulty: Difficulty[];
  shape: Shape[];
  attractions: Attraction[];
  minDistanceM: number | null;
  maxDistanceM: number | null;
  maxClimbM: number | null;
  minClimbM: number | null;
  /** Hike time in hours. */
  maxHours: number | null;
  minHours: number | null;
  /** Straight-line metres from you ("within 10 miles"). */
  maxAwayM: number | null;
  /** Drive time in minutes ("30 minutes away"). */
  maxDriveMin: number | null;
  dogs: boolean;
  kids: boolean;
  stroller: boolean;
  wheelchair: boolean;
  /** Hard shade ("mostly shaded") versus a soft lean toward it. */
  shadeRequired: boolean;
  soft: Soft[];
  backBeforeSunset: boolean;
  start: AskStart | null;
  /** A place or park name the person gave ("near Mill Valley"). */
  near: string | null;
  noRain: boolean;
  notHot: boolean;
  /** The words the parser did not use, for Nano to look at. */
  unparsed: string[];
}

export const emptyIntent = (): AskIntent => ({
  difficulty: [],
  shape: [],
  attractions: [],
  minDistanceM: null,
  maxDistanceM: null,
  maxClimbM: null,
  minClimbM: null,
  maxHours: null,
  minHours: null,
  maxAwayM: null,
  maxDriveMin: null,
  dogs: false,
  kids: false,
  stroller: false,
  wheelchair: false,
  shadeRequired: false,
  soft: [],
  backBeforeSunset: false,
  start: null,
  near: null,
  noRain: false,
  notHot: false,
  unparsed: [],
});

const DIFFICULTIES: Difficulty[] = ["easy", "moderate", "hard"];
const SHAPES: Shape[] = ["loop", "lollipop", "out-and-back", "point-to-point"];
const ATTRACTION_IDS: Attraction[] = ["waterfall", "viewpoint", "peak", "lake", "river", "beach", "cave", "hot_spring"];
const SOFTS: Soft[] = ["shade", "views", "water", "quiet", "new"];
const STARTS: StartWord[] = ["now", "after-work", "morning", "afternoon", "evening", "clock"];

type Raw = Record<string, unknown>;
const list = <T extends string>(v: unknown, allowed: readonly T[]): T[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is T => allowed.includes(x as T)))] : [];
const positive = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= max ? v : null;
const flag = (v: unknown) => v === true;

/** Checks anything shaped like an AskIntent (a model's JSON, say) and returns a safe one. Unknown keys and bad values drop out. */
export function normalizeIntent(input: unknown): AskIntent {
  const out = emptyIntent();
  if (!input || typeof input !== "object") return out;
  const r = input as Raw;
  out.difficulty = list(r.difficulty, DIFFICULTIES);
  out.shape = list(r.shape, SHAPES);
  out.attractions = list(r.attractions, ATTRACTION_IDS);
  out.soft = list(r.soft, SOFTS);
  out.minDistanceM = positive(r.minDistanceM, 500_000);
  out.maxDistanceM = positive(r.maxDistanceM, 500_000);
  out.maxClimbM = positive(r.maxClimbM, 10_000);
  out.minClimbM = positive(r.minClimbM, 10_000);
  out.maxHours = positive(r.maxHours, 48);
  out.minHours = positive(r.minHours, 48);
  out.maxAwayM = positive(r.maxAwayM, 1_000_000);
  out.maxDriveMin = positive(r.maxDriveMin, 600);
  out.dogs = flag(r.dogs);
  out.kids = flag(r.kids);
  out.stroller = flag(r.stroller);
  out.wheelchair = flag(r.wheelchair);
  out.shadeRequired = flag(r.shadeRequired);
  out.backBeforeSunset = flag(r.backBeforeSunset);
  out.noRain = flag(r.noRain);
  out.notHot = flag(r.notHot);
  if (typeof r.near === "string" && r.near.trim() && r.near.length <= 60) out.near = r.near.trim();
  const s = r.start as Raw | null | undefined;
  if (s && typeof s === "object" && STARTS.includes(s.kind as StartWord)) {
    const day = typeof s.dayOffset === "number" && Number.isInteger(s.dayOffset) && s.dayOffset >= 0 && s.dayOffset <= 14 ? s.dayOffset : null;
    const hour = typeof s.hour === "number" && Number.isInteger(s.hour) && s.hour >= 0 && s.hour <= 23 ? s.hour : null;
    const minute = typeof s.minute === "number" && Number.isInteger(s.minute) && s.minute >= 0 && s.minute <= 59 ? s.minute : 0;
    if (s.kind !== "clock" || hour !== null) out.start = { kind: s.kind as StartWord, dayOffset: day, hour, minute: hour === null ? null : minute };
  }
  // A range that points the wrong way is not a request anyone made; keep the upper bound.
  if (out.minDistanceM !== null && out.maxDistanceM !== null && out.minDistanceM > out.maxDistanceM) out.minDistanceM = null;
  if (out.minHours !== null && out.maxHours !== null && out.minHours > out.maxHours) out.minHours = null;
  if (out.minClimbM !== null && out.maxClimbM !== null && out.minClimbM > out.maxClimbM) out.minClimbM = null;
  return out;
}

/** True when the intent holds at least one constraint or preference. */
export const hasConstraint = (i: AskIntent) =>
  i.difficulty.length + i.shape.length + i.attractions.length + i.soft.length > 0 ||
  [i.minDistanceM, i.maxDistanceM, i.maxClimbM, i.minClimbM, i.maxHours, i.minHours, i.maxAwayM, i.maxDriveMin, i.near].some((v) => v !== null) ||
  [i.dogs, i.kids, i.stroller, i.wheelchair, i.shadeRequired, i.backBeforeSunset, i.noRain, i.notHot].some(Boolean) ||
  i.start !== null;
