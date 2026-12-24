// The page's side of following a route (Phase 3): the route planned before a recording starts,
// built from a hike, an imported route or your own track back; its junctions from the trail
// graph (in a worker); its elevation profile from the terrain pack. The service follows the
// route itself (recorder.ts contract); this module only builds what it is handed.
import { FileSource, PMTiles } from "pmtiles";
import { readDetail, type HikeDetail, type HikeSummary } from "../explore/search-data";
import type { Packs } from "../packs/loader";
import type { Junction, NavRoute } from "../recorder";
import { Library, TerrainSampler } from "../shared";
import { cumulative, dist, nearestOn, pointAt, type LL } from "./geo";
import { climbToEach, endsAtStart, hikeLine, lengthOf, wayBackLine } from "./route";
import { metresBetween } from "../explore/filters";

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);

export type RouteProfile = { d: number[]; e: number[]; climbTo: number[] };

/** A route ready to follow, with what the screen needs beside the service's NavRoute. */
export type Planned = {
  route: NavRoute;
  lengthM: number;
  /** The car is at the end: a loop, an out-and-back, a way back. False for point to point. */
  endsAtCar: boolean;
  junctionsReady: boolean;
};

let packs: Packs | null = null;
export function initNav(p: Packs) {
  packs = p;
}

// ---- terrain ------------------------------------------------------------------------------

let samplerJob: Promise<TerrainSampler | null> | null = null;

/**
 * Resolves when the pack is ready (true), or has stopped short of it: missing, failed or out of
 * space (false). packs.ready() alone never resolves in those cases.
 */
function packReady(): Promise<boolean> {
  if (!packs) return Promise.resolve(false);
  const p = packs;
  return new Promise((resolve) => {
    let stop: (() => void) | null = null;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve(ok);
      queueMicrotask(() => stop?.());
    };
    stop = p.subscribe((state) => {
      if (state.phase === "ready") finish(true);
      else if (state.phase === "failed" || state.phase === "missing" || state.phase === "space") finish(false);
    });
  });
}

/**
 * One terrain sampler for the Record tab and every profile, once the pack is ready. Null while
 * the pack has stopped short; that answer is not kept, so a pack made ready later (copied again,
 * space freed) gives the next caller its sampler and live climb its terrain (decision 9).
 */
export function terrainSampler(): Promise<TerrainSampler | null> {
  if (!packs) return Promise.resolve(null);
  const p = packs;
  samplerJob ??= packReady().then((ok) => {
    const file = ok ? p.file("terrain") : null;
    if (!file) {
      samplerJob = null;
      return null;
    }
    return new TerrainSampler(new PMTiles(new FileSource(file)), 12, 24);
  });
  return samplerJob;
}

/** Heights every 10 m along a line, with the climb to each point; null without terrain. */
export async function profileFor(line: readonly LL[]): Promise<RouteProfile | null> {
  const sampler = await terrainSampler();
  if (!sampler || line.length < 2) return null;
  const pts = await sampler.sampleLine(line, 10);
  const good = pts.filter((p) => p.e !== null);
  if (good.length < 2) return null;
  const e = good.map((p) => p.e!);
  return { d: good.map((p) => p.d), e, climbTo: climbToEach(e) };
}

// ---- junctions ----------------------------------------------------------------------------

let worker: Worker | null = null;
/** The SHA-256 of the graph file the worker holds; a new pack's graph is sent again. */
let sentHash: string | null = null;
let nextId = 1;
type Reply = { name?: string | null; junctions?: Junction[]; leg?: { coords: number[]; distanceM: number } | null; error?: string; ms?: number };
const waiting = new Map<number, (r: Reply) => void>();
/** True once a route was built without a graph to read (no file, an error, a timeout). */
let missing = false;
export const graphMissing = () => missing;

/** Junctions and legs take no longer than this; the first leg also builds the router's grid. */
const GRAPH_TIMEOUT_MS = 30_000;

function failAll(error: string) {
  for (const [id, done] of [...waiting]) {
    waiting.delete(id);
    done({ error });
  }
}

/** Ends the worker and lets its graph go, when a recording stops. The next question starts a new one. */
export function releaseGraph() {
  worker?.terminate();
  worker = null;
  sentHash = null;
  failAll("released");
}

/**
 * One question to the graph worker. Null when the pack has no graph, or the pack never became
 * ready. A worker that fails or answers too late gives an error reply, never a wait without end.
 */
async function askGraph(ask: { line?: LL[]; leg?: { from: LL; to: LL; maxM: number }; at?: { point: LL; accM: number | null; previous: string | null } }): Promise<Reply | null> {
  if (!packs || !(await packReady())) {
    missing = true;
    return null;
  }
  const file = packs.file("graph");
  const state = packs.state;
  const hash = state.phase === "ready" ? (state.manifest.files.find((f) => f.kind === "graph")?.sha256 ?? null) : null;
  if (!file) {
    missing = true;
    return null;
  }
  if (!worker) {
    worker = new Worker(new URL("./junction-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const done = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      done?.(e.data);
    };
    worker.onerror = (e) => {
      log("GRAPH_WORKER_ERROR", { error: String(e.message ?? e) });
      sentHash = null;
      failAll("worker failed");
    };
  }
  const id = nextId++;
  const send = sentHash !== hash || hash === null;
  const reply = await new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ error: "timed out" });
    }, GRAPH_TIMEOUT_MS);
    waiting.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    worker!.postMessage({ id, file: send ? file : undefined, ...ask });
    sentHash = hash;
  });
  if (reply.error) {
    sentHash = null;
    missing = true;
  }
  return reply;
}

/** The named way at a fix (on-trail.ts), or null when there is none or it is not sure. */
export async function trailNameAt(point: LL, accM: number | null, previous: string | null): Promise<string | null> {
  const reply = await askGraph({ at: { point, accM, previous } });
  return reply && !reply.error ? (reply.name ?? null) : null;
}

/** Junctions along a line from the trail graph; an empty list when the pack has no graph. */
export async function junctionsFor(line: readonly LL[]): Promise<Junction[]> {
  if (line.length < 2) return [];
  const t0 = performance.now();
  const reply = await askGraph({ line: line.map((p) => [p[0], p[1]] as LL) });
  if (!reply) return [];
  if (reply.error) {
    log("JUNCTIONS_ERROR", { error: reply.error });
    return [];
  }
  log("JUNCTIONS", { points: line.length, junctions: reply.junctions!.length, workerMs: reply.ms, totalMs: Math.round(performance.now() - t0) });
  return reply.junctions!;
}

// ---- the planned route --------------------------------------------------------------------

let planned: Planned | null = null;
const listeners = new Set<(p: Planned | null) => void>();

/** Called when a plan's junctions are found, whatever became of the plan meanwhile. */
const finishedFns = new Set<(draft: NavRoute, done: Planned) => void>();
export function onPlanFinished(fn: (draft: NavRoute, done: Planned) => void): () => void {
  finishedFns.add(fn);
  return () => {
    finishedFns.delete(fn);
  };
}
const finished = (draft: NavRoute, done: Planned) => {
  for (const fn of [...finishedFns]) fn(draft, done);
};

export function getPlanned(): Planned | null {
  return planned;
}

export function onPlanned(fn: (p: Planned | null) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function setPlanned(p: Planned | null) {
  planned = p;
  for (const fn of listeners) fn(p);
}

/** A route with its junctions filled in; `onDraft` sees it first without them. */
async function withJunctions(route: NavRoute, onDraft?: (p: Planned) => void): Promise<Planned> {
  const base = { route, lengthM: lengthOf(route.line), endsAtCar: route.kind === "wayback" || endsAtStart(route.line) };
  onDraft?.({ ...base, junctionsReady: false });
  const junctions = await junctionsFor(route.line);
  return { ...base, route: { ...route, junctions }, junctionsReady: true };
}

/** One hike's detail record from the geometry file. */
export async function loadDetail(h: HikeSummary): Promise<HikeDetail | null> {
  const geometry = packs?.file("geometry");
  if (!geometry) return null;
  const [offset, length] = h.detail;
  return readDetail(JSON.parse(await geometry.slice(offset, offset + length).text()));
}

export function hikeRoute(h: HikeSummary, detail: HikeDetail): NavRoute {
  return { kind: "hike", ref: h.id, name: h.name, line: hikeLine(detail.lines, h.shape), junctions: [] };
}

/**
 * Plans a hike: shown at once as the route to follow, then again when its junctions are found.
 * Resolves with the finished plan (or the draft, if another plan replaced it meanwhile).
 */
export async function planHike(h: HikeSummary, detail?: HikeDetail | null): Promise<Planned | null> {
  const d = detail ?? (await loadDetail(h));
  if (!d?.lines.length) return null;
  const route = hikeRoute(h, d);
  let draft: Planned | null = null;
  const done = await withJunctions(route, (p) => {
    draft = p;
    setPlanned(p);
  });
  if (planned === draft) setPlanned(done);
  finished(route, done);
  return done;
}

/** Plans an imported route (Library.readRoute). */
export async function planImported(routeId: string): Promise<Planned | null> {
  const f = await Library.readRoute({ routeId });
  const line = f.geometry.coordinates.map((c) => [c[0], c[1]] as LL).filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
  if (line.length < 2) return null;
  let draft: Planned | null = null;
  const route: NavRoute = { kind: "route", ref: routeId, name: f.properties.name || "Imported route", line, junctions: [] };
  const done = await withJunctions(route, (p) => {
    draft = p;
    setPlanned(p);
  });
  if (planned === draft) setPlanned(done);
  finished(route, done);
  return done;
}

/** A route to follow during a recording (nearby hikes, the way back): not the idle plan. */
export async function routeForHike(h: HikeSummary): Promise<Planned | null> {
  const d = await loadDetail(h);
  if (!d?.lines.length) return null;
  return withJunctions(hikeRoute(h, d));
}

// ---- nearby hikes ----------------------------------------------------------------------------

export type NearbyHike = { h: HikeSummary; awayM: number; atM: number; line: LL[] };
const LEG_SNAP_M = 500;

/**
 * Hikes near you, measured to the nearest point of each hike's own line (not its start): the 30
 * nearest by start are read from the geometry file and measured, nearest first. The hike being
 * followed is left out.
 */
export async function nearbyHikes(hikes: readonly HikeSummary[], here: LL, exclude: string | null, max = 12): Promise<NearbyHike[]> {
  const pool = hikes
    .filter((h) => !h.longTrail && h.id !== exclude)
    .map((h) => ({ h, startM: metresBetween(here, h.start) }))
    .filter((x) => x.startM <= 20_000)
    .sort((a, b) => a.startM - b.startM)
    .slice(0, 30);
  const out: NearbyHike[] = [];
  for (const { h } of pool) {
    const d = await loadDetail(h).catch(() => null);
    if (!d?.lines.length) continue;
    const line = hikeLine(d.lines, h.shape);
    const cum = cumulative(line);
    const at = nearestOn(line, cum, here);
    out.push({ h, awayM: at.offM, atM: at.atM, line });
  }
  out.sort((a, b) => a.awayM - b.awayM);
  return out.slice(0, max);
}

/**
 * Switching to a nearby hike on the move: a leg from you to its nearest point along the trails
 * (the graph router, both ends within 500 m of a trail; a straight line otherwise), then the hike
 * on from that point to its end.
 */
export async function routeToNearby(n: NearbyHike, here: LL): Promise<Planned> {
  const cum = cumulative(n.line);
  const join = pointAt(n.line, cum, n.atM);
  let leg: LL[] = [here, join];
  const straight = dist(here, join);
  if (straight > 15) {
    const reply = await askGraph({ leg: { from: here, to: join, maxM: LEG_SNAP_M } });
    const c = reply?.leg?.coords;
    // A detour the router finds that is far longer than the gap (it has no length limit) is
    // refused: past 3 times the straight distance plus 300 m, the straight line is followed.
    const tooLong = reply?.leg && reply.leg.distanceM > 3 * straight + 300;
    if (tooLong) log("NEARBY_LEG_REFUSED", { straightM: Math.round(straight), legM: Math.round(reply!.leg!.distanceM) });
    if (c && c.length >= 4 && !tooLong) {
      leg = [here];
      for (let i = 0; i < c.length; i += 2) leg.push([c[i], c[i + 1]]);
      leg.push(join);
    }
  }
  const onward: LL[] = [join];
  for (let i = 0; i < n.line.length; i++) if (cum[i] > n.atM) onward.push(n.line[i]);
  const line = [...leg, ...onward.slice(1)].filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
  return withJunctions({ kind: "hike", ref: n.h.id, name: n.h.name, line, junctions: [] });
}

export async function wayBackRoute(points: ReadonlyArray<{ lat: number; lon: number }>, hikeId: string | null): Promise<Planned | null> {
  const line = wayBackLine(points);
  if (line.length < 2) return null;
  return withJunctions({ kind: "wayback", ref: hikeId, name: "Way back to the start", line, junctions: [] });
}
