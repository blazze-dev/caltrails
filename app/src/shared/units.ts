// Units and number formatting for every screen. Every distance, height, time, pace, speed and
// temperature on screen goes through this file, so a number reads the same on the Record tab, a
// trail page and the You tab, and switching units (job 2.14) changes all of them at once.
//
// Values are always held in SI (metres, seconds, degrees Celsius) and converted only here.
// Value and unit are joined with a no-break space, so "9.8 mi" never wraps between them.

export type Units = "imperial" | "metric";

/** Miles and feet unless the owner picks kilometres and metres (job 2.14). */
export const DEFAULT_UNITS: Units = "imperial";
export const M_PER_MI = 1609.344;
export const M_PER_FT = 0.3048;
export const NBSP = " ";

let current: Units = DEFAULT_UNITS;
const listeners = new Set<(units: Units) => void>();

export function getUnits(): Units {
  return current;
}

/** Sets the units for every screen and tells each listener. Persisting it is job 2.14's work. */
export function setUnits(units: Units): void {
  if (units !== "imperial" && units !== "metric") throw new Error(`unknown units: ${String(units)}`);
  if (units === current) return;
  current = units;
  for (const fn of listeners) fn(units);
}

/** Calls `fn` whenever the units change. Returns a function that stops listening. */
export function onUnitsChange(fn: (units: Units) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** A number and its unit, for screens that set the two in different type. */
export type Parts = { value: string; unit: string };

/**
 * Headless gates set globalThis.__sbUnitsTrace to a Set before the page loads; every number with
 * a unit made here is added as "value|unit", so a gate can prove each one on screen came from here.
 */
function rec(p: Parts): Parts {
  (globalThis as { __sbUnitsTrace?: Set<string> }).__sbUnitsTrace?.add(`${p.value}|${p.unit}`);
  return p;
}

export function joinParts(p: Parts): string {
  return p.unit ? `${p.value}${NBSP}${p.unit}` : p.value;
}

const formatters = new Map<number, Intl.NumberFormat>();
/** en-US grouping ("1,234"), exactly `digits` decimals. */
export function formatNumber(n: number, digits = 0): string {
  let f = formatters.get(digits);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    formatters.set(digits, f);
  }
  // -0 would print as "-0".
  const out = f.format(n);
  return /^-0(\.0+)?$/.test(out) ? out.slice(1) : out;
}

/** Decimals for a long distance: 2 under 1, 1 under 100, none from 100 up. */
function longDigits(n: number): number {
  const a = Math.abs(n);
  if (Math.round(a * 100) / 100 < 1) return 2;
  if (Math.round(a * 10) / 10 < 100) return 1;
  return 0;
}

/** `small`: feet or metres under 0.1 mi or 100 m. `digits`: decimals for miles or kilometres, set once per list. */
export type DistanceOpts = { small?: boolean; digits?: number };

/**
 * Decimals for a list of distances: the most any row needs, so every row in the column has the
 * same count (0.40 mi and 12.30 mi together, never 0.4 beside 12.30).
 */
export function distanceDigits(metres: Iterable<number>, units: Units = current): number {
  let most = 0;
  for (const m of metres) {
    if (!Number.isFinite(m)) continue;
    most = Math.max(most, longDigits(units === "imperial" ? m / M_PER_MI : m / 1000));
  }
  return most;
}

/**
 * A distance in miles or kilometres. With `small`, distances under 0.1 mi (or 100 m) read in feet
 * (or metres), for things close by such as the next junction.
 */
export function distanceParts(m: number, units: Units = current, opts: DistanceOpts = {}): Parts {
  return rec(distancePartsRaw(m, units, opts));
}

function distancePartsRaw(m: number, units: Units, opts: DistanceOpts): Parts {
  if (!Number.isFinite(m)) return { value: "0", unit: units === "imperial" ? "mi" : "km" };
  if (units === "imperial") {
    const mi = m / M_PER_MI;
    if (opts.small && Math.abs(mi) < 0.1) return { value: formatNumber(Math.round(m / M_PER_FT / 10) * 10), unit: "ft" };
    return { value: formatNumber(mi, opts.digits ?? longDigits(mi)), unit: "mi" };
  }
  const km = m / 1000;
  if (opts.small && Math.abs(m) < 100) return { value: formatNumber(Math.round(m / 5) * 5), unit: "m" };
  return { value: formatNumber(km, opts.digits ?? longDigits(km)), unit: "km" };
}

export function formatDistance(m: number, units: Units = current, opts: DistanceOpts = {}): string {
  return joinParts(distanceParts(m, units, opts));
}

/** A height or a climb, whole feet or whole metres. */
export function elevationParts(m: number, units: Units = current): Parts {
  if (!Number.isFinite(m)) return rec({ value: "0", unit: units === "imperial" ? "ft" : "m" });
  return rec(units === "imperial" ? { value: formatNumber(Math.round(m / M_PER_FT)), unit: "ft" } : { value: formatNumber(Math.round(m)), unit: "m" });
}

export function formatElevation(m: number, units: Units = current): string {
  return joinParts(elevationParts(m, units));
}

/**
 * A length of time. "short" reads "2 h 30 min", "45 min" or "3 h", rounded to the minute, for
 * estimates and totals. "clock" reads "1:56:24" or "12:05", for a running recording.
 */
export function formatDuration(seconds: number, style: "short" | "clock" = "short"): string {
  const s = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  if (style === "clock") {
    const whole = Math.floor(s);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const sec = whole % 60;
    const mm = h ? String(m).padStart(2, "0") : String(m);
    return `${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
  }
  const minutes = Math.round(s / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}${NBSP}min`;
  return m ? `${h}${NBSP}h ${m}${NBSP}min` : `${h}${NBSP}h`;
}

/** Pace as minutes and seconds per mile or kilometre. Null when there is no pace to show. */
export function paceParts(secondsPerMetre: number | null, units: Units = current): Parts | null {
  if (secondsPerMetre == null || !Number.isFinite(secondsPerMetre) || secondsPerMetre <= 0) return null;
  const perUnit = Math.round(secondsPerMetre * (units === "imperial" ? M_PER_MI : 1000));
  if (perUnit >= 100 * 60) return null; // slower than 99:59 is standing still, not a pace
  const m = Math.floor(perUnit / 60);
  const s = perUnit % 60;
  return rec({ value: `${m}:${String(s).padStart(2, "0")}`, unit: units === "imperial" ? "/mi" : "/km" });
}

export function formatPace(secondsPerMetre: number | null, units: Units = current): string | null {
  const p = paceParts(secondsPerMetre, units);
  return p ? `${p.value}${p.unit}` : null;
}

/** A speed, such as wind, in miles or kilometres per hour, whole numbers. */
export function speedParts(metresPerSecond: number, units: Units = current): Parts {
  const v = Number.isFinite(metresPerSecond) ? metresPerSecond * 3.6 : 0;
  return rec(units === "imperial" ? { value: formatNumber(Math.round(v / 1.609344)), unit: "mph" } : { value: formatNumber(Math.round(v)), unit: "km/h" });
}

export function formatSpeed(metresPerSecond: number, units: Units = current): string {
  return joinParts(speedParts(metresPerSecond, units));
}

export const fahrenheitToCelsius = (f: number): number => ((f - 32) * 5) / 9;

/** A temperature in whole degrees, "64°F" or "18°C". */
export function formatTemperature(celsius: number, units: Units = current): string {
  const v = units === "imperial" ? (celsius * 9) / 5 + 32 : celsius;
  const p = rec({ value: formatNumber(Math.round(v)), unit: `°${units === "imperial" ? "F" : "C"}` });
  return `${p.value}${p.unit}`;
}

/**
 * A whole number already in the units on screen, with its unit: filter ranges such as
 * "Under 3 mi" or "Over 1,000 m" are round numbers in each system, not converted ones.
 */
export function roundParts(n: number, kind: "distance" | "elevation", units: Units = current): Parts {
  const unit = kind === "distance" ? (units === "imperial" ? "mi" : "km") : units === "imperial" ? "ft" : "m";
  return rec({ value: formatNumber(Math.round(n)), unit });
}

/** Length of one split: a mile or a kilometre. */
export function splitLengthM(units: Units = current): number {
  return units === "imperial" ? M_PER_MI : 1000;
}

// ---- clock times ----------------------------------------------------------------------------
// The phone's 24-hour switch comes from the recorder's status (the WebView's Intl cannot see it),
// kept in localStorage so the next start draws times the right way from its first frame. Until
// the phone has said, the language's own habit decides.
const CLOCK_KEY = "sb.clock24";
let clock: Intl.DateTimeFormat | null = null;
const stored = () => {
  try {
    const v = localStorage.getItem(CLOCK_KEY);
    return v === null ? undefined : v === "1";
  } catch {
    return undefined;
  }
};

/** Records the phone's 24-hour setting. Returns true when it changed. */
export function setClock24(on: boolean | undefined): boolean {
  if (on === undefined || on === stored()) return false;
  try {
    localStorage.setItem(CLOCK_KEY, on ? "1" : "0");
  } catch {
    /* private mode: this start only */
  }
  clock = null;
  return true;
}

/** A time of day, "7:14 AM" or "07:14" as the phone shows it. */
export function formatClock(t: number | Date): string {
  if (!clock) {
    const cycle = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle;
    const on = stored() ?? (cycle === "h23" || cycle === "h24");
    clock = new Intl.DateTimeFormat("en-US", { hour: on ? "2-digit" : "numeric", minute: "2-digit", hourCycle: on ? "h23" : "h12" });
  }
  return clock.format(t);
}
