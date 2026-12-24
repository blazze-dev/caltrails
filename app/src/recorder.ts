// The bridge to the native recorder plugin (native/switchback-recorder). The track is written by
// the native service; pages only read it. The Record tab (record/record-tab.ts) drives it.
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { Position } from "./shared/position";

export type Fix = {
  hikeId: string;
  t: number;
  lat: number;
  lon: number;
  alt: number | null;
  acc: number | null;
  spd: number | null;
  brg: number | null;
  hPa: number | null;
  /** Fixes in the file after this one was written. */
  fixes: number;
  /** File size in bytes before this one was written. */
  start: number;
  /** File size in bytes after this one was written. */
  bytes: number;
};

export type RecorderStatus = {
  recording: boolean;
  hikeId: string | null;
  startedAt: number | null;
  fixes: number;
  bytes: number;
  writeErrors: number;
  lastFix: Fix | null;
  path: string | null;
  intervalMs: number;
  barometer: string | null;
  /** The phone's 24-hour clock setting; older plugins leave it out. */
  clock24?: boolean;
  /** The phone's battery saver; older plugins leave it out. */
  powerSave?: boolean;
  batteryExempt: boolean;
  location: "precise" | "approximate" | "off";
  backgroundLocation: boolean;
};

export type ReadResult = {
  hikeId: string;
  text: string;
  lines: number;
  fromOffset: number;
  nextOffset: number;
  size: number;
  more: boolean;
};

// ---- Phase 3: the live hike --------------------------------------------------------------------
//
// Contract between the page and the native service (written 2026-11-29 by the overseer; change it
// only through the overseer). Anything that must work with the screen off lives in the Kotlin
// service, because the WebView is suspended then (PLAN.md decision 5): route following, the
// off-route alert (vibration and voice), voice cues and the lock-screen notification. The page
// draws the live screen while it is visible and reads the service's state when it comes back.
//
// Files beside each track, all written by the service or the library, all moved with the track
// into and out of the trash:
//   tracks/<id>.meta.json     gains `activity`, `route` ({ kind, ref, name, lengthM } or null,
//                             the last route set) and, for a debug replay, `replay`.
//   tracks/<id>.route.json    the NavRoute being followed, so a restarted service resumes it.
//   tracks/<id>.marks.jsonl   one Mark per line: waypoints and photos.
//   tracks/<id>.events.jsonl  one NavEvent per line.
//   tracks/photos/<id>/       the photos, <yyyyMMdd-HHmmss>.jpg.
// Track ids never contain a dot, so `<id>.marks.jsonl` is never read as a track.
//
// Rules the service applies (HANDOFF section 6, Phase 3):
//   - Distance, climb and the rest come from the Kotlin port of shared/stats.ts, with terrain read
//     from the pack's terrain file in the app's packs folder (same sampling as shared/terrain.ts),
//     so the lock screen, the live screen and the hike page show the same numbers (decision 9).
//   - Only fixes with accuracy 30 m or better count for following and for distance.
//   - Off route: more than 40 m from the route line for 3 good fixes in a row. Back on route:
//     2 good fixes in a row within 40 m. Each trip vibrates and, with voice on, speaks.
//   - Voice: Android text to speech, offline. Off route, back on route, a turn at a junction
//     about 120 m ahead (not for straight on), each mile or kilometre, and the route's end.

export type Activity = "hike" | "walk" | "run" | "bike" | "ride";
export const ACTIVITIES: readonly Activity[] = ["hike", "walk", "run", "bike", "ride"];

export type Turn = "straight" | "bear-left" | "bear-right" | "left" | "right" | "sharp-left" | "sharp-right";

/** A trail junction on the route: three or more ways meet at a graph vertex the route passes. */
export type Junction = {
  /** Metres along the route line. */
  atM: number;
  lon: number;
  lat: number;
  /** What the route does there, from its bearing in and out (under 25 degrees is straight). */
  turn: Turn;
  /** The trail the route goes on along, from the graph's edge name; null when unnamed. */
  onto: string | null;
  /** Ways that meet there, 3 or more. */
  ways: number;
};

/** A line to follow, built on the page and handed to the service. */
export type NavRoute = {
  /** "hike" from a trail page or nearby hikes, "route" an imported route, "wayback" your own track back to the start. */
  kind: "hike" | "route" | "wayback";
  /** Hike id, route id, or for a way back the hike being recorded. */
  ref: string | null;
  name: string;
  /** Start to finish as [lon, lat]. An out-and-back is given out and back, so the end is the car. */
  line: Array<[number, number]>;
  /** By atM rising. */
  junctions: Junction[];
};

export type RouteInfo = { kind: NavRoute["kind"]; ref: string | null; name: string; lengthM: number };

/** Where the last good fix sits against the route. Null fields before the first good fix. */
export type NavFix = {
  progressM: number | null;
  offM: number | null;
  offRoute: boolean;
  /** Index into the route's junctions of the next one ahead, or null when none is left. */
  next: number | null;
};

export type LiveStats = {
  distanceM: number;
  movingS: number;
  climbM: number;
  descentM: number;
  fixes: number;
  goodFixes: number;
  elevationSource: "barometer+terrain" | "barometer" | "terrain" | "gps" | "none";
};

export type NavState = NavFix & {
  recording: boolean;
  hikeId: string | null;
  route: RouteInfo | null;
  stats: LiveStats | null;
  activity: Activity;
  voice: boolean;
  units: "imperial" | "metric";
};

/** A waypoint or a photo, saved with the time and position of the last fix when it was taken. */
export type Mark = {
  kind: "waypoint" | "photo";
  t: number;
  lat: number;
  lon: number;
  acc: number | null;
  alt: number | null;
  /** "Waypoint 1", "Photo 2": numbered per hike. */
  name: string;
  /** Photos only: absolute path of the JPEG on the phone (show it with Capacitor.convertFileSrc). */
  file?: string;
};

export type NavEvent = {
  t: number;
  type: "route-set" | "route-cleared" | "off-route" | "on-route" | "junction-cue" | "split-cue" | "end-cue" | "spoken" | "activity" | "mark";
  lat?: number;
  lon?: number;
  offM?: number;
  progressM?: number;
  /** The words for a cue; for "spoken", the words the engine finished saying. */
  text?: string;
  /** True when the page was off screen at that moment. */
  pageOff?: boolean;
};

/** Debug builds only: replay a track through the service as if live (HANDOFF section 6). */
export type ReplayOptions = {
  /** The new test hike the replay records into (a fresh id; deleted to the trash afterwards). */
  hikeId: string;
  /** A recorded track to replay, read only and never moved. */
  source?: string;
  /** Or the fixes themselves. */
  fixes?: Array<{ t: number; lat: number; lon: number; alt?: number | null; acc?: number | null; spd?: number | null; brg?: number | null; hPa?: number | null }>;
  /** Wall-clock speed-up; written fix times keep the source's own spacing. */
  speed: number;
  /** A detour at right angles to the left of travel, outM metres out and back, injected atM metres along the source. */
  wrongTurn?: { atM: number; outM: number };
  /** The route to follow: a NavRoute, or "source" for the source's own good fixes as the route. */
  route?: NavRoute | "source" | null;
  activity?: Activity;
  voice?: boolean;
  units?: "imperial" | "metric";
};

interface RecorderPlugin {
  /**
   * The position stream behind shared/position.ts (PositionStream.kt): on the screen only, and
   * quiet while a hike records, when the fix events are the source. None of these prompts
   * except positionAsk.
   */
  positionStart(): Promise<{ state: "ok" | "denied" | "off"; last: Position | null }>;
  positionStop(): Promise<void>;
  positionAsk(): Promise<{ granted: boolean }>;
  addListener(eventName: "position", listener: (p: Position) => void): Promise<PluginListenerHandle>;
  /** Phase 3 options are optional; the route, activity, voice and units start with the recording. */
  start(options: {
    hikeId: string;
    activity?: Activity;
    route?: NavRoute | null;
    voice?: boolean;
    units?: "imperial" | "metric";
  }): Promise<{ hikeId: string; path: string; batteryExempt: boolean }>;
  stop(): Promise<{ hikeId: string; startedAt: number; fixes: number; bytes: number }>;
  status(): Promise<RecorderStatus>;
  readSince(options: { byteOffset: number; hikeId?: string }): Promise<ReadResult>;
  /** Fix events carry `nav` while a recording runs (null without a route). */
  addListener(eventName: "fix", listener: (fix: Fix & { nav?: NavFix | null }) => void): Promise<PluginListenerHandle>;
  /** Fired by the service on off-route, on-route, route-set and route-cleared, while the page is on screen. */
  addListener(eventName: "nav", listener: (event: NavEvent & { state: NavState }) => void): Promise<PluginListenerHandle>;

  /** Follow a route (or stop following with null) during a recording. Rejects NOT_RECORDING. */
  setRoute(options: { route: NavRoute | null }): Promise<NavState>;
  setActivity(options: { activity: Activity }): Promise<NavState>;
  setNavOptions(options: { voice?: boolean; units?: "imperial" | "metric" }): Promise<NavState>;
  /** The service's state now; recording false and nulls when nothing records. */
  navState(): Promise<NavState>;
  /** The full route being followed (after a restart the page has only RouteInfo). */
  routeLine(): Promise<{ route: NavRoute | null }>;
  /** At the last good fix's position. Rejects NOT_RECORDING, or NO_FIX before any fix. */
  addWaypoint(options?: { name?: string }): Promise<Mark>;
  /** Takes one waypoint out by its time (design plan B4): the hike recording, or a saved one. */
  removeWaypoint(options: { hikeId: string; t: number }): Promise<{ removed: boolean }>;
  /**
   * Opens Android's camera through ACTION_IMAGE_CAPTURE (no new library) and saves the photo
   * beside the track with the time and position at the shutter. Debug builds accept
   * `debugJpegBase64` in place of the camera, for the phone gate (it never taps another app).
   */
  takePhoto(options?: { debugJpegBase64?: string }): Promise<{ cancelled: boolean; mark?: Mark }>;
  readMarks(options: { hikeId: string }): Promise<{ marks: Mark[] }>;
  readEvents(options: { hikeId: string }): Promise<{ events: NavEvent[] }>;
  /** The Kotlin stats over a whole track file, with terrain, for the parity check. */
  trackStats(options: { hikeId: string; acceptMissingAccuracy?: boolean }): Promise<LiveStats & { totalS: number; highPointM: number | null }>;
  /** Debug builds only: Kotlin terrain heights at points, for the parity check with the page. */
  terrainAt(options: { points: Array<[number, number]> }): Promise<{ heights: Array<number | null>; file: string | null }>;
  /** Debug builds only; rejects DEBUG_ONLY in a release build, BUSY while recording. */
  replay(options: ReplayOptions): Promise<{ hikeId: string; fixes: number; durationS: number; wrongTurn: { lat: number; lon: number; t: number; atM: number } | null }>;
}

// Headless checks in a desktop browser hand in a stand-in recorder before the page loads
// (app/test/gate-2.8.mjs); on the phone it is always the native plugin.
const standIn = (globalThis as { __sbRecorderStandIn?: RecorderPlugin }).__sbRecorderStandIn;

export const Recorder: RecorderPlugin = standIn ?? registerPlugin<RecorderPlugin>("Recorder");

export const recorderAvailable = () => Boolean(standIn) || Capacitor.isPluginAvailable("Recorder");

/** Local time as YYYYMMDD-HHMMSS, which sorts and is a safe file name. */
export function newHikeId(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

export function errorText(err: unknown): string {
  const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
  if (code === "DENIED") return "CalTrails cannot use your location. Allow it in Android settings, then start again.";
  if (code === "LOCATION_OFF") return "Location is switched off on this phone. Turn it on, then start again.";
  if (code === "BUSY") return "Another hike is already recording. Stop it before you start a new one.";
  return "The recorder did not start. Try again, and restart the app if it keeps failing.";
}
