// "Back by 3:40 PM, 95 min before sunset, rain 20%": the one line that answers "can I do this
// now?" (design plan D.6, job 1). X is the time now plus the hike's time. Sunset comes from the sun
// calculation on the phone, so it works offline. Rain is the first forecast period's chance and
// is left out when there is no forecast (offline, not loaded yet) or the service gave no figure.
// A finish on a later day names the day, and says the hike runs past sunset in place of a count.
import { formatClock, formatDuration } from "../shared";
import { sunTimes } from "./sun";

/** Minutes as "45 min", or "2 h 5 min" from two hours up. */
const span = (min: number) => (min < 120 ? `${min} min` : formatDuration(min * 60));

export function backByParts(o: { hours: number | null; lat: number; lon: number; rainChance?: number | null; now?: Date }): string[] {
  if (o.hours === null || !Number.isFinite(o.hours)) return [];
  const now = o.now ?? new Date();
  const back = new Date(now.getTime() + o.hours * 3_600_000);
  // Calendar days apart on the phone's clock; rounded, so a changed clock still counts one day.
  const days = Math.round((new Date(back).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? "" : days === 1 ? " tomorrow" : ` ${back.toLocaleDateString("en-US", { weekday: "long" })}`;
  const parts = [`Back by ${formatClock(back)}${day}`];
  const { sunset } = sunTimes(now, o.lat, o.lon);
  if (days > 0) parts.push("This hike runs past sunset");
  else if (sunset) {
    const min = Math.round((sunset.getTime() - back.getTime()) / 60_000);
    parts.push(min >= 0 ? `${span(min)} before sunset` : `${span(-min)} after sunset`);
  }
  if (typeof o.rainChance === "number") parts.push(`rain ${o.rainChance}%`);
  return parts;
}

/** The line as one sentence, for a screen reader and for tests. */
export const backByText = (o: Parameters<typeof backByParts>[0]): string | null => backByParts(o).join(", ") || null;

/**
 * The line as pieces that each stay whole: a phone wraps between them, never inside one, so no
 * wrapped line is left short.
 */
export function backByHtml(o: Parameters<typeof backByParts>[0], esc: (s: string) => string): string {
  const parts = backByParts(o);
  return parts.map((p) => `<span>${esc(p)}</span>`).join("");
}
