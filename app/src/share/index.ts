// Share a hike as a recap link (Phase 4, recap/FORMAT.md). The phone builds every file of the
// recap here: hike.json from the hike page's own stats, photos resized to 1,600 px, the map tiles
// around the track cut from the region pack, and og.png drawn by the app's own map. Then it
// uploads them to the Worker under r/<id>/, `done` last, so a half-finished upload never serves.
//
// The You tab calls buildRecap, then uploadRecap, and keeps the ShareRecord in the user data.
// Nothing here reads the network except uploadRecap and deleteRecap.
import type { PMTiles } from "pmtiles";
import type { Mark } from "../recorder";
import type { TrackStats, TrackSummary, Units } from "../shared";
import {
  LIMITS,
  PHOTO_LONG_SIDE,
  PHOTO_QUALITY,
  buildHikeJson,
  fileRule,
  marksInside,
  newRecapId,
  pickPhotos,
  planTiles,
  recapUrl,
  type Activity,
  type HikeJson,
} from "./format";
import { renderOg } from "./og";

export { newRecapId, recapUrl };
export { TILE_BOX_MAX, TILE_HARD_MAX, TooLargeError } from "./format";
export type { HikeJson };

export type ShareConfig = { endpoint: string; secret: string };
export type ShareRecord = { id: string; url: string; sharedAt: number; trimStart: number | null; trimEnd: number | null; bytes: number; files: number };
export type ShareStep = "track" | "photos" | "tiles" | "preview" | "upload";
export type ShareProgress = { step: ShareStep; done: number; total: number };
export type RecapInput = {
  summary: TrackSummary;
  /** The hike page's stats, inside the trim, with terrain (you/data.ts trackStats). */
  stats: TrackStats;
  marks: Mark[];
  title: string;
  archives: { base: PMTiles; terrain: PMTiles };
  units: Units;
  match: { id: string; name: string; park: string | null } | null;
  /** A photo's JPEG by the Mark's `file`. */
  readPhoto(file: string): Promise<Blob>;
};

type Progress = ((p: ShareProgress) => void) | undefined;

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Share stopped.", "AbortError");
}

/**
 * Runs `fn` over `items`, `limit` at a time, in order of start. The first failure stops every
 * worker from starting another item, and rejects with that failure.
 */
async function pool<T>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      checkAbort(signal);
      const i = next++;
      try {
        await fn(items[i], i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** A JPEG no longer than PHOTO_LONG_SIDE on its long side, turned upright, without its EXIF. */
async function resizePhoto(blob: Blob): Promise<{ blob: Blob; w: number; h: number }> {
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const scale = Math.min(1, PHOTO_LONG_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context for photos");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  let quality = PHOTO_QUALITY;
  let out = await canvas.convertToBlob({ type: "image/jpeg", quality });
  while (out.size > LIMITS.photo && quality > 0.4) {
    quality -= 0.15;
    out = await canvas.convertToBlob({ type: "image/jpeg", quality });
  }
  return { blob: out, w, h };
}

/**
 * Every file of the recap: hike.json, og.png, photos/<n>.jpg, base/... and terrain/... tiles.
 * Throws when the hike has fewer than two good fixes inside the trim.
 */
export async function buildRecap(input: RecapInput, id: string, onProgress?: Progress, signal?: AbortSignal): Promise<Map<string, Blob>> {
  const { stats } = input;
  const files = new Map<string, Blob>();
  const step = (s: ShareStep, done: number, total: number) => onProgress?.({ step: s, done, total });

  // Track: the trimmed series, its bounds and the marks inside the trim.
  step("track", 0, 1);
  if (!stats.bounds || stats.series.length < 2 || stats.firstT == null) throw new Error("This hike has too few points to share.");
  const inside = marksInside(input.marks, stats);
  const photoMarks = pickPhotos(inside.filter((m) => m.kind === "photo" && m.file));
  const waypoints = inside.filter((m) => m.kind === "waypoint");
  // The tiles to carry: the box for a small hike, the corridor along a long one, refused past the cap.
  const plan = planTiles(stats.series, stats.bounds);
  // A first pass for the time zone; the final hike.json is written once the counts are known.
  const draft = buildHikeJson({
    id,
    sharedAt: Date.now(),
    title: input.title,
    activity: (input.summary.activity ?? "hike") as Activity,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: typeof navigator !== "undefined" ? navigator.language : undefined,
    units: input.units,
    match: input.match,
    stats,
    photos: [],
    waypoints,
    tiles: { base: 0, terrain: 0, area: plan.area },
  });
  step("track", 1, 1);

  // Photos: resized, numbered from 1 in time order. One that cannot be read is left out.
  const photos: Array<{ name: string; t: number; lon: number; lat: number; w: number; h: number }> = [];
  step("photos", 0, photoMarks.length);
  for (const [i, m] of photoMarks.entries()) {
    checkAbort(signal);
    try {
      const { blob, w, h } = await resizePhoto(await input.readPhoto(m.file!));
      photos.push({ name: m.name, t: m.t, lon: m.lon, lat: m.lat, w, h });
      files.set(`photos/${photos.length}.jpg`, blob);
    } catch (err) {
      log("SHARE_PHOTO_SKIPPED", { name: m.name, error: String(err) });
    }
    step("photos", i + 1, photoMarks.length);
  }

  // Tiles, read decompressed from the pack.
  const jobs = [
    ...plan.base.map((p) => ({ p, archive: input.archives.base })),
    ...plan.terrain.map((p) => ({ p, archive: input.archives.terrain })),
  ];
  let done = 0;
  const counts = { base: 0, terrain: 0 };
  step("tiles", 0, jobs.length);
  await pool(
    jobs,
    8,
    async ({ p, archive }) => {
      const [, z, x, y] = /^\w+\/(\d+)\/(\d+)\/(\d+)\./.exec(p)!.map(Number);
      const res = await archive.getZxy(z, x, y, signal);
      const bytes = res?.data?.byteLength ?? 0;
      if (bytes > 0 && bytes <= LIMITS.tile) {
        files.set(p, new Blob([res!.data], { type: fileRule(p)!.type }));
        counts[p.startsWith("base/") ? "base" : "terrain"]++;
      }
      step("tiles", ++done, jobs.length);
    },
    signal,
  );

  const hike = buildHikeJson({
    id,
    sharedAt: Date.now(),
    title: input.title,
    activity: (input.summary.activity ?? "hike") as Activity,
    timeZone: draft.timeZone,
    locale: draft.locale,
    units: input.units,
    match: input.match,
    stats,
    photos,
    waypoints,
    tiles: { ...counts, area: plan.area },
  });

  // Preview: the app's own light map of the hike, drawn on the phone.
  step("preview", 0, 1);
  checkAbort(signal);
  files.set("og.png", await renderOg(hike, files, signal));
  step("preview", 1, 1);

  const json = new Blob([JSON.stringify(hike)], { type: "application/json" });
  if (json.size > LIMITS.hike) throw new Error("This hike is too long to share as one recap.");
  files.set("hike.json", json);
  return files;
}

class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Sleeps `ms`, or stops at once when the signal is (or becomes) aborted. */
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** One request with retries on network errors, 5xx and 429. 4xx otherwise fails at once. */
async function send(url: string, init: RequestInit, signal?: AbortSignal, attempts = 4): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    checkAbort(signal);
    try {
      const res = await fetch(url, { ...init, signal });
      if (res.ok || (res.status < 500 && res.status !== 429 && res.status !== 408)) return res;
      if (attempt >= attempts) return res;
    } catch (err) {
      if (signal?.aborted || attempt >= attempts) throw err;
    }
    await wait(500 * 2 ** (attempt - 1), signal);
  }
}

const auth = (config: ShareConfig) => ({ Authorization: `Bearer ${config.secret}` });
const apiBase = (config: ShareConfig, id: string) => `${config.endpoint.replace(/\/+$/, "")}/api/r/${id}`;

function failText(status: number): string {
  if (status === 401) return "The share secret on this phone does not match the server's.";
  if (status === 400) return "The server refused a file of this recap.";
  return `The server answered ${status}.`;
}

/**
 * PUTs every file, 4 at a time with retries, then `done`. Returns the link and what was sent.
 * The first failure (or the caller's abort) stops every other request, no progress is reported
 * after it, and the files already sent are deleted again, so nothing is left behind under the id.
 */
export async function uploadRecap(
  files: Map<string, Blob>,
  id: string,
  config: ShareConfig,
  onProgress?: Progress,
  signal?: AbortSignal,
): Promise<{ url: string; bytes: number; files: number }> {
  const inner = new AbortController();
  const onOuter = () => inner.abort(signal!.reason);
  if (signal?.aborted) inner.abort(signal.reason);
  else signal?.addEventListener("abort", onOuter, { once: true });
  let stopped = false;
  const report: Progress = (p) => {
    if (!stopped) onProgress?.(p);
  };
  try {
    return await uploadAll(files, id, config, report, inner.signal);
  } catch (err) {
    stopped = true;
    inner.abort(err);
    // Best effort: a recap that never got its `done` is removed rather than left orphaned.
    await deleteRecap(id, config).catch(() => undefined);
    throw err;
  } finally {
    signal?.removeEventListener("abort", onOuter);
  }
}

async function uploadAll(files: Map<string, Blob>, id: string, config: ShareConfig, onProgress: Progress, signal: AbortSignal): Promise<{ url: string; bytes: number; files: number }> {
  const base = apiBase(config, id);
  // hike.json and og.png go after the tiles and photos they describe; `done` after everything.
  const rank = (p: string) => (p === "hike.json" ? 2 : p === "og.png" ? 1 : 0);
  const order = [...files.keys()].filter((p) => p !== "done").sort((a, b) => rank(a) - rank(b));
  for (const p of order) if (!fileRule(p)) throw new Error(`Not a recap file: ${p}`);
  const total = order.length + 1;
  let done = 0;
  let bytes = 0;
  onProgress?.({ step: "upload", done, total });
  const put = async (p: string, body: Blob) => {
    const res = await send(`${base}/${p}`, { method: "PUT", headers: { ...auth(config), "Content-Type": fileRule(p)!.type }, body }, signal);
    if (!res.ok) throw new UploadError(failText(res.status), res.status);
    bytes += body.size;
    onProgress?.({ step: "upload", done: ++done, total });
  };
  const early = order.filter((p) => rank(p) === 0);
  await pool(early, 4, (p) => put(p, files.get(p)!), signal);
  for (const p of order.filter((q) => rank(q) > 0)) await put(p, files.get(p)!);
  await put("done", new Blob([]));
  return { url: recapUrl(config.endpoint, id), bytes, files: total };
}

/** Removes every file of a recap. A recap already gone counts as removed. */
export async function deleteRecap(id: string, config: ShareConfig): Promise<void> {
  const res = await send(apiBase(config, id), { method: "DELETE", headers: auth(config) });
  if (!res.ok && res.status !== 404) throw new UploadError(failText(res.status), res.status);
}
