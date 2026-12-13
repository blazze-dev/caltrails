// The page's handle on your hikes in the native plugin (job 2.12; Kotlin in
// native/switchback-recorder/.../TrackLibrary.kt). Tracks and their meta files, the trash,
// routes to follow, GPX in and out, and one user-data document for lists and settings.
//
// The plugin is the same "Recorder" plugin that records; registerPlugin returns the one proxy
// however many modules ask for it (Capacitor warns on a second registration, harmlessly).
// Read a track's fixes with readTrackText() and parse them with stats.ts parseTrack().
import { Capacitor, registerPlugin } from "@capacitor/core";

/** A track's meta file plus what the track file says. Times are epoch ms. */
export type TrackSummary = {
  hikeId: string;
  /** "recorded" by the recorder, or "import" from a GPX or KML file. */
  source: "recorded" | "import";
  title: string | null;
  notes: string | null;
  trimStart: number | null;
  trimEnd: number | null;
  startedAt: number;
  stoppedAt?: number | null;
  fixes: number;
  bytes: number;
  recording: boolean;
  intervalMs?: number;
  barometer?: string | null;
  device?: string;
  importFile?: string;
  importFormat?: "gpx" | "kml";
  importedAt?: number;
  editedAt?: number;
  /** Phase 3: the activity recorded, the last route followed, and a debug replay's source. */
  activity?: "hike" | "walk" | "run" | "bike" | "ride";
  route?: { kind: "hike" | "route" | "wayback"; ref: string | null; name: string; lengthM: number } | null;
  replay?: Record<string, unknown> | null;
};

export type TrashEntry = TrackSummary & { deletedAt: number; purgeAt: number };

export type ImportResult = {
  file: string;
  /** "restored": a copy of this file was in the trash and came back instead of a second copy. */
  status: "imported" | "restored" | "duplicate" | "error";
  kind?: "track" | "route";
  /** The new (or, for a duplicate, the existing) hikeId or routeId. */
  id?: string;
  hikeId?: string;
  routeId?: string;
  format?: "gpx" | "kml";
  name?: string;
  points?: number;
  message?: string;
};

export type RouteSummary = {
  routeId: string;
  name: string;
  importFile: string;
  importFormat: "gpx" | "kml";
  importedAt: number;
  points: number;
  lengthM: number;
};

export type RouteFeature = {
  type: "Feature";
  properties: RouteSummary;
  geometry: { type: "LineString"; coordinates: Array<[number, number] | [number, number, number]> };
};

/** `schema` is the document's format (1). `unreadable` is set when a saved document exists but cannot be read: saving is refused until it is dealt with. */
export type UserDataDoc<T = Record<string, unknown>> = { data: T; revision: number; savedAt: number | null; schema?: number; unreadable?: boolean };

export type TrackInfo = {
  title?: string | null;
  notes?: string | null;
  trimStart?: number | null;
  trimEnd?: number | null;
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

export interface TrackLibraryPlugin {
  listTracks(): Promise<{ tracks: TrackSummary[]; trash: TrashEntry[] }>;
  /** Into tracks/.trash/ for 30 days. Refused (BUSY) for the hike being recorded. */
  deleteTrack(options: { hikeId: string }): Promise<{ hikeId: string; deletedAt: number; purgeAt: number }>;
  restoreTrack(options: { hikeId: string }): Promise<TrackSummary>;
  /** A field passed as null is cleared; one left out is kept. Refused (BUSY) while recording it. */
  setTrackInfo(options: { hikeId: string } & TrackInfo): Promise<TrackSummary>;
  /**
   * Opens the document picker for GPX and KML, many files at once. A piece whose points all
   * have times becomes a track, anything else a route; `asRoute` makes every piece a route.
   */
  importTrack(options?: { asRoute?: boolean }): Promise<{ cancelled: boolean; results: ImportResult[] }>;
  listRoutes(): Promise<{ routes: RouteSummary[] }>;
  readRoute(options: { routeId: string }): Promise<RouteFeature>;
  deleteRoute(options: { routeId: string }): Promise<{ routeId: string }>;
  /** Phase 4: text such as a recap link through Android's share sheet (ACTION_SEND, text/plain, a chooser). */
  shareText(options: { text: string; title?: string }): Promise<{ shared: boolean }>;
  getUserData<T = Record<string, unknown>>(): Promise<UserDataDoc<T>>;
  /** Replaces the whole document. With expectRevision, refused (CONFLICT) if it moved on. */
  setUserData<T = Record<string, unknown>>(options: { data: T; expectRevision?: number }): Promise<UserDataDoc<T>>;
  readSince(options: { byteOffset: number; hikeId?: string }): Promise<ReadResult>;
  /** Phase 3 (recorder.ts Mark): a track's waypoints and photos. */
  removeWaypoint(options: { hikeId: string; t: number }): Promise<{ removed: boolean }>;
  readMarks(options: { hikeId: string }): Promise<{ marks: Array<{ kind: "waypoint" | "photo"; t: number; lat: number; lon: number; acc: number | null; alt: number | null; name: string; file?: string }> }>;
}

/**
 * The native plugin, or the stand-in a headless gate installs as globalThis.__sbRecorderStandIn
 * before the page loads (the same hook lane A's recorder.ts and lists use).
 */
const standIn = (globalThis as { __sbRecorderStandIn?: TrackLibraryPlugin }).__sbRecorderStandIn;
export const Library: TrackLibraryPlugin = standIn ?? registerPlugin<TrackLibraryPlugin>("Recorder");

/** True on the phone, or in a gate with a stand-in. */
export const libraryAvailable = (): boolean => Boolean(standIn) || Capacitor.isPluginAvailable("Recorder");

/** Every complete line of a track file, read 1 MiB at a time through readSince. */
export async function readTrackText(hikeId: string): Promise<string> {
  let offset = 0;
  let text = "";
  for (;;) {
    const r = await Library.readSince({ byteOffset: offset, hikeId });
    text += r.text;
    if (!r.more || r.nextOffset === offset) return text;
    offset = r.nextOffset;
  }
}
