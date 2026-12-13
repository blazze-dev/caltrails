// Your lists, completed hikes and settings: one document in the plugin's user data (job 2.12),
// shared by the trail page (2.10), lists (2.11), the You tab (2.13) and settings (2.14).
// Shape agreed between lanes A and Y on 2026-11-28:
//   lists:     [{ id, name, hikes: [{ id, name, addedAt }] }], "saved", "favorites", "planned" always first
//   recent:    [{ id, name, viewedAt }], newest first (Recently viewed)
//   completed: [{ hikeId, name, date: "YYYY-MM-DD", trackId: string | null, addedAt }]
//   settings:  { ... } (job 2.14)
// Every write keeps the keys it does not touch and retries when another screen saved first.
import type { TrackLibraryPlugin, UserDataDoc } from "./library";

export type SavedHike = { id: string; name: string; addedAt: number };
export type HikeList = { id: string; name: string; hikes: SavedHike[] };
export type CompletedHike = { hikeId: string; name: string; date: string; trackId: string | null; addedAt: number };
export type UserData = {
  lists?: HikeList[];
  completed?: CompletedHike[];
  settings?: Record<string, unknown>;
  [key: string]: unknown;
};

type Store = Pick<TrackLibraryPlugin, "getUserData" | "setUserData">;

/**
 * Reads the document, applies `change` to a copy, and saves it against the revision it read.
 * On CONFLICT (someone saved in between) it reads again and reapplies, up to `tries` times.
 * `change` returns false to save nothing.
 */
export async function updateUserData(store: Store, change: (data: UserData) => boolean | void, tries = 5): Promise<UserDataDoc<UserData>> {
  for (let attempt = 1; ; attempt++) {
    const doc = await store.getUserData<UserData>();
    // Saving an empty stand-in over a document that could not be read would erase every list.
    if (doc.unreadable) throw Object.assign(new Error("Your saved lists could not be read; nothing was changed"), { code: "UNREADABLE" });
    const data = structuredClone(doc.data ?? {}) as UserData;
    if (change(data) === false) return doc;
    try {
      return await store.setUserData<UserData>({ data, expectRevision: doc.revision });
    } catch (err) {
      if ((err as { code?: string })?.code !== "CONFLICT" || attempt >= tries) throw err;
    }
  }
}

/** Local calendar date of an epoch ms time, "YYYY-MM-DD". */
export function localDate(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Adds a completed hike from a recorded track that matched it ("You did"), once per track.
 * Returns true when it added one.
 */
export async function markCompletedFromTrack(store: Store, entry: { hikeId: string; name: string; trackId: string; startedAt: number }): Promise<boolean> {
  let added = false;
  await updateUserData(store, (data) => {
    const list = Array.isArray(data.completed) ? data.completed : [];
    if (list.some((c) => c.trackId === entry.trackId)) return false;
    list.push({ hikeId: entry.hikeId, name: entry.name, date: localDate(entry.startedAt), trackId: entry.trackId, addedAt: Date.now() });
    data.completed = list;
    added = true;
  });
  return added;
}
