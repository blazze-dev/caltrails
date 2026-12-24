// Your own picture of a hike, for its cover: the newest photo saved while recording a walk that
// was matched to it (match.ts, or a Completed entry that names the track). Only the photo marks
// of those recordings are read, never a track, and each answer is kept until something changes,
// so a list of cards costs one read of the user data and nothing more for most of them.
import { Capacitor } from "@capacitor/core";
import { currentId } from "../explore/search-data";
import { Library } from "../shared/library";
import type { UserData } from "../shared/userdata";

export type OwnPhoto = { url: string; takenAt: number | null };

/** Where data.ts keeps each recording's match. */
export const MATCH_PREFIX = "sb.you.match.";

/** Hike id to the recordings matched to it, built once. */
let index: Promise<Map<string, Set<string>>> | null = null;
/** Each recording's newest photo, or null. */
const photos = new Map<string, Promise<OwnPhoto | null>>();

async function buildIndex(): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const add = (hikeId: string, trackId: string) => {
    const id = currentId(hikeId);
    out.set(id, (out.get(id) ?? new Set()).add(trackId));
  };
  try {
    const doc = await Library.getUserData<UserData>();
    for (const c of doc.data?.completed ?? []) if (c.trackId) add(c.hikeId, c.trackId);
  } catch {
    /* no user data: the matches kept on the page still count */
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(MATCH_PREFIX)) continue;
      const id = (JSON.parse(localStorage.getItem(key) ?? "null") as { match?: { id?: string } | null } | null)?.match?.id;
      if (id) add(id, key.slice(MATCH_PREFIX.length));
    }
  } catch {
    /* no storage */
  }
  return out;
}

async function newestPhoto(trackId: string): Promise<OwnPhoto | null> {
  try {
    const { marks } = await Library.readMarks({ hikeId: trackId });
    const best = marks.filter((m) => m.kind === "photo" && m.file).sort((a, b) => b.t - a.t)[0];
    return best ? { url: Capacitor.convertFileSrc(`file://${best.file}`), takenAt: best.t ?? null } : null;
  } catch {
    return null; // a recording since deleted
  }
}

/** The newest photo you took on this hike, or null. */
export async function ownPhotoFor(hikeId: string): Promise<OwnPhoto | null> {
  const tracks = (await (index ??= buildIndex())).get(currentId(hikeId));
  if (!tracks) return null;
  const found = await Promise.all(
    [...tracks].map((t) => {
      let job = photos.get(t);
      if (!job) photos.set(t, (job = newestPhoto(t)));
      return job;
    }),
  );
  return found.reduce<OwnPhoto | null>((a, b) => (b && (!a || (b.takenAt ?? 0) > (a.takenAt ?? 0)) ? b : a), null);
}

/** Looks again next time: after a recording is saved or deleted, or a match is found. */
export function forgetOwnPhotos(): void {
  index = null;
  photos.clear();
}

if (typeof window !== "undefined") window.addEventListener?.("sb-hike-saved", forgetOwnPhotos);
