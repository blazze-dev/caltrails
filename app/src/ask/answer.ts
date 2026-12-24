// What the answer sheet says. Every figure comes from the search record, the sun calculation or
// the forecast, filled into a template here; no model writes any of it. Formatting comes in
// through `Fmt` (the app passes units.ts and back-by.ts), so this file runs in Node for tests.
import type { AskHike, Pick } from "./rank";
import type { AskIntent } from "./intent";
import type { Resolved } from "./resolve";

export interface Fmt {
  distance: (metres: number) => string;
  elevation: (metres: number) => string;
  /** "1.5 h", "45 min". */
  hours: (hours: number) => string;
  /** The Back by line as separate parts (trail/back-by.ts backByParts). */
  backBy: (hours: number | null, lat: number, lon: number, startAt: Date) => string[];
}

export interface Chip {
  id: string;
  label: string;
  /** The intent with this one thing taken out, for a tap on the chip. */
  remove: (i: AskIntent) => AskIntent;
}

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const ATTRACTION: Record<string, string> = { waterfall: "Waterfall", viewpoint: "Viewpoint", peak: "Peak", lake: "Lake", river: "River", beach: "Beach", cave: "Cave", hot_spring: "Hot spring" };
const SHAPE: Record<string, string> = { loop: "Loop", lollipop: "Loop with a stem", "out-and-back": "Out and back", "point-to-point": "Point to point" };
const SOFT: Record<string, string> = { shade: "Shade", views: "Views", water: "Near water", quiet: "Quiet", new: "New to you" };

/** What the request was taken to mean, one chip each. Tapping one removes it. */
export function chipsFor(intent: AskIntent, resolved: Resolved, fmt: Fmt, now: Date): Chip[] {
  const chips: Chip[] = [];
  const add = (id: string, label: string, remove: (i: AskIntent) => AskIntent) => chips.push({ id, label, remove });
  for (const d of intent.difficulty) add(`d-${d}`, cap(d), (i) => ({ ...i, difficulty: i.difficulty.filter((x) => x !== d) }));
  for (const s of intent.shape) add(`s-${s}`, SHAPE[s], (i) => ({ ...i, shape: i.shape.filter((x) => x !== s) }));
  for (const a of intent.attractions) add(`a-${a}`, ATTRACTION[a], (i) => ({ ...i, attractions: i.attractions.filter((x) => x !== a) }));
  if (intent.minHours !== null && intent.maxHours !== null) add("hours", `${fmt.hours(intent.minHours)} to ${fmt.hours(intent.maxHours)}`, (i) => ({ ...i, minHours: null, maxHours: null }));
  else if (intent.maxHours !== null) add("hours", `Under ${fmt.hours(intent.maxHours)}`, (i) => ({ ...i, maxHours: null }));
  else if (intent.minHours !== null) add("hours", `Over ${fmt.hours(intent.minHours)}`, (i) => ({ ...i, minHours: null }));
  if (intent.minDistanceM !== null && intent.maxDistanceM !== null) add("distance", `${fmt.distance(intent.minDistanceM)} to ${fmt.distance(intent.maxDistanceM)}`, (i) => ({ ...i, minDistanceM: null, maxDistanceM: null }));
  else if (intent.maxDistanceM !== null) add("distance", `Under ${fmt.distance(intent.maxDistanceM)}`, (i) => ({ ...i, maxDistanceM: null }));
  else if (intent.minDistanceM !== null) add("distance", `Over ${fmt.distance(intent.minDistanceM)}`, (i) => ({ ...i, minDistanceM: null }));
  if (intent.maxClimbM !== null) add("climb-max", `Climb under ${fmt.elevation(intent.maxClimbM)}`, (i) => ({ ...i, maxClimbM: null }));
  if (intent.minClimbM !== null) add("climb-min", `Climb over ${fmt.elevation(intent.minClimbM)}`, (i) => ({ ...i, minClimbM: null }));
  if (intent.maxDriveMin !== null) add("drive", `Within ${Math.round(intent.maxDriveMin)} min drive`, (i) => ({ ...i, maxDriveMin: null }));
  if (intent.maxAwayM !== null) add("away", `Within ${fmt.distance(intent.maxAwayM)}`, (i) => ({ ...i, maxAwayM: null }));
  if (intent.near) add("near", `Near ${intent.near.replace(/\b[a-z]/g, (c) => c.toUpperCase())}`, (i) => ({ ...i, near: null }));
  if (intent.dogs) add("dogs", "Dogs allowed", (i) => ({ ...i, dogs: false }));
  if (intent.kids) add("kids", "Good for kids", (i) => ({ ...i, kids: false }));
  if (intent.stroller) add("stroller", "Stroller friendly", (i) => ({ ...i, stroller: false }));
  if (intent.wheelchair) add("wheelchair", "Wheelchair friendly", (i) => ({ ...i, wheelchair: false }));
  for (const s of intent.soft) {
    if (s === "shade" && intent.shadeRequired) add("shade", "Mostly shaded", (i) => ({ ...i, shadeRequired: false, soft: i.soft.filter((x) => x !== "shade") }));
    else add(`soft-${s}`, SOFT[s], (i) => ({ ...i, soft: i.soft.filter((x) => x !== s) }));
  }
  // A late start is what brings the sunset rule in, so dropping the rule drops that start too.
  if (resolved.finishBySunset) add("sunset", "Back before sunset", (i) => ({ ...i, backBeforeSunset: false, start: null }));
  if (intent.noRain) add("rain", "No rain", (i) => ({ ...i, noRain: false }));
  if (intent.notHot) add("hot", "Not hot", (i) => ({ ...i, notHot: false }));
  if (intent.start) {
    const k = intent.start.kind;
    const day = intent.start.dayOffset;
    const dayName = day === null ? null : day === 1 ? "Tomorrow" : WEEKDAY[(now.getDay() + day) % 7];
    const when = k === "after-work" ? "After work" : k === "clock" ? clockLabel(intent.start.hour ?? 0, intent.start.minute ?? 0) : k === "now" ? null : cap(k === "evening" ? "this evening" : k === "morning" ? "morning" : "afternoon");
    const label = [dayName, when].filter(Boolean).join(" ");
    if (label) add("start", label, (i) => ({ ...i, start: null }));
  }
  return chips;
}

const clockLabel = (h: number, m: number) => `At ${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;

/**
 * The "why" line as parts that each stay whole, like the Back by line. It adds what the card does
 * not show (shade, what you will see, the drive, the time back); distance, climb, time and
 * difficulty are on the card, and the simplicity scan counts a repeat as a second copy.
 */
export function whyParts(h: AskHike, pick: Pick, intent: AskIntent, resolved: Resolved, fmt: Fmt): string[] {
  const parts: string[] = [];
  if (intent.soft.includes("shade") || intent.shadeRequired || intent.notHot) {
    parts.push(typeof h.shade === "number" ? `${Math.round(h.shade * 100)}% under trees` : "Shade unknown");
  }
  const seen = intent.attractions.filter((a) => h.attractions.includes(a));
  if (seen.length) parts.push(seen.map((a) => ATTRACTION[a]).join(" and "));
  if (pick.driveMin >= 1) parts.push(`About ${pick.driveMin} min drive`);
  parts.push(...fmt.backBy(h.hours, h.start[1], h.start[0], resolved.startAt));
  return parts;
}

/** The sentence for an empty result: which rule to drop. */
export const emptyText = (rule: { label: string } | null) =>
  rule ? `Nothing fits all of it. Drop ${rule.label}?` : "Nothing matches. Try fewer words.";
