// The share sheet (Phase 4, PARITY row 48): a hike shared outward as a recap link. One bottom
// sheet, opened from the hike page and from the hike summary, in these states: not set up (no
// `share` in the user data), ready (what the link will hold), making (a line per step), done
// (the link with Copy, Share to apps and Open), failed, offline, too large (a hike whose map would
// need more tiles than one recap carries), and already shared (the link again, Delete link behind
// a confirm, and a new link when the trim moved since).
//
// The recap itself is built and uploaded by app/src/share (lane R); a failed or cancelled upload
// deletes its own files there. This file drives it and keeps each link made in the user data as
// `shares[hikeId]` (recap/FORMAT.md), saved revision-safe through updateUserData. A link replaced
// by a new trim moves to `pendingDeletes` in the same write, as does any upload that failed or was
// cancelled once it had begun; an id leaves that list only once its delete succeeded, and the list
// is retried whenever the sheet opens online.
import { Capacitor } from "@capacitor/core";
import { dropShare, restoreShare } from "./share-links";
import type { PMTiles } from "pmtiles";
import type { Mark } from "../recorder";
import { TooLargeError, buildRecap, deleteRecap, newRecapId, uploadRecap, type ShareConfig, type ShareProgress, type ShareRecord, type ShareStep } from "../share";
import { marksInside, pickPhotos, planTiles } from "../share/format";
import { distanceParts, formatNumber, updateUserData, type TrackLibraryPlugin, type TrackStats, type TrackSummary, type UserData, type Units } from "../shared";
import { Sheet } from "../sheet";
import { clockTime, shortWhen } from "./data";
import { esc, fitText, num } from "./html";
import { YOU_ICONS } from "./icons";
import { keepFitted } from "./sections";

const log = (tag: string, data: unknown) => console.log(`SB_SHARE_${tag} ${JSON.stringify(data)}`);

const svg = (body: string, size = 20) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const ICON = {
  apps: YOU_ICONS.shareLink,
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  open: svg('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>'),
  copied: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  trim: YOU_ICONS.trim,
  delete: YOU_ICONS.delete,
  done: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 22),
  active: `<svg class="share-spin" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 4a8 8 0 1 1-8 8"/></svg>`,
  waiting: svg('<circle cx="12" cy="12" r="7"/>', 22),
};

/** The hike's "You did" match as the recap names it. */
export type RecapMatch = { id: string; name: string; park: string | null };

/** What the sheet needs from the You tab for one hike. */
export type ShareSubject = {
  hike: TrackSummary;
  title: string;
  store: Pick<TrackLibraryPlugin, "getUserData" | "setUserData" | "shareText">;
  units(): Units;
  /** The hike page's stats inside the trim, with terrain; the hike's marks; its match. */
  load(): Promise<{ stats: TrackStats; marks: Mark[]; match: RecapMatch | null }>;
  /** The region's base and terrain archives, or null while the pack is still copying. */
  archives(): Promise<{ base: PMTiles; terrain: PMTiles } | null>;
  /** The hike page's Trim sheet (the share sheet is closed first). */
  trim(): void;
};

type Facts = { firstT: number; lastT: number; distanceM: number; photos: number; waypoints: number };
type Steps = Record<ShareStep, { done: number; total: number } | null>;

type View =
  | { kind: "loading" }
  | { kind: "setup" }
  | { kind: "ready"; facts: Facts }
  | { kind: "making"; steps: Steps; current: ShareStep; replacing: ShareRecord | null }
  | { kind: "done"; record: ShareRecord; og: string | null }
  | { kind: "failed"; reason: string; retry: () => void }
  | { kind: "offline"; retry: () => void }
  | { kind: "toolarge"; message: string }
  | { kind: "shared"; record: ShareRecord; trimChanged: boolean }
  | { kind: "confirm"; record: ShareRecord; busy: boolean };

const TITLE: Record<View["kind"], string> = {
  loading: "Share this hike",
  setup: "Share this hike",
  ready: "Share this hike",
  making: "Making the link",
  done: "Link made",
  failed: "Link not made",
  offline: "Phone is offline",
  toolarge: "Too large to share",
  shared: "Link to this hike",
  confirm: "Delete this link?",
};

const STEPS: Array<{ step: ShareStep; name: string; counted: boolean }> = [
  { step: "track", name: "Track and numbers", counted: false },
  { step: "photos", name: "Photos", counted: true },
  { step: "tiles", name: "Map tiles", counted: true },
  { step: "preview", name: "Preview card", counted: false },
  { step: "upload", name: "Upload", counted: true },
];

function configOf(data: UserData): ShareConfig | null {
  const s = data.share as Partial<ShareConfig> | undefined;
  if (!s || typeof s !== "object") return null;
  return typeof s.endpoint === "string" && s.endpoint && typeof s.secret === "string" && s.secret ? { endpoint: s.endpoint, secret: s.secret } : null;
}

function recordOf(data: UserData, hikeId: string): ShareRecord | null {
  const all = data.shares as Record<string, ShareRecord> | undefined;
  const r = all && typeof all === "object" ? all[hikeId] : undefined;
  return r && typeof r.id === "string" && typeof r.url === "string" ? r : null;
}

/** Recap ids whose delete has not gone through yet (a replaced link, a link this phone could not keep). */
function pendingOf(data: UserData): string[] {
  const p = data.pendingDeletes;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
}

/** Ids a deleted hike queued that Undo can still take back; a flush leaves them for now. */
const held = new Set<string>();

/** Deletes every link in pendingDeletes; each leaves the list only once its delete succeeded. */
async function flushLinks(store: ShareSubject["store"], config: ShareConfig): Promise<void> {
  let ids: string[];
  try {
    ids = pendingOf((await store.getUserData<UserData>()).data ?? {});
  } catch {
    return;
  }
  const gone: string[] = [];
  for (const id of ids) {
    if (held.has(id)) continue;
    try {
      await deleteRecap(id, config);
      gone.push(id);
      log("DELETED", { id, why: "pending" });
    } catch (err) {
      log("DELETE_SKIPPED", { id, why: "pending", error: String(err) });
    }
  }
  if (!gone.length) return;
  await updateUserData(store, (data) => {
    const all = pendingOf(data);
    const left = all.filter((x) => !gone.includes(x));
    if (left.length === all.length) return false;
    if (left.length) data.pendingDeletes = left;
    else delete data.pendingDeletes;
  }).catch((err) => log("PENDING_SAVE_SKIPPED", { error: String(err) }));
}

/** Takes down whatever is waiting, when the phone is online and sharing is set up. */
export async function flushPendingDeletes(store: ShareSubject["store"]): Promise<void> {
  if (!navigator.onLine) return;
  let data: UserData;
  try {
    data = (await store.getUserData<UserData>()).data ?? {};
  } catch {
    return;
  }
  const config = configOf(data);
  if (config && pendingOf(data).length) await flushLinks(store, config);
}

/**
 * A hike was deleted: its link stops being listed now and comes down after `wait` ms, the time
 * Undo is on screen. Returns the Undo, or null when the hike had no link.
 */
export async function unshareHike(store: ShareSubject["store"], hikeId: string, wait: number): Promise<(() => Promise<void>) | null> {
  let record: ShareRecord | null = null;
  try {
    await updateUserData(store, (data) => {
      record = dropShare(data, hikeId);
      if (record) held.add(record.id);
      return !!record;
    });
  } catch (err) {
    log("UNSHARE_ERROR", { hikeId, error: String(err) });
    return null;
  }
  const dropped = record as ShareRecord | null;
  if (!dropped) return null;
  const takeDown = () => {
    held.delete(dropped.id);
    void flushPendingDeletes(store);
  };
  const timer = window.setTimeout(takeDown, wait);
  return async () => {
    window.clearTimeout(timer);
    await updateUserData(store, (data) => restoreShare(data, hikeId, dropped));
    held.delete(dropped.id);
  };
}

const trimMoved = (r: ShareRecord, h: TrackSummary) => (r.trimStart ?? null) !== (h.trimStart ?? null) || (r.trimEnd ?? null) !== (h.trimEnd ?? null);

/** What went wrong, in words, from the share module's errors. */
function reasonFor(err: unknown): string {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401) return "The share key on this phone does not match the server's key.";
  if (typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429)
    return "The server turned down a file of this recap, so nothing was shared.";
  if (typeof status === "number") return "The server had a problem and did not take the recap this time.";
  const message = err instanceof Error ? err.message : String(err);
  if (/too few points/i.test(message)) return "This hike has too few points on the map to make a link.";
  if (/too long/i.test(message)) return "This hike is too long to fit into one recap link.";
  if (err instanceof TypeError) return "The share server did not answer, so the link was not made.";
  return "Something on this phone stopped the recap from being made.";
}

/** The same for Delete link, where the link is still up afterwards. */
function deleteReasonFor(err: unknown): string {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401) return "The share key on this phone does not match the server's key.";
  if (err instanceof TypeError) return "The share server did not answer, so the link still works.";
  return "The server did not delete the link this time, so it still works.";
}

/** "9:30 AM to 11:42 AM", with the days when the hike ran past midnight. */
function span(a: number, b: number): string {
  if (new Date(a).toDateString() === new Date(b).toDateString()) return `${clockTime(a)} to ${clockTime(b)}`;
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short" });
  return `${day.format(a)} ${clockTime(a)} to ${day.format(b)} ${clockTime(b)}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* older WebViews: the selection way */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

let current: ShareSheet | null = null;
/** Work of every sheet, closed ones included, until it settles (for the gates' cleanup). */
const inflight = new Set<Promise<unknown>>();
const hold = (p: Promise<unknown>) => {
  inflight.add(p);
  void p.finally(() => inflight.delete(p));
};

export class ShareSheet {
  private sheet: Sheet;
  private layer: HTMLElement;
  private view: View = { kind: "loading" };
  private closed = false;
  private abort: AbortController | null = null;
  private loaded: Promise<{ stats: TrackStats; marks: Mark[]; match: RecapMatch | null }> | null = null;
  private unfit: (() => void) | null = null;
  private blobs: string[] = [];
  private work: Promise<unknown> = Promise.resolve();
  private pending = new Set<Promise<unknown>>();
  private frame = 0;
  private copyTimer = 0;
  /** One make or delete at a time: set before the first await, so a double tap starts one. */
  private busy = false;

  constructor(private s: ShareSubject) {
    current?.close();
    current = this;
    this.sheet = new Sheet(TITLE.loading, () => this.closedBySheet());
    // A stray tap or Back would stop an upload part way; only Cancel and Close do that.
    this.sheet.guard = () => this.view.kind === "making";
    this.layer = this.sheet.body.closest<HTMLElement>(".sheet-layer")!;
    this.layer.classList.add("share-layer");
    this.sheet.body.closest(".sheet")!.classList.add("share-sheet");
    this.run(this.start());
  }

  get hikeId(): string {
    return this.s.hike.hikeId;
  }

  close(): void {
    this.sheet.close();
  }

  /** For the gates: the view on screen and what it shows. */
  state() {
    const v = this.view;
    return {
      open: !this.closed,
      view: v.kind,
      hikeId: this.hikeId,
      title: TITLE[v.kind],
      link: v.kind === "done" || v.kind === "shared" || v.kind === "confirm" ? v.record.url : null,
      record: v.kind === "done" || v.kind === "shared" || v.kind === "confirm" ? v.record : null,
      trimChanged: v.kind === "shared" ? v.trimChanged : null,
      facts: v.kind === "ready" ? v.facts : null,
      steps: v.kind === "making" ? v.steps : null,
      current: v.kind === "making" ? v.current : null,
      reason: v.kind === "failed" ? v.reason : null,
    };
  }

  /** Resolves when the sheet's own work (reading, deleting leftovers) has settled and its images drew. */
  async idle(): Promise<void> {
    // A link being made is the state itself, not work to wait out.
    if (this.view.kind !== "making") await this.work.catch(() => {});
    await Promise.allSettled([...this.pending]);
    await Promise.allSettled([...this.layer.querySelectorAll("img")].map((img) => img.decode()));
  }

  private run(p: Promise<unknown>) {
    this.work = p.catch((err) => log("ERROR", { error: String(err) }));
    hold(this.work);
  }

  private track(p: Promise<unknown>) {
    this.pending.add(p);
    hold(p);
    void p.finally(() => this.pending.delete(p));
  }

  private closedBySheet() {
    this.closed = true;
    if (current === this) current = null;
    // Closing while a link is being made stops it; what reached the server is deleted.
    this.abort?.abort(new DOMException("Share stopped.", "AbortError"));
    this.unfit?.();
    clearTimeout(this.copyTimer);
    cancelAnimationFrame(this.frame);
    for (const url of this.blobs) URL.revokeObjectURL(url);
  }

  // ---- flow ------------------------------------------------------------------------------------

  private async read(): Promise<UserData> {
    return ((await this.s.store.getUserData<UserData>()).data ?? {}) as UserData;
  }

  private load() {
    // A read that failed is forgotten, so Try again reads again.
    this.loaded ??= this.s.load().catch((err) => {
      this.loaded = null;
      throw err;
    });
    return this.loaded;
  }

  /** What the sheet shows on opening: the link already made, or what a new one would hold. */
  private async start(): Promise<void> {
    this.show({ kind: "loading" });
    let data: UserData;
    try {
      data = await this.read();
    } catch (err) {
      log("READ_ERROR", { error: String(err) });
      return this.show({ kind: "failed", reason: "The phone's saved settings could not be read, so nothing was shared.", retry: () => this.run(this.start()) });
    }
    if (this.closed) return;
    const config = configOf(data);
    if (config && navigator.onLine && pendingOf(data).length) this.track(this.flushPending(config));
    const record = recordOf(data, this.hikeId);
    if (record) return this.show({ kind: "shared", record, trimChanged: trimMoved(record, this.s.hike) });
    if (!config) return this.show({ kind: "setup" });
    if (!navigator.onLine) return this.show({ kind: "offline", retry: () => this.run(this.start()) });
    await this.ready();
  }

  private async ready(): Promise<void> {
    this.show({ kind: "loading" });
    try {
      const { stats, marks } = await this.load();
      if (this.closed) return;
      // A hike whose map needs more tiles than a recap carries says so now, not after a long build.
      if (stats.bounds && stats.series.length > 1)
        try {
          planTiles(stats.series, stats.bounds);
        } catch (err) {
          if (err instanceof TooLargeError) return this.show({ kind: "toolarge", message: err.message });
          throw err;
        }
      const inside = marksInside(marks, stats);
      const facts: Facts = {
        firstT: stats.firstT ?? this.s.hike.startedAt,
        lastT: stats.lastT ?? stats.firstT ?? this.s.hike.startedAt,
        distanceM: stats.distanceM,
        photos: pickPhotos(inside.filter((m) => m.kind === "photo" && m.file)).length,
        waypoints: inside.filter((m) => m.kind === "waypoint").length,
      };
      this.show({ kind: "ready", facts });
    } catch (err) {
      log("LOAD_ERROR", { error: String(err) });
      this.show({ kind: "failed", reason: "This hike could not be read from the phone, so nothing was shared.", retry: () => this.run(this.ready()) });
    }
  }

  /** Builds the recap and uploads it; `replacing` is the link a new trim makes out of date. */
  private async make(replacing: ShareRecord | null): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.makeOnce(replacing);
    } finally {
      this.busy = false;
    }
  }

  private async makeOnce(replacing: ShareRecord | null): Promise<void> {
    const retry = () => this.run(this.make(replacing));
    let config: ShareConfig | null;
    try {
      config = configOf(await this.read());
    } catch {
      config = null;
    }
    if (this.closed) return;
    if (!config) return this.show({ kind: "setup" });
    if (!navigator.onLine) return this.show({ kind: "offline", retry });
    const id = newRecapId();
    const ac = new AbortController();
    this.abort = ac;
    const steps = Object.fromEntries(STEPS.map((s) => [s.step, null])) as Steps;
    this.show({ kind: "making", steps, current: "track", replacing });
    let uploading = false;
    const onProgress = (p: ShareProgress) => {
      if (p.step === "upload") uploading = true;
      steps[p.step] = { done: p.done, total: p.total };
      if (this.view.kind === "making") this.view.current = p.step;
      this.frame ||= requestAnimationFrame(() => {
        this.frame = 0;
        this.paintSteps();
      });
    };
    try {
      const { stats, marks, match } = await this.load();
      const archives = await this.s.archives();
      if (!archives) throw Object.assign(new Error("no pack"), { noPack: true });
      const files = await buildRecap(
        {
          summary: this.s.hike,
          stats,
          marks,
          title: this.s.title,
          archives,
          units: this.s.units(),
          match,
          readPhoto: async (file) => {
            const res = await fetch(Capacitor.convertFileSrc(`file://${file}`));
            if (!res.ok) throw new Error(`photo answered ${res.status}`);
            return res.blob();
          },
        },
        id,
        onProgress,
        ac.signal,
      );
      const og = files.get("og.png") ?? null;
      const sent = await uploadRecap(files, id, config, onProgress, ac.signal);
      const record: ShareRecord = { id, url: sent.url, sharedAt: Date.now(), trimStart: this.s.hike.trimStart ?? null, trimEnd: this.s.hike.trimEnd ?? null, bytes: sent.bytes, files: sent.files };
      let replaced: string | null = null;
      try {
        await updateUserData(this.s.store, (data) => {
          const all = data.shares && typeof data.shares === "object" ? (data.shares as Record<string, ShareRecord>) : {};
          const old = all[this.hikeId];
          data.shares = { ...all, [this.hikeId]: record };
          // The link this one replaces stays listed, in the same write, until its delete succeeds.
          replaced = old && typeof old.id === "string" && old.id !== id ? old.id : null;
          if (replaced) data.pendingDeletes = [...new Set([...pendingOf(data), replaced])];
        });
      } catch (err) {
        // The link is up but this phone could not keep it: it comes down again, and the sheet says so.
        log("RECORD_ERROR", { id, error: String(err) });
        this.abort = null;
        const reason = await this.unkept(id, config);
        if (this.closed) return;
        return this.show({ kind: "failed", reason, retry });
      }
      log("MADE", { hikeId: this.hikeId, id, files: sent.files, bytes: sent.bytes, replaced });
      if (replaced) this.track(this.flushPending(config));
      this.abort = null;
      if (this.closed) return;
      const ogUrl = og ? URL.createObjectURL(og) : null;
      if (ogUrl) this.blobs.push(ogUrl);
      this.show({ kind: "done", record, og: ogUrl });
    } catch (err) {
      this.abort = null;
      // uploadRecap deletes what it sent, once and best effort; the id is queued as well, so a
      // delete that failed (the phone offline mid-upload) is retried until it goes through.
      const stopped = ac.signal.aborted;
      log(stopped ? "CANCELLED" : "FAILED", { hikeId: this.hikeId, id, uploading, error: String(err) });
      if (uploading) this.track(this.queueDelete(id, config));
      if (this.closed) return;
      if (stopped) return replacing ? this.show({ kind: "shared", record: replacing, trimChanged: true }) : this.run(this.ready());
      if (err instanceof TooLargeError) return this.show({ kind: "toolarge", message: err.message });
      if ((err as { noPack?: boolean })?.noPack) return this.show({ kind: "failed", reason: "The region map is not ready on this phone yet, so try again soon.", retry });
      if (!navigator.onLine) return this.show({ kind: "offline", retry });
      this.show({ kind: "failed", reason: reasonFor(err), retry });
    }
  }

  private flushPending(config: ShareConfig): Promise<void> {
    return flushLinks(this.s.store, config);
  }

  /** Lists a recap id in pendingDeletes, then deletes what is listed while the phone is online. */
  private async queueDelete(id: string, config: ShareConfig): Promise<void> {
    try {
      await updateUserData(this.s.store, (data) => {
        data.pendingDeletes = [...new Set([...pendingOf(data), id])];
      });
    } catch (err) {
      log("PENDING_SAVE_SKIPPED", { id, error: String(err) });
      return;
    }
    if (navigator.onLine) await this.flushPending(config);
  }

  /** A link made but not kept in the user data: taken down now, or listed to come down later. */
  private async unkept(id: string, config: ShareConfig): Promise<string> {
    try {
      await deleteRecap(id, config);
      log("DELETED", { id, why: "not kept" });
      return "This phone could not save the link, so it was taken down.";
    } catch (err) {
      log("DELETE_SKIPPED", { id, why: "not kept", error: String(err) });
    }
    try {
      await updateUserData(this.s.store, (data) => {
        data.pendingDeletes = [...new Set([...pendingOf(data), id])];
      });
      return "This phone could not save the link; it comes down next time sharing opens.";
    } catch {
      return "This phone could not save the link, and the link is still up.";
    }
  }

  /** Delete link, after the confirm: the recap goes from the server, then from the user data. */
  private async deleteLink(record: ShareRecord): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.deleteOnce(record);
    } finally {
      this.busy = false;
    }
  }

  private async deleteOnce(record: ShareRecord): Promise<void> {
    const retry = () => this.run(this.deleteLink(record));
    let config: ShareConfig | null = null;
    try {
      config = configOf(await this.read());
    } catch {
      config = null;
    }
    if (this.closed) return;
    if (!config) return this.show({ kind: "setup" });
    if (!navigator.onLine) return this.show({ kind: "offline", retry });
    this.show({ kind: "confirm", record, busy: true });
    try {
      await deleteRecap(record.id, config);
    } catch (err) {
      log("LINK_DELETE_FAILED", { id: record.id, error: String(err) });
      if (this.closed) return;
      if (!navigator.onLine) return this.show({ kind: "offline", retry });
      return this.show({ kind: "failed", reason: deleteReasonFor(err), retry });
    }
    try {
      await updateUserData(this.s.store, (data) => {
        const all = data.shares && typeof data.shares === "object" ? { ...(data.shares as Record<string, ShareRecord>) } : null;
        if (!all || all[this.hikeId]?.id !== record.id) return false;
        delete all[this.hikeId];
        data.shares = all;
      });
    } catch (err) {
      // The link is already down; only this phone's list still names it. Try again finishes that.
      log("LINK_FORGET_FAILED", { id: record.id, error: String(err) });
      if (this.closed) return;
      return this.show({ kind: "failed", reason: "The link is down, but this phone could not take it off its list.", retry });
    }
    log("LINK_DELETED", { hikeId: this.hikeId, id: record.id });
    if (this.closed) return;
    await this.start();
  }

  private async shareToApps(url: string): Promise<void> {
    try {
      await this.s.store.shareText({ text: url, title: this.s.title });
      return;
    } catch (err) {
      log("APPS_FALLBACK", { error: String(err) });
    }
    try {
      if (navigator.share) return await navigator.share({ title: this.s.title, url });
    } catch {
      /* dismissed */
    }
    await this.copy(url);
  }

  private async copy(url: string): Promise<void> {
    const ok = await copyText(url);
    log("COPIED", { ok });
    const b = this.sheet.body.querySelector<HTMLButtonElement>(".share-copy");
    if (!b) return;
    b.innerHTML = ok ? `${ICON.copied}Copied` : `${ICON.copy}Not copied`;
    b.dataset.copied = String(ok);
    clearTimeout(this.copyTimer);
    this.copyTimer = window.setTimeout(() => {
      b.innerHTML = `${ICON.copy}Copy link`;
      delete b.dataset.copied;
    }, 2500);
  }

  // ---- drawing -----------------------------------------------------------------------------------

  private show(view: View) {
    if (this.closed) return;
    this.view = view;
    this.layer.dataset.view = view.kind;
    this.sheet.body.closest(".sheet")!.querySelector(".sheet-title")!.textContent = TITLE[view.kind];
    const hike = fitText("p", "share-hike", this.s.title, 14);
    const body = this.sheet.body;
    const foot = this.sheet.footer;
    foot.className = "sheet-foot";
    switch (view.kind) {
      case "loading":
        body.innerHTML = `${hike}<div class="skeleton share-skeleton" aria-busy="true" aria-label="Loading the hike"><span></span><span></span></div>`;
        foot.innerHTML = "";
        break;
      case "setup":
        body.innerHTML = `<h3 class="share-head">Sharing is not set up</h3>
          <p class="share-text">Add your link server's address and key to this phone, then check again.</p>`;
        foot.innerHTML = `<button type="button" class="button button-primary share-check">Check again</button>`;
        break;
      case "ready": {
        const f = view.facts;
        const count = (n: number) => (n ? formatNumber(n) : "None");
        body.innerHTML = `${hike}
          <dl class="share-facts">
            <div><dt>Time</dt><dd class="share-span">${esc(span(f.firstT, f.lastT))}</dd></div>
            <div><dt>Distance</dt><dd class="share-distance">${num(distanceParts(f.distanceM, this.s.units()))}</dd></div>
            <div><dt>Photos</dt><dd class="share-photos">${count(f.photos)}</dd></div>
            <div><dt>Waypoints</dt><dd class="share-waypoints">${count(f.waypoints)}</dd></div>
          </dl>
          <p class="share-text share-quiet">Anyone with the link sees the map, the numbers and the photos.</p>`;
        foot.innerHTML = `<button type="button" class="button button-quiet share-trim">${ICON.trim}Trim</button>
          <button type="button" class="button button-primary share-make">Make link</button>`;
        break;
      }
      case "making":
        body.innerHTML = `${hike}<ol class="share-steps" aria-live="polite"></ol>`;
        foot.innerHTML = `<button type="button" class="button button-quiet share-cancel">Cancel</button>`;
        foot.classList.add("share-foot-one");
        this.paintSteps();
        break;
      case "done":
        body.innerHTML = `${this.card(view.record.url, view.og)}
          <div class="share-actions">${this.copyButton()}${this.openLink(view.record.url)}</div>`;
        foot.innerHTML = `<button type="button" class="button button-primary share-apps">${ICON.apps}Share to apps</button>`;
        break;
      case "failed":
        body.innerHTML = `${hike}<p class="share-text share-reason" role="alert">${esc(view.reason)}</p>`;
        foot.innerHTML = `<button type="button" class="button button-primary share-retry">Try again</button>`;
        break;
      case "toolarge":
        body.innerHTML = `${hike}<p class="share-text share-reason">${esc(view.message)}</p>`;
        foot.innerHTML = `<button type="button" class="button button-quiet share-back">Back</button>
          <button type="button" class="button button-primary share-trim">${ICON.trim}Trim</button>`;
        break;
      case "offline":
        body.innerHTML = `${hike}<p class="share-text">Making a link needs a connection, and this phone is offline now.</p>`;
        foot.innerHTML = `<button type="button" class="button button-primary share-retry">Try again</button>`;
        break;
      case "shared": {
        const r = view.record;
        // The preview card carries the hike's name, so it stands alone, as in done.
        body.innerHTML = `${this.card(r.url, `${r.url}og.png`)}
          <p class="share-when">Made ${esc(shortWhen(r.sharedAt))}</p>
          ${view.trimChanged ? `<p class="share-text share-changed">You trimmed this hike after the link was made, so it shows the old span.</p>` : ""}
          <div class="share-actions">
            ${view.trimChanged ? `<button type="button" class="button button-quiet share-apps share-wide">${ICON.apps}Share to apps</button>` : ""}
            ${this.copyButton()}${this.openLink(r.url)}
            <button type="button" class="button button-quiet share-danger share-delete share-wide">${ICON.delete}Delete link</button>
          </div>`;
        foot.innerHTML = view.trimChanged
          ? `<button type="button" class="button button-primary share-new">Make a new link</button>`
          : `<button type="button" class="button button-primary share-apps">${ICON.apps}Share to apps</button>`;
        break;
      }
      case "confirm":
        body.innerHTML = `<p class="share-text">Anyone who opens the link after this will find nothing there.</p>`;
        foot.innerHTML = `<button type="button" class="button button-quiet share-keep"${view.busy ? " disabled" : ""}>Keep link</button>
          <button type="button" class="button button-stop share-delete-yes"${view.busy ? " disabled" : ""}>Delete link</button>`;
        foot.classList.add("share-foot-two");
        break;
    }
    this.bind(view);
    this.unfit?.();
    this.unfit = keepFitted(body);
    body.scrollTop = 0;
  }

  /** The link as others get it: the preview card drawn on the phone, the address under it. */
  private card(url: string, og: string | null): string {
    let host = url;
    let path = "";
    try {
      const u = new URL(url);
      host = u.host;
      path = u.pathname;
    } catch {
      /* shown whole */
    }
    return `<div class="share-card">${og ? `<img class="share-og" alt="" width="1200" height="630" src="${esc(og)}">` : ""}
      <p class="share-link" data-link="${esc(url)}">${fitText("span", "share-host", host, 11)}${path ? fitText("span", "share-path", path, 11) : ""}</p></div>`;
  }

  private copyButton(): string {
    return `<button type="button" class="button button-quiet share-copy">${ICON.copy}Copy link</button>`;
  }

  private openLink(url: string): string {
    // A plain link: Capacitor hands any other site's address to the phone's browser, as the
    // trail page's agency links do.
    return `<a class="button button-quiet share-open" href="${esc(url)}" rel="noopener">${ICON.open}Open</a>`;
  }

  private paintSteps() {
    const v = this.view;
    const list = this.sheet.body.querySelector(".share-steps");
    if (v.kind !== "making" || !list) return;
    const at = STEPS.findIndex((s) => s.step === v.current);
    list.innerHTML = STEPS.map((s, i) => {
      const p = v.steps[s.step];
      const state = i < at ? "done" : i === at ? "active" : "waiting";
      // A step under way counts up; a finished one keeps its total, or None for no photos.
      const count = !s.counted || !p || state === "waiting" ? "" : state === "done" ? (p.total ? formatNumber(p.total) : "None") : p.total ? `${formatNumber(p.done)} of ${formatNumber(p.total)}` : "";
      const mark = state === "done" ? ICON.done : state === "active" ? ICON.active : ICON.waiting;
      return `<li class="share-step" data-step="${s.step}" data-state="${state}"><span class="share-step-mark">${mark}</span><span class="share-step-name">${s.name}</span>${count ? `<span class="share-step-count">${count}</span>` : ""}</li>`;
    }).join("");
  }

  private bind(view: View) {
    const on = (sel: string, fn: () => void) =>
      this.layer.querySelectorAll<HTMLElement>(sel).forEach((el) =>
        el.addEventListener("click", (e) => {
          e.preventDefault();
          fn();
        }),
      );
    on(".share-check", () => this.run(this.start()));
    on(".share-retry", () => (view.kind === "failed" || view.kind === "offline" ? view.retry() : undefined));
    on(".share-trim", () => this.sheet.closeThen(() => this.s.trim()));
    on(".share-make", () => this.run(this.make(null)));
    on(".share-back", () => this.close());
    on(".share-cancel", () => this.abort?.abort(new DOMException("Share stopped.", "AbortError")));
    if (view.kind === "done" || view.kind === "shared") {
      const url = view.record.url;
      on(".share-apps", () => this.run(this.shareToApps(url)));
      on(".share-copy", () => this.run(this.copy(url)));
      // The link opens by itself; nothing to stop.
      this.layer.querySelectorAll<HTMLAnchorElement>(".share-open").forEach((a) => a.addEventListener("click", () => log("OPEN", { url })));
    }
    if (view.kind === "shared") {
      const record = view.record;
      on(".share-delete", () => this.show({ kind: "confirm", record, busy: false }));
      on(".share-new", () => this.run(this.make(record)));
      this.layer.querySelector<HTMLImageElement>(".share-og")?.addEventListener("error", (e) => ((e.target as HTMLElement).hidden = true));
    }
    if (view.kind === "confirm") {
      const record = view.record;
      on(".share-keep", () => this.show({ kind: "shared", record, trimChanged: trimMoved(record, this.s.hike) }));
      on(".share-delete-yes", () => this.run(this.deleteLink(record)));
    }
  }
}

/** Opens the share sheet for one hike; any sheet already open closes first. */
export function openShareSheet(subject: ShareSubject): ShareSheet {
  return new ShareSheet(subject);
}

// Hooks for the gates (app/test/gate-4-share.mjs, phone-gate-4.mjs), reached over CDP.
(window as unknown as { __sbShare: unknown }).__sbShare = {
  state: () => (current ? current.state() : { open: false, view: null }),
  idle: () => current?.idle() ?? Promise.resolve(),
  /** Every sheet's work settled, a closed sheet's too: the phone gate's cleanup waits on it. */
  settled: async () => {
    while (inflight.size) await Promise.allSettled([...inflight]);
  },
  close: () => current?.close(),
};
