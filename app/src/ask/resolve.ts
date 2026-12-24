// Turns the relative words of an AskIntent into numbers: when the hike starts, how long a hike
// can be before sunset, and how far a drive is. Pure and offline: no DOM, no runtime imports from
// the app but the sun calculation, so Node runs it in app/src/ask/test.
import { BACK_MARGIN_MIN } from "../live/eta";
import { sunTimes } from "../trail/sun";
import type { AskIntent, AskStart } from "./intent";

/** When "after work" starts, local time. */
export const AFTER_WORK = { hour: 17, minute: 30 };
const START_AT: Record<Exclude<AskStart["kind"], "clock" | "now">, { hour: number; minute: number }> = {
  "after-work": AFTER_WORK,
  morning: { hour: 9, minute: 0 },
  afternoon: { hour: 13, minute: 0 },
  evening: { hour: 18, minute: 0 },
};
/** Minutes kept free between getting back and sunset: the live screen's own margin. */
export const SUNSET_MARGIN_MIN = BACK_MARGIN_MIN;
/** Drive time is a labelled estimate: straight line x 1.4 at 55 km/h. */
export const DRIVE_DETOUR = 1.4;
export const DRIVE_KMH = 55;
/** A named start at or after this hour means the hike must finish before sunset, said or not. */
const LATE_START_HOUR = 15;

/** The start time for a request: the later of now and the named time today, the named time on another day. */
export function resolveStart(start: AskStart | null, now: Date): Date {
  if (!start || start.kind === "now") {
    if (start?.dayOffset) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + start.dayOffset, 9, 0, 0);
      return d;
    }
    return now;
  }
  const at = start.kind === "clock" ? { hour: start.hour ?? 0, minute: start.minute ?? 0 } : START_AT[start.kind];
  const day = start.dayOffset ?? 0;
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, at.hour, at.minute, 0);
  return day === 0 && t < now ? now : t;
}

export interface Resolved {
  startAt: Date;
  /** The hike must be back before sunset (said, or a start in the afternoon or later). */
  finishBySunset: boolean;
  /** Straight-line metres from the origin allowed by "within 10 miles" or a drive limit; null for no limit. */
  maxAwayM: number | null;
}

/** Metres of straight line that a drive of this many minutes covers, by the labelled estimate. */
export const awayForDrive = (min: number) => ((min / 60) * DRIVE_KMH * 1000) / DRIVE_DETOUR;
/** The labelled drive estimate, minutes, for a straight line of this many metres. */
export const driveMinutes = (awayM: number) => Math.round(((awayM * DRIVE_DETOUR) / 1000 / DRIVE_KMH) * 60);

export function resolve(intent: AskIntent, now: Date): Resolved {
  const startAt = resolveStart(intent.start, now);
  // A request that names no time is not held to sunset unless it says so; a named late start is.
  const finishBySunset = intent.backBeforeSunset || (intent.start !== null && startAt.getHours() >= LATE_START_HOUR);
  const limits = [intent.maxAwayM, intent.maxDriveMin === null ? null : awayForDrive(intent.maxDriveMin)].filter((v): v is number => v !== null);
  return { startAt, finishBySunset, maxAwayM: limits.length ? Math.min(...limits) : null };
}

/**
 * Hours a hike may take if it starts at `startAt`, after a drive of `driveMin`, and is back
 * `SUNSET_MARGIN_MIN` before sunset at (lat, lon). Null where the sun does not set; zero or less
 * means no hike fits.
 */
export function hoursBeforeSunset(startAt: Date, lat: number, lon: number, driveMin: number): number | null {
  const { sunset } = sunTimes(startAt, lat, lon);
  if (!sunset) return null;
  const minutes = (sunset.getTime() - startAt.getTime()) / 60_000 - driveMin - SUNSET_MARGIN_MIN;
  return minutes / 60;
}
