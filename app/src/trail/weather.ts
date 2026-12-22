// The National Weather Service forecast for a point (api.weather.gov, no key; its terms, read on
// weather.gov on 2026-11-28: "open data, free to use for any purpose", a User-Agent required,
// any string). The WebView's User-Agent is set to the app's name in capacitor.config.ts, and no
// request carries anything about the person. Each forecast is kept on the phone with the time it
// was fetched, so it still shows, with its age, offline; periods that have ended are dropped, and
// forecasts older than a week are removed.

export interface Period {
  name: string;
  /** Epoch ms; a kept period is dropped once it has ended. */
  start: number | null;
  end: number | null;
  isDaytime: boolean;
  tempF: number | null;
  short: string;
  rainChance: number | null;
  wind: string | null;
}
export interface Forecast {
  fetchedAt: number;
  periods: Period[];
}
export type ForecastResult =
  | { state: "fresh"; forecast: Forecast }
  | { state: "cached"; forecast: Forecast; reason: "offline" | "failed" }
  | { state: "offline" }
  | { state: "failed" };

const API = "https://api.weather.gov";
const PREFIX = "sb.forecast.";
const KEEP_MS = 7 * 86_400_000;
const keyFor = (lat: number, lon: number) => `${PREFIX}${lat.toFixed(3)},${lon.toFixed(3)}`;

/** A kept forecast without the periods that have ended; null when none are left. */
function readCache(key: string, now = Date.now()): Forecast | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as Forecast | null;
    if (!v || typeof v.fetchedAt !== "number" || !Array.isArray(v.periods)) return null;
    const periods = v.periods.filter((p) => typeof p.end === "number" && p.end > now);
    return periods.length ? { fetchedAt: v.fetchedAt, periods } : null;
  } catch {
    return null;
  }
}

/** Keeps this forecast and drops every kept forecast older than a week. */
function writeCache(key: string, f: Forecast) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX) || k === key) continue;
      const old = JSON.parse(localStorage.getItem(k) ?? "null") as Forecast | null;
      if (!old || typeof old.fetchedAt !== "number" || f.fetchedAt - old.fetchedAt > KEEP_MS) localStorage.removeItem(k);
    }
    localStorage.setItem(key, JSON.stringify(f));
  } catch {
    /* the forecast still shows this time */
  }
}

async function getJson(url: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { Accept: "application/geo+json" }, signal, cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} from the weather service`);
  return res.json();
}

/** The forecast at a point: fresh when online, else the kept copy with its age, else nothing. */
export async function forecastFor(lat: number, lon: number): Promise<ForecastResult> {
  const key = keyFor(lat, lon);
  const cached = readCache(key);
  if (!navigator.onLine) return cached ? { state: "cached", forecast: cached, reason: "offline" } : { state: "offline" };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12_000);
  try {
    const point = await getJson(`${API}/points/${lat.toFixed(4)},${lon.toFixed(4)}`, ctl.signal);
    const url = (point.properties as { forecast?: unknown } | undefined)?.forecast;
    if (typeof url !== "string" || !url.startsWith(API)) throw new Error("no forecast for this point");
    const body = await getJson(url, ctl.signal);
    const raw = ((body.properties as { periods?: unknown[] } | undefined)?.periods ?? []) as Array<Record<string, unknown>>;
    const time = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);
    const periods: Period[] = raw.slice(0, 14).map((p) => ({
      name: String(p.name ?? ""),
      start: time(p.startTime),
      end: time(p.endTime),
      isDaytime: p.isDaytime === true,
      tempF: typeof p.temperature === "number" ? (p.temperatureUnit === "C" ? (p.temperature * 9) / 5 + 32 : p.temperature) : null,
      short: String(p.shortForecast ?? ""),
      rainChance: typeof (p.probabilityOfPrecipitation as { value?: unknown } | undefined)?.value === "number" ? ((p.probabilityOfPrecipitation as { value: number }).value) : null,
      wind: typeof p.windSpeed === "string" ? `${p.windSpeed}${typeof p.windDirection === "string" ? ` ${p.windDirection}` : ""}` : null,
    }));
    if (!periods.length) throw new Error("empty forecast");
    const forecast = { fetchedAt: Date.now(), periods };
    writeCache(key, forecast);
    return { state: "fresh", forecast };
  } catch {
    return cached ? { state: "cached", forecast: cached, reason: navigator.onLine ? "failed" : "offline" } : navigator.onLine ? { state: "failed" } : { state: "offline" };
  } finally {
    clearTimeout(timer);
  }
}

/** The age past which a kept forecast no longer answers a line that does not show its age. */
const UNDATED_MS = 12 * 3_600_000;

/**
 * The periods for the "Back by" line and Ask CalTrails, which show no age: none when there is no
 * forecast or it was fetched more than 12 hours ago. The trail page's forecast block shows the
 * age, so it reads the forecast itself.
 */
export function recentPeriods(r: ForecastResult | null, now = Date.now()): Period[] {
  if (!r || (r.state !== "fresh" && r.state !== "cached")) return [];
  return now - r.forecast.fetchedAt <= UNDATED_MS ? r.forecast.periods : [];
}

/** Five words always, so the line never ends short: "Forecast updated a moment ago", "Forecast updated 12 minutes ago", "Forecast updated 2 days ago". */
export function ageText(fetchedAt: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - fetchedAt) / 60_000));
  if (min < 1) return "Forecast updated a moment ago";
  if (min < 60) return `Forecast updated ${min} ${min === 1 ? "minute" : "minutes"} ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `Forecast updated ${h} ${h === 1 ? "hour" : "hours"} ago`;
  const d = Math.round(h / 24);
  return `Forecast updated ${d} days ago`;
}
