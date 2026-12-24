// Saved hikes, your own lists and completed hikes, kept in the plugin's one user-data document
// (lane Y's Library, job 2.12). The document is shared with settings (job 2.14), so every write
// reads it, changes only `lists` and `completed`, keeps every other key, and writes it back with
// the revision it read; a write that lost a race reads again and retries.
//
// Shape (proposed for job 2.11, agreed through the overseer):
//   lists:     [{ id, name, hikes: [{ id, name, addedAt }] }], "saved" first and always present
//   completed: [{ hikeId, name, date: "YYYY-MM-DD", trackId: string | null, addedAt }]
//   recent:    [{ id, name, viewedAt }], newest first, at most MAX_RECENT
// Saved, Favorites and Planned are built in: always present in that order, never renamed or deleted.
import { currentId } from "../explore/search-data";
import { Library, type TrackLibraryPlugin, type UserDataDoc } from "../shared";

export type ListEntry = { id: string; name: string; addedAt: number };
export type HikeList = { id: string; name: string; hikes: ListEntry[] };
export type Completed = { hikeId: string; name: string; date: string; trackId: string | null; addedAt: number };
export type Viewed = { id: string; name: string; viewedAt: number };
type Data = Record<string, unknown> & { lists?: HikeList[]; completed?: Completed[]; recent?: Viewed[] };

export const BUILT_IN = [
  { id: "saved", name: "Saved" },
  { id: "favorites", name: "Favorites" },
  { id: "planned", name: "Planned" },
] as const;
export const isBuiltIn = (id: string) => BUILT_IN.some((b) => b.id === id);
export const MAX_RECENT = 30;

// Headless checks in a desktop browser hand in a stand-in for the plugin (app/test/gate-2.10.mjs).
const plugin = (): TrackLibraryPlugin => (globalThis as { __sbRecorderStandIn?: TrackLibraryPlugin }).__sbRecorderStandIn ?? Library;

let current: UserDataDoc<Data> | null = null;
const listeners = new Set<() => void>();

function normalise(data: Data): Required<Pick<Data, "lists" | "completed" | "recent">> & Data {
  const found = Array.isArray(data.lists) ? data.lists.filter((l) => l && typeof l.id === "string" && Array.isArray(l.hikes)) : [];
  const builtIn = BUILT_IN.map((b) => found.find((l) => l.id === b.id) ?? { id: b.id, name: b.name, hikes: [] });
  const lists = [...builtIn, ...found.filter((l) => !isBuiltIn(l.id))];
  const completed = Array.isArray(data.completed) ? data.completed.filter((c) => c && typeof c.hikeId === "string") : [];
  const recent = Array.isArray(data.recent) ? data.recent.filter((r) => r && typeof r.id === "string").slice(0, MAX_RECENT) : [];
  return { ...data, lists, completed, recent };
}

/**
 * Reads the document again. Other screens (the You tab's "You did", settings) write it too, so
 * Lists, Completed and the save sheet call this every time they open, and it runs whenever the
 * app returns to the foreground; listeners hear about any change.
 */
export async function load(): Promise<UserDataDoc<Data>> {
  const before = current ? JSON.stringify(current.data) : null;
  current = await plugin().getUserData<Data>();
  if (before !== null && before !== JSON.stringify(current.data)) for (const fn of listeners) fn();
  return current;
}

if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void load().catch(() => {});
  });

export function onChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function change(edit: (data: ReturnType<typeof normalise>) => void) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const doc = current ?? (await load());
    const data = normalise(structuredClone(doc.data ?? {}));
    edit(data);
    try {
      current = await plugin().setUserData<Data>({ data, expectRevision: doc.revision });
      for (const fn of listeners) fn();
      return;
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
      if (code !== "CONFLICT") throw err;
      current = null; // someone else wrote first: read again
    }
  }
  throw new Error("the user data kept changing underneath");
}

const data = () => normalise(current?.data ?? {});

/** True once the document has been read; until then the lists below are empty. */
export const loaded = () => current !== null;
export const allLists = (): HikeList[] => data().lists;
export const allCompleted = (): Completed[] => data().completed;
export const allRecent = (): Viewed[] => data().recent;
/** A hike merged into another since it was saved is still the same hike. */
const same = (a: string, b: string) => currentId(a) === currentId(b);
export const listById = (id: string) => data().lists.find((l) => l.id === id) ?? null;
/** True when the hike is in any list. */
export const isSaved = (id: string) => data().lists.some((l) => l.hikes.some((h) => same(h.id, id)));
export const inList = (listId: string, hikeId: string) => Boolean(listById(listId)?.hikes.some((h) => same(h.id, hikeId)));
export const completedFor = (id: string) => data().completed.filter((c) => same(c.hikeId, id));

export const MAX_LIST_NAME = 40;
const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, MAX_LIST_NAME);

/** A new list of your own; resolves its id. */
export async function createList(name: string): Promise<string> {
  const id = `l-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const clean = cleanName(name);
  if (!clean) throw new Error("a list needs a name");
  await change((d) => {
    d.lists.push({ id, name: clean, hikes: [] });
  });
  return id;
}

export function renameList(id: string, name: string) {
  const clean = cleanName(name);
  if (!clean || isBuiltIn(id)) return Promise.reject(new Error("that list cannot take this name"));
  return change((d) => {
    const list = d.lists.find((l) => l.id === id);
    if (list) list.name = clean;
  });
}

/** Deletes a list of your own (never a built-in one). The hikes stay in any other list they are in. */
export function deleteList(id: string) {
  if (isBuiltIn(id)) return Promise.reject(new Error("built-in lists cannot be deleted"));
  return change((d) => {
    d.lists = d.lists.filter((l) => l.id !== id);
  });
}

export function setInList(listId: string, hike: { id: string; name: string }, on: boolean) {
  return change((d) => {
    const list = d.lists.find((l) => l.id === listId);
    if (!list) throw new Error("no such list");
    list.hikes = list.hikes.filter((h) => !same(h.id, hike.id));
    if (on) list.hikes.unshift({ id: hike.id, name: hike.name, addedAt: Date.now() });
  });
}

export function setSaved(hike: { id: string; name: string }, saved: boolean) {
  return change((d) => {
    const list = d.lists.find((l) => l.id === "saved")!;
    list.hikes = list.hikes.filter((h) => !same(h.id, hike.id));
    if (saved) list.hikes.unshift({ id: hike.id, name: hike.name, addedAt: Date.now() });
  });
}

export function markDone(hike: { id: string; name: string }, date: string) {
  return change((d) => {
    d.completed.unshift({ hikeId: hike.id, name: hike.name, date, trackId: null, addedAt: Date.now() });
  });
}

/** Takes a hand-marked entry off Completed; resolves what went, for Undo. */
export async function unmarkDone(hikeId: string, date: string): Promise<Completed[]> {
  const gone = (c: Completed) => c.hikeId === hikeId && c.date === date && c.trackId === null;
  let removed: Completed[] = [];
  await change((d) => {
    removed = d.completed.filter(gone);
    d.completed = d.completed.filter((c) => !gone(c));
  });
  return removed;
}

export function restoreDone(entries: Completed[]) {
  return change((d) => {
    const missing = entries.filter((e) => !d.completed.some((c) => c.hikeId === e.hikeId && c.date === e.date && c.addedAt === e.addedAt));
    d.completed.unshift(...missing);
  });
}


/** Puts a hike at the top of Recently viewed. Called each time its trail page opens. */
export function markViewed(hike: { id: string; name: string }) {
  return change((d) => {
    d.recent = [{ id: hike.id, name: hike.name, viewedAt: Date.now() }, ...d.recent.filter((r) => !same(r.id, hike.id))].slice(0, MAX_RECENT);
  });
}

export function clearRecent() {
  return change((d) => {
    d.recent = [];
  });
}
