// Settings (job 2.14): units, theme and the map's layers, stored under the `settings` key of the
// user-data document (shared/userdata.ts) and mirrored in localStorage, so the first frame of the
// next start is already in the right units and theme before the plugin has answered.
//
//   settings: { units: "imperial" | "metric", theme: "system" | "light" | "dark" | <theme id>,
//               map: { base: "trail", contours: boolean, hillshade: boolean },
//               voice: boolean, voiceRev: 1,
//               ai: { ask: boolean, voice: boolean, nano: boolean } }
//
// `voice` (Phase 3) turns the recorder's spoken cues on or off ("Spoken updates" on screen). Off
// by default; off silences all speech, and the off-route vibration stays. `voiceRev` marks a
// choice made since that rule: a `voice` stored without it reads as off, once, and the next save
// writes the marker, so whatever is chosen afterwards is kept.
//
// `ai` is Ask CalTrails (ask/): the master switch, spoken requests, and the phone's built-in
// model. All default on; off for `ask` means the ask code is never loaded.
//
// Only "trail" exists as a base map today; satellite and USGS topo arrive in Phase 7.
import { isTheme, setTheme, type Theme } from "./theme";
import { setUnits, type Units } from "./units";
import { updateUserData, type UserData } from "./userdata";
import type { TrackLibraryPlugin } from "./library";

export type MapSettings = { base: "trail"; contours: boolean; hillshade: boolean };
export type AiSettings = { ask: boolean; voice: boolean; nano: boolean };
export type Settings = { units: Units; theme: Theme; map: MapSettings; voice: boolean; voiceRev: 1; ai: AiSettings };

export const DEFAULT_SETTINGS: Settings = { units: "imperial", theme: "system", map: { base: "trail", contours: true, hillshade: true }, voice: false, voiceRev: 1, ai: { ask: true, voice: true, nano: true } };
export const MIRROR_KEY = "sb.settings.v1";

type Store = Pick<TrackLibraryPlugin, "getUserData" | "setUserData">;

let current: Settings = structuredClone(DEFAULT_SETTINGS);
const listeners = new Set<(s: Settings) => void>();

/** Settings from anything stored, with every unknown or missing value at its default. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const m = (r.map && typeof r.map === "object" ? r.map : {}) as Record<string, unknown>;
  const a = (r.ai && typeof r.ai === "object" ? r.ai : {}) as Record<string, unknown>;
  return {
    units: r.units === "metric" ? "metric" : "imperial",
    // A named theme's id from themes.json (job T); a value the app does not know reads as system.
    theme: isTheme(r.theme) ? r.theme : "system",
    map: {
      base: "trail",
      contours: typeof m.contours === "boolean" ? m.contours : true,
      hillshade: typeof m.hillshade === "boolean" ? m.hillshade : true,
    },
    voice: r.voiceRev === 1 && r.voice === true,
    voiceRev: 1,
    ai: {
      ask: typeof a.ask === "boolean" ? a.ask : true,
      voice: typeof a.voice === "boolean" ? a.voice : true,
      nano: typeof a.nano === "boolean" ? a.nano : true,
    },
  };
}

export function getSettings(): Settings {
  return structuredClone(current);
}

/** Calls `fn` after any setting changes. Units and theme have their own listeners too. */
export function onSettingsChange(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function mirror(s: Settings) {
  try {
    localStorage.setItem(MIRROR_KEY, JSON.stringify(s));
  } catch {
    /* the mirror is a convenience; the user data is the record */
  }
}

/** Makes `s` the settings everywhere, now. */
export function applySettings(next: Settings): void {
  const s = normalizeSettings(next);
  const changed = JSON.stringify(s) !== JSON.stringify(current);
  current = s;
  setUnits(s.units);
  setTheme(s.theme);
  // One screen's listener failing never stops the others, or the save that follows.
  if (changed)
    for (const fn of listeners) {
      try {
        fn(getSettings());
      } catch (err) {
        console.log(`SB_SETTINGS_LISTENER_ERROR ${JSON.stringify({ error: String(err) })}`);
      }
    }
}

/** Applies the mirrored settings synchronously, before anything is drawn. */
export function bootFromMirror(): "mirror" | "defaults" {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(MIRROR_KEY);
  } catch {
    /* no storage: defaults */
  }
  if (!raw) {
    applySettings(DEFAULT_SETTINGS);
    return "defaults";
  }
  try {
    applySettings(normalizeSettings(JSON.parse(raw)));
    return "mirror";
  } catch {
    applySettings(DEFAULT_SETTINGS);
    return "defaults";
  }
}

/** Reads the settings from the user data, applies them and refreshes the mirror. */
export async function loadSettings(store: Store): Promise<Settings> {
  const doc = await store.getUserData<UserData>();
  const s = normalizeSettings(doc.data?.settings);
  applySettings(s);
  mirror(s);
  return getSettings();
}

/**
 * Changes some settings: applied at once, then saved under `settings` (every other key kept,
 * retried if another screen saved first). On a failed save the change is undone and the error
 * thrown.
 */
export async function saveSettings(store: Store, patch: Partial<Omit<Settings, "map" | "ai">> & { map?: Partial<MapSettings>; ai?: Partial<AiSettings> }): Promise<Settings> {
  const before = getSettings();
  const next = normalizeSettings({ ...before, ...patch, map: { ...before.map, ...(patch.map ?? {}) }, ai: { ...before.ai, ...(patch.ai ?? {}) } });
  applySettings(next);
  try {
    await updateUserData(store, (data) => {
      data.settings = { ...(data.settings ?? {}), ...next };
    });
    mirror(next);
    return getSettings();
  } catch (err) {
    applySettings(before);
    throw err;
  }
}

/** Layer ids each map setting shows or hides, in app/style/style.ts and the You tab's maps. */
// Trip Report's elevation bands (job T) are its terrain shading, so Hill shading hides them too.
export const MAP_LAYER_IDS = { contours: ["contour", "contour-label"], hillshade: ["hillshade", "elevation-bands"] } as const;

/** Shows or hides contour and hillshade layers on a map to match the settings. */
export function applyMapLayers(map: { getLayer(id: string): unknown; setLayoutProperty(id: string, name: string, value: unknown): void }, s: Settings = current): void {
  for (const [key, ids] of Object.entries(MAP_LAYER_IDS) as Array<[keyof typeof MAP_LAYER_IDS, readonly string[]]>)
    for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", s.map[key] ? "visible" : "none");
}

// Headless gates (app/test/looks.mjs) switch the look without saving, on the app and on the You
// tab's own harness alike: window.__sbSetLook("pencil"), or "system" to follow the phone again.
if (typeof window !== "undefined")
  (window as unknown as { __sbSetLook?: (theme: string) => void }).__sbSetLook = (theme: string) => applySettings({ ...getSettings(), theme: theme as Theme });
