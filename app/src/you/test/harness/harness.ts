// Headless harness for the You tab: the real frame and the real tab, with a stand-in for the
// native library (fixture tracks in memory) and the region pack read over HTTP. Built and driven
// by app/src/you/test/gate-2.13.mjs and app/test/gate-4-you.mjs.
//
//   ?state=list | empty | error | loading | unavailable   &maps=0 for a pack still copying
//   &pack=0 for no pack at all (no maps, search, lines or parks)   &fixture=<name> reads
//   fixture/<name>.json instead of fixture/tracks.json
import "../../../style.css";
import { PMTiles } from "pmtiles";
import { Frame } from "../../../frame";
import type { Packs } from "../../../packs/loader";
import type { ImportResult, TrackInfo, TrackLibraryPlugin, TrackSummary } from "../../../shared";
import { mountYou, type YouDeps } from "../../index";

type Track = { summary: TrackSummary; text: string };

void (async () => {
  const q = new URL(location.href).searchParams;
  const state = q.get("state") ?? "list";
  const pack = q.get("pack") !== "0";
  const maps = pack && q.get("maps") !== "0";
  const data = (await (await fetch(`fixture/${q.get("fixture") ?? "tracks"}.json`)).json()) as { tracks: Track[] };
  let tracks: Track[] = state === "empty" ? [] : data.tracks;
  const trash: Array<Track & { deletedAt: number }> = [];
  const fail = (code: string) => Object.assign(new Error(code), { code });
  const find = (id: string) => {
    const t = tracks.find((x) => x.summary.hikeId === id);
    if (!t) throw fail("NO_TRACK");
    return t;
  };
  const calls: unknown[] = [];
  let userDoc: { data: Record<string, unknown>; revision: number; savedAt: number | null } = {
    data: { lists: [{ id: "saved", name: "Saved", hikes: [] }], settings: { units: "imperial" } },
    revision: 3,
    savedAt: null,
  };

  const library: Partial<TrackLibraryPlugin> = {
    async listTracks() {
      if (state === "error") throw fail("FAILED");
      if (state === "loading") return new Promise(() => {});
      return {
        tracks: tracks.map((t) => ({ ...t.summary })),
        trash: trash.map((t) => ({ ...t.summary, deletedAt: t.deletedAt, purgeAt: t.deletedAt + 30 * 864e5 })),
      };
    },
    async readSince({ hikeId }) {
      const t = find(hikeId!);
      return { hikeId: hikeId!, text: t.text, lines: t.text.split("\n").length - 1, fromOffset: 0, nextOffset: t.text.length, size: t.text.length, more: false };
    },
    async setTrackInfo(o: { hikeId: string } & TrackInfo) {
      calls.push({ setTrackInfo: o });
      const t = find(o.hikeId);
      for (const k of ["title", "notes", "trimStart", "trimEnd"] as const) if (k in o) (t.summary as Record<string, unknown>)[k] = o[k] ?? null;
      t.summary.editedAt = Date.now();
      return { ...t.summary };
    },
    async deleteTrack({ hikeId }) {
      const t = find(hikeId);
      tracks = tracks.filter((x) => x !== t);
      const deletedAt = Date.now();
      trash.push({ ...t, deletedAt });
      return { hikeId, deletedAt, purgeAt: deletedAt + 30 * 864e5 };
    },
    async restoreTrack({ hikeId }) {
      const i = trash.findIndex((x) => x.summary.hikeId === hikeId);
      if (i < 0) throw fail("NO_TRACK");
      const [t] = trash.splice(i, 1);
      tracks = [...tracks, { summary: t.summary, text: t.text }].sort((a, b) => b.summary.startedAt - a.summary.startedAt);
      return { ...t.summary };
    },
    async importTrack() {
      // Picks "Tennessee Valley.gpx": a copy of the Tennessee Valley walk as an imported track.
      const src = data.tracks.find((t) => t.summary.hikeId === "20261126-091012")!;
      const id = `i${src.summary.hikeId}`;
      if (tracks.some((t) => t.summary.hikeId === id)) {
        const dup: ImportResult = { file: "Tennessee Valley.gpx", status: "duplicate", id };
        return { cancelled: false, results: [dup] };
      }
      const text = src.text.trim().split("\n").map((l) => {
        const f = JSON.parse(l);
        return JSON.stringify({ t: f.t, lat: f.lat, lon: f.lon, alt: f.alt, acc: null, spd: null, brg: null, hPa: null });
      }).join("\n") + "\n";
      const summary: TrackSummary = { ...src.summary, hikeId: id, source: "import", title: "Tennessee Valley", importFile: "Tennessee Valley.gpx", importFormat: "gpx" };
      tracks = [...tracks, { summary, text }].sort((a, b) => b.summary.startedAt - a.summary.startedAt);
      const r: ImportResult = { file: "Tennessee Valley.gpx", status: "imported", kind: "track", id, hikeId: id, format: "gpx", name: "Tennessee Valley", points: src.summary.fixes };
      return { cancelled: false, results: [r] };
    },
    async getUserData() {
      return structuredClone(userDoc) as never;
    },
    async setUserData(o: { data: unknown; expectRevision?: number }) {
      if (o.expectRevision != null && o.expectRevision !== userDoc.revision) throw fail("CONFLICT");
      userDoc = { data: structuredClone(o.data) as Record<string, unknown>, revision: userDoc.revision + 1, savedAt: Date.now() };
      return structuredClone(userDoc) as never;
    },
  };

  const base = location.origin + "/packs/";
  const archives = maps
    ? {
        base: new PMTiles(base + "norcal-base.pmtiles"),
        trails: new PMTiles(base + "norcal-trails.pmtiles"),
        terrain: new PMTiles(base + "norcal-terrain.pmtiles"),
      }
    : null;
  const blobs = new Map<string, Promise<Blob | null>>();
  // A file the pack does not have is null, as the frame's packs.file gives it.
  const packFile = (name: string) => {
    if (!blobs.has(name)) blobs.set(name, fetch(`packs/${name}`).then((r) => (r.ok ? r.blob() : null)));
    return blobs.get(name)!;
  };

  const packState = { phase: "ready" };
  const packs = {
    state: packState,
    subscribe(fn: (s: unknown) => void) {
      fn(packState);
      return () => {};
    },
    ready: async () => {},
    file: () => null,
    load: async () => {},
  } as unknown as Packs;
  const frame = new Frame(packs);
  const deps: YouDeps = {
    library: library as TrackLibraryPlugin,
    available: state !== "unavailable",
    readText: async (id) => find(id).text,
    archives: async () => archives,
    whenArchives: (fn) => {
      if (archives) fn();
    },
    // Lane D's job 2.7 files and the park outlines (Phase 4) from the region pack, read with
    // File.slice as on the phone.
    file: async (kind) => (pack ? packFile({ search: "norcal-search.json", geometry: "norcal-geometry.jsonl", parks: "norcal-parks.json", photos: "norcal-photos.json" }[kind]) : null),
    showTab: (tab) => frame.show(tab),
  };
  await frame.mount("you", {
    mount(ctx) {
      const you = mountYou(ctx.root, deps);
      ctx.onShow(() => you.show());
      ctx.onHide(() => you.hide());
    },
  });
  frame.show("you");
  (window as unknown as { __harness: unknown }).__harness = { calls, userData: () => userDoc, tracks: () => tracks.map((t) => t.summary.hikeId), trash: () => trash.map((t) => t.summary.hikeId) };
})();
