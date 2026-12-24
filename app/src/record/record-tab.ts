// Record tab (job 2.8, rebuilt for Phase 3). Idle, it holds the route to follow (from a trail
// page's Start this hike, or an imported route), the activity and Start. Recording, it is the
// live screen (live/live-screen.ts).
//
// The native service writes every fix to disk and follows the route itself (recorder.ts
// contract); this page reads what was written (fix events, then readSince for anything it missed
// while off screen) and runs it through the shared stats, each fix waiting for its terrain tile
// first and in order, so these numbers equal the service's lock-screen numbers and the hike
// page's afterwards (PLAN.md decision 9).
import "../live/live.css";
import type { TabContext } from "../frame";
import { exploreData } from "../explore/explore-tab";
import { backByHtml } from "../trail/back-by";
import { forecastFor, recentPeriods } from "../trail/weather";
import {
  Recorder,
  errorText,
  newHikeId,
  recorderAvailable,
  type Activity,
  type Fix,
  type Mark,
  type NavEvent,
  type NavFix,
  type NavRoute,
  type NavState,
  type ReplayOptions,
} from "../recorder";
import {
  Library,
  MAX_ACCURACY_M,
  TrackStatsAccumulator,
  formatDistance,
  formatDuration,
  getSettings,
  onSettingsChange,
  onUnitsChange,
  type RouteSummary,
  type TrackFix,
  type TrackStats,
  setPowerSave,
  setClock24,
} from "../shared";
import { lengthOf } from "../live/route";
import { dist, type LL } from "../live/geo";
import { fitLine } from "../live/fit";
import { LiveScreen, ACTIVITY_ICON, ACTIVITY_LABEL, toastMs, type LiveRoute } from "../live/live-screen";
import { LIVE_ICONS } from "../live/icons";
import { getPlanned, graphMissing, nearbyHikes, onPlanFinished, onPlanned, planImported, profileFor, releaseGraph, routeToNearby, setPlanned, terrainSampler, trailNameAt, wayBackRoute, type Planned, type RouteProfile } from "../live/nav";
import { chooseActivity, chooseNearby, chooseRoute, closeSheet, confirmStop, sheetOpen } from "../live/sheets";
import { ACTIVITIES } from "../recorder";
import { mountRecent } from "./recent";

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const ACTIVITY_KEY = "sb.record.activity";
/** A last fix older than this is called old on the live screen. */
const STALE_FIX_S = 60;
/** The trail's name is asked for again once you have moved this far. */
const TRAIL_STEP_M = 12;

/** The route drawn to fit a box, north up, as an inline SVG. */
function routeSvg(line: ReadonlyArray<readonly [number, number]>, w = 320, h = 120): string {
  if (line.length < 2) return "";
  const lat0 = line.reduce((a, p) => a + p[1], 0) / line.length;
  const k = Math.cos((lat0 * Math.PI) / 180);
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const p of line) {
    x0 = Math.min(x0, p[0] * k);
    x1 = Math.max(x1, p[0] * k);
    y0 = Math.min(y0, p[1]);
    y1 = Math.max(y1, p[1]);
  }
  const pad = 10;
  const scale = Math.min((w - 2 * pad) / Math.max(x1 - x0, 1e-9), (h - 2 * pad) / Math.max(y1 - y0, 1e-9));
  const ox = (w - (x1 - x0) * scale) / 2;
  const oy = (h - (y1 - y0) * scale) / 2;
  const pt = (p: readonly [number, number]) => `${(ox + (p[0] * k - x0) * scale).toFixed(1)},${(oy + (y1 - p[1]) * scale).toFixed(1)}`;
  const [sx, sy] = pt(line[0]).split(",");
  return `<svg class="rec-route-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><polyline class="rec-route-line" points="${line.map(pt).join(" ")}"/><circle class="rec-route-start" cx="${sx}" cy="${sy}" r="5"/></svg>`;
}

function savedActivity(): Activity {
  try {
    const v = localStorage.getItem(ACTIVITY_KEY) as Activity | null;
    if (v && (ACTIVITIES as readonly string[]).includes(v)) return v;
  } catch {
    /* default */
  }
  return "hike";
}

const isGood = (f: TrackFix) => typeof f.acc === "number" && f.acc <= MAX_ACCURACY_M;
/** An activity the app knows, else the one before (else a hike): never a value that breaks a sum. */
const validActivity = (a: unknown, before: Activity = "hike"): Activity => ((ACTIVITIES as readonly unknown[]).includes(a) ? (a as Activity) : before);
const toLive = (p: Planned | { route: NavRoute; lengthM?: number }): LiveRoute => ({
  kind: p.route.kind,
  ref: p.route.ref,
  name: p.route.name,
  line: p.route.line,
  junctions: p.route.junctions,
  lengthM: p.lengthM ?? lengthOf(p.route.line),
});

/** Hooks for the phone gate and gate-3 (see main.ts, window.__sb.live). Filled by mount(). */
export const recordHooks: Record<string, (...args: never[]) => unknown> = {};

export function mount(ctx: TabContext) {
  const { root, packs } = ctx;
  root.classList.add("panel-record");
  root.innerHTML = `<div class="rec-idle">
      <h1 class="screen-title">Record</h1>
      <section class="rec-route" hidden aria-label="Route to follow"></section>
      <button type="button" class="button button-quiet rec-follow">${LIVE_ICONS.route}Follow a route</button>
      <h2 class="rec-h2" id="rec-activity-label">Activity</h2>
      <div class="seg rec-activity" role="group" aria-labelledby="rec-activity-label">${ACTIVITIES.map(
        (a) => `<button type="button" class="seg-button seg-button-icon" data-activity="${a}" aria-pressed="false">${ACTIVITY_ICON[a]}<span>${ACTIVITY_LABEL[a]}</span></button>`,
      ).join("")}</div>
      <section class="rec-recent" aria-label="Your recent hikes" hidden></section>
      <div class="rec-foot">
        <div class="toast rec-toast" role="status" hidden><span class="rec-toast-text"></span><button type="button" class="live-toast-undo" hidden>Undo</button></div>
        <p class="rec-status" aria-live="polite" hidden></p>
        <button type="button" class="button button-primary rec-button" data-state="start">Start recording</button>
      </div>
    </div>`;
  const idle = root.querySelector<HTMLElement>(".rec-idle")!;
  const status = idle.querySelector<HTMLElement>(".rec-status")!;
  const startButton = idle.querySelector<HTMLButtonElement>(".rec-button")!;
  const routeBox = idle.querySelector<HTMLElement>(".rec-route")!;
  const followButton = idle.querySelector<HTMLButtonElement>(".rec-follow")!;
  const idleToast = idle.querySelector<HTMLElement>(".rec-toast")!;

  const available = recorderAvailable();
  let recording = false;
  let busy = false;
  let note = "";
  let noteCode = ""; // why Start failed, when the phone gave a reason
  let doneNote = "";
  let hikeId: string | null = null;
  let startedAt: number | null = null;
  let activity: Activity = savedActivity();
  let stats = new TrackStatsAccumulator();
  let snap: TrackStats = stats.snapshot();
  // The snapshot copies the whole series, so it is taken once per render or read, never per fix:
  // a catch-up after a reopen hours in stays linear.
  let snapDirty = false;
  const current = (): TrackStats => {
    if (snapDirty) {
      snap = stats.snapshot();
      snapDirty = false;
    }
    return snap;
  };
  let queue: Promise<void> = Promise.resolve();
  let offset = 0;
  let catchingUp = false;
  let again = false;
  let ticker: number | null = null;
  let visible = false;
  let route: LiveRoute | null = null;
  let routeKey = "";
  let previous: LiveRoute | null = null; // the route a way back replaced
  let profile: RouteProfile | null = null;
  let nav: NavFix | null = null;
  let marks: Mark[] = [];
  let lastFix: Fix | null = null;
  // The hike whose track has been read through once: until then its distance is not known.
  let readDone: string | null = null;
  // The service's count of failed writes, and whether it rose since the last fix that arrived.
  let writeErrors: number | null = null;
  let unsaved = false;
  let beats = 0;
  let live: LiveScreen | null = null;
  let idleToastTimer = 0;

  // ---- idle ---------------------------------------------------------------------------------

  let idleUndo: (() => void) | null = null;
  const say = (text: string, undo?: () => void) => {
    if (live) return live.toast(text, undo);
    idleToast.querySelector(".rec-toast-text")!.textContent = text;
    idleToast.querySelector<HTMLButtonElement>(".live-toast-undo")!.hidden = !undo;
    idleUndo = undo ?? null;
    idleToast.hidden = false;
    clearTimeout(idleToastTimer);
    idleToastTimer = window.setTimeout(() => {
      idleToast.hidden = true;
      idleUndo = null;
    }, undo ? Math.max(8000, toastMs()) : toastMs());
  };
  idleToast.querySelector(".live-toast-undo")!.addEventListener("click", () => {
    const undo = idleUndo;
    idleUndo = null;
    clearTimeout(idleToastTimer);
    idleToast.hidden = true;
    undo?.();
  });

  /** "Back by X" for a hike being followed: its time from the pack, rain from the forecast on the phone. */
  const fillBackBy = async (p: Planned) => {
    if (p.route.kind !== "hike" || !p.route.ref) return;
    const [lon, lat] = p.route.line[0] ?? [];
    const ref = p.route.ref;
    const hike = (await exploreData)?.hikes.find((x) => x.id === ref);
    if (!hike || lon === undefined) return;
    const forecast = await forecastFor(lat, lon).catch(() => null);
    const rain = recentPeriods(forecast)[0]?.rainChance ?? null;
    const line = routeBox.querySelector<HTMLElement>(".rec-backby");
    if (line && getPlanned() === p) line.innerHTML = backByHtml({ hours: hike.hours, lat, lon, rainChance: rain }, (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!));
  };

  const renderIdle = () => {
    const p = getPlanned();
    routeBox.hidden = !p;
    followButton.hidden = !!p;
    if (p) {
      const meta = p.junctionsReady
        ? `${formatDistance(p.lengthM)}, ${p.route.junctions.length === 1 ? "1 junction" : `${p.route.junctions.length} junctions`}`
        : `${formatDistance(p.lengthM)}, finding junctions`;
      routeBox.innerHTML = `<div class="rec-route-head"><p class="rec-route-label">Following</p><span class="rec-route-actions"><button type="button" class="text-button" data-rec="change-route">Change</button><button type="button" class="text-button" data-rec="clear-route">Clear</button></span></div>
        <p class="rec-route-name" data-min="13"></p><p class="rec-route-meta">${meta}</p><p class="rec-backby"></p>${routeSvg(p.route.line)}`;
      void fillBackBy(p);
      fitLine(routeBox.querySelector<HTMLElement>(".rec-route-name")!, p.route.name);
    } else routeBox.innerHTML = "";
    for (const b of idle.querySelectorAll<HTMLButtonElement>(".rec-activity .seg-button")) b.setAttribute("aria-pressed", String(b.dataset.activity === activity));
    const text = !available ? "Recording works in the CalTrails app on the phone." : note || doneNote;
    status.textContent = text;
    status.hidden = !text;
    status.dataset.tone = note ? "problem" : "";
    startButton.textContent = busy ? "Starting" : "Start recording";
    startButton.disabled = busy || !available;
  };
  // The route block is filled while Record is off screen, so its name is fitted when it shows.
  new ResizeObserver(() => {
    const name = routeBox.querySelector<HTMLElement>(".rec-route-name");
    const p = getPlanned();
    if (name && p) fitLine(name, p.route.name);
  }).observe(routeBox);
  onPlanned(() => renderIdle());

  routeBox.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-rec="clear-route"]')) {
      const was = getPlanned();
      setPlanned(null);
      if (was) say("Stopped following the route", () => setPlanned(was));
    }
    else if (t.closest('[data-rec="change-route"]')) void openRoutes();
  });
  idle.querySelector(".rec-activity")!.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-activity]");
    if (b) setActivity(b.dataset.activity as Activity);
  });

  /** Shown at once; put back as it was if the service refuses it. */
  const setActivity = async (a: Activity) => {
    const before = activity;
    activity = a;
    renderIdle();
    scheduleRender();
    if (recording) {
      try {
        const s = await Recorder.setActivity({ activity: a });
        activity = validActivity(s.activity, a);
      } catch (err) {
        activity = before;
        log("ACTIVITY_ERROR", { error: String(err) });
        say("The activity did not change. Try again.");
      }
    }
    try {
      localStorage.setItem(ACTIVITY_KEY, activity);
    } catch {
      /* a convenience only */
    }
    renderIdle();
    scheduleRender();
  };

  const openRoutes = async () => {
    let routes: RouteSummary[] = [];
    let error: string | null = null;
    try {
      routes = (await Library.listRoutes()).routes;
    } catch (err) {
      error = String(err);
    }
    const pick = await chooseRoute(routes, error);
    if (!pick) return;
    if ("importNew" in pick) {
      try {
        const r = await Library.importTrack({ asRoute: true });
        const first = r.results.find((x) => x.status !== "error" && x.kind === "route" && (x.routeId || x.id));
        if (r.cancelled) return;
        if (!first) return say("That file held no route to follow");
        await planImported((first.routeId ?? first.id)!);
      } catch (err) {
        log("ROUTE_IMPORT_ERROR", { error: String(err) });
        say("The file could not be imported");
      }
      return;
    }
    try {
      const p = await planImported(pick.routeId);
      if (!p) say("That route has too few points to follow");
    } catch (err) {
      log("ROUTE_READ_ERROR", { error: String(err) });
      say("The route could not be read");
    }
  };
  followButton.addEventListener("click", () => void openRoutes());
  const recent = mountRecent(idle.querySelector<HTMLElement>(".rec-recent")!, ctx, (t) => say(t));

  // ---- the recording ------------------------------------------------------------------------

  const elapsed = () => (recording && startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : current().totalS);

  let frame = 0;
  const scheduleRender = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  };

  // The fix handed to the screen is a new object only when a new fix came, so the map moves the
  // dot once per fix, not once per second.
  let fixFor: Fix | null = null;
  let fixView: { lat: number; lon: number; acc: number | null; brg: number | null; spd: number | null } | null = null;
  // The trail under the last fix, asked of the graph worker one question at a time.
  let trail: string | null = null;
  let trailFrom: LL | null = null;
  let trailAsking = false;
  const findTrail = (fix: Fix) => {
    const here: LL = [fix.lon, fix.lat];
    if (trailAsking || (trailFrom && dist(trailFrom, here) < TRAIL_STEP_M)) return;
    trailAsking = true;
    const hid = hikeId;
    void trailNameAt(here, fix.acc, trail)
      .then((name) => {
        if (hikeId !== hid) return;
        // A poor fix is asked about again at the next one, wherever it lands.
        trailFrom = typeof fix.acc === "number" && fix.acc <= MAX_ACCURACY_M ? here : null;
        if (name === trail) return;
        trail = name;
        scheduleRender();
      })
      .catch((err) => log("TRAIL_NAME_ERROR", { error: String(err) }))
      .finally(() => (trailAsking = false));
  };
  /** The graph's name, else the followed hike's while you are on its line (an unnamed link in it). */
  const trailNow = (fixAgeS: number): string | null => {
    if (!lastFix || fixAgeS > STALE_FIX_S) return null;
    if (trail) return trail;
    return route?.kind === "hike" && nav && !nav.offRoute && nav.offM !== null && nav.offM <= 20 && (lastFix.acc ?? Infinity) <= 30 ? route.name : null;
  };

  const render = () => {
    if (recording && !live) showLive();
    if (!recording && live) hideLive();
    if (!live) return renderIdle();
    live.setBusy(busy ? "Stopping" : null);
    const st = current();
    const fixAgeS = lastFix ? (Date.now() - lastFix.t) / 1000 : 0;
    const problem = note || (unsaved ? "New points are not being saved" : fixAgeS > STALE_FIX_S ? `Last GPS fix was ${formatDuration(fixAgeS)} ago` : "");
    if (lastFix !== fixFor) {
      fixFor = lastFix;
      fixView = lastFix && { lat: lastFix.lat, lon: lastFix.lon, acc: lastFix.acc, brg: lastFix.brg, spd: lastFix.spd };
    }
    if (recording && visible && lastFix && !catchingUp) findTrail(lastFix);
    live.render({
      trail: trailNow(fixAgeS),
      nowMs: Date.now(),
      elapsedS: elapsed(),
      stats: st,
      route,
      profile,
      nav,
      activity,
      marks,
      fix: fixView,
      car: st.series.length ? [st.series[0].lon, st.series[0].lat] : null,
      status: problem || (lastFix === null ? "Waiting for the first GPS fix" : ""),
      problem: !!problem,
    });
  };

  // The idle block leaves the page while the live screen shows, so the screen holds one Record
  // button and one set of numbers (gate-2.8 and the phone gates find them by class).
  const showLive = () => {
    root.classList.add("is-live");
    idle.remove();
    live = new LiveScreen(root, packs, {
      stop: () => void askStop(),
      activity: () => void pickActivity(),
      waypoint: () => void waypoint(),
      photo: () => void photo(),
      wayBack: () => void wayBack(),
      nearby: () => void nearby(),
      unfollow: () => void unfollow(),
    });
  };

  const hideLive = () => {
    live?.destroy();
    live = null;
    root.classList.remove("is-live");
    root.prepend(idle);
    void recent.refresh();
  };

  /** Pushes a fix into the stats once its terrain tile is loaded, after every fix before it. */
  const push = (fix: TrackFix) => {
    const target = stats;
    // Each fix is its own step: one that fails is logged and the queue goes on with the next.
    queue = queue.then(async () => {
      try {
        const sampler = await terrainSampler();
        let terrain: number | null = null;
        if (sampler && isGood(fix)) {
          if (sampler.at(fix.lat, fix.lon) === null) await sampler.ensure(fix.lat, fix.lon).catch(() => {});
          terrain = sampler.at(fix.lat, fix.lon);
        }
        target.push(fix, terrain);
        if (target === stats) snapDirty = true;
      } catch (err) {
        log("STATS_FIX_ERROR", { t: fix.t, error: String(err) });
      }
    });
    return queue;
  };

  const resetStats = (start: number | null) => {
    stats = new TrackStatsAccumulator({ startedAt: start });
    snap = stats.snapshot();
    snapDirty = false;
    queue = Promise.resolve();
    offset = 0;
    lastFix = null;
    trail = null;
    trailFrom = null;
    readDone = null;
    writeErrors = null;
    unsaved = false;
  };

  const noteWrites = (count: number) => {
    if (writeErrors !== null && count > writeErrors) {
      unsaved = true;
      scheduleRender();
    }
    writeErrors = count;
  };

  /** The route the service follows, drawn here; its profile from the terrain pack. */
  const useRoute = (next: LiveRoute | null, key: string) => {
    route = next;
    routeKey = key;
    profile = null;
    if (next) {
      const mine = next;
      void profileFor(next.line).then((p) => {
        if (route === mine) {
          profile = p;
          scheduleRender();
        }
      });
    }
    scheduleRender();
  };
  const keyOf = (r: { kind: string; ref: string | null; name: string } | null) => (r ? `${r.kind}|${r.ref ?? ""}|${r.name}` : "");

  /** Takes in what the service says: route, activity, off route. Fetches a route line it has not drawn. */
  const applyState = async (s: NavState) => {
    nav = { progressM: s.progressM, offM: s.offM, offRoute: s.offRoute, next: s.next };
    activity = validActivity(s.activity, activity);
    const key = keyOf(s.route);
    if (key !== routeKey) {
      if (!s.route) useRoute(null, "");
      else {
        try {
          const { route: full } = await Recorder.routeLine();
          if (full) useRoute(toLive({ route: full }), keyOf(full));
        } catch (err) {
          log("ROUTE_LINE_ERROR", { error: String(err) });
        }
      }
    }
    scheduleRender();
  };

  const readMarks = async () => {
    const hid = hikeId;
    if (!hid) return;
    try {
      const got = (await Recorder.readMarks({ hikeId: hid })).marks;
      if (hikeId === hid) marks = got;
    } catch {
      /* a stand-in or an older plugin without marks */
    }
  };

  const readNew = async (reason: string) => {
    const s = await Recorder.status();
    setClock24(s.clock24);
    setPowerSave(s.powerSave);
    recording = s.recording;
    startedAt = s.startedAt ?? (s.recording && s.hikeId === hikeId ? startedAt : null);
    if (!s.recording || !s.hikeId) return;
    if (hikeId !== s.hikeId) {
      // A recording found running (app reopened mid-hike) is read from its first byte.
      hikeId = s.hikeId;
      resetStats(s.startedAt);
      void readMarks();
    }
    noteWrites(s.writeErrors);
    let lines = 0;
    for (;;) {
      const read = await Recorder.readSince({ byteOffset: offset, hikeId: s.hikeId });
      for (const raw of read.text.split("\n")) {
        if (!raw) continue;
        try {
          const fix = JSON.parse(raw) as Fix;
          lastFix = fix;
          void push(fix);
          lines++;
        } catch {
          log("BAD_LINE", { at: offset, raw: raw.slice(0, 80) });
        }
      }
      offset = Math.max(offset, read.nextOffset);
      if (!read.more) break;
    }
    await queue;
    if (hikeId === s.hikeId) readDone = s.hikeId;
    try {
      await applyState(await Recorder.navState());
    } catch {
      /* a stand-in without navigation */
    }
    log("READ", { reason, to: offset, lines, fixes: s.fixes });
  };

  const catchUp = async (reason: string): Promise<void> => {
    if (catchingUp) {
      again = true;
      return;
    }
    catchingUp = true;
    try {
      await readNew(reason);
    } catch (err) {
      log("READ_ERROR", { error: String(err) });
    } finally {
      catchingUp = false;
      tick();
      scheduleRender();
    }
    if (again) {
      again = false;
      await catchUp("again");
    }
  };

  const onFix = (fix: Fix & { nav?: NavFix | null }) => {
    // While Start runs, the read that follows it takes every line from the file.
    if (busy && !recording) return;
    // A fix means the service is recording: a new hike, or a status read that raced the start.
    if (!hikeId || fix.hikeId !== hikeId || !recording) {
      void catchUp(recording ? "new hike" : "fix while idle");
      return;
    }
    unsaved = false;
    if (fix.start === offset) {
      offset = fix.bytes;
      lastFix = fix;
      if (fix.nav !== undefined) nav = fix.nav;
      void push(fix).then(scheduleRender);
    } else if (fix.start > offset) void catchUp("gap");
    scheduleRender();
  };

  const onNav = (e: NavEvent & { state: NavState }) => {
    log("NAV_EVENT", { type: e.type, offM: e.offM ?? null });
    if (e.type === "mark") void readMarks().then(scheduleRender);
    if (e.state) void applyState(e.state);
  };

  const tick = () => {
    const on = recording && visible;
    if (on && ticker === null)
      ticker = window.setInterval(() => {
        scheduleRender();
        // A failed write sends no fix, so the count is asked for.
        if (++beats % 5 === 0) void Recorder.status().then((s) => s.hikeId === hikeId && noteWrites(s.writeErrors)).catch(() => {});
      }, 1000);
    if (!on && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  };

  /** Waits a few seconds for a plan's junctions, so the service starts with them. */
  const settledPlan = (): Promise<Planned | null> =>
    new Promise((resolve) => {
      const p = getPlanned();
      if (!p || p.junctionsReady) return resolve(p);
      const timer = setTimeout(() => {
        unsub();
        resolve(getPlanned());
      }, 5000);
      const unsub = onPlanned((q) => {
        if (!q || q.junctionsReady) {
          clearTimeout(timer);
          unsub();
          resolve(q);
        }
      });
    });

  const navOptions = () => {
    const s = getSettings();
    return { voice: s.voice, units: s.units };
  };

  /** Shared by Start and the gate's replay: the live screen comes up the same way for both. */
  const begin = async (run: (route: NavRoute | null) => Promise<{ hikeId: string }>) => {
    if (busy || !available || recording) return null;
    busy = true;
    note = "";
    noteCode = "";
    doneNote = "";
    renderIdle();
    try {
      const plan = await settledPlan();
      const id = await run(plan?.route ?? null);
      hikeId = id.hikeId;
      resetStats(Date.now());
      writeErrors = 0;
      startedAt = Date.now();
      recording = true;
      marks = [];
      nav = null;
      previous = null;
      useRoute(plan ? toLive(plan) : null, plan ? keyOf(plan.route) : "");
      setPlanned(null);
      // Started before the junctions were found: they go to the recording once they are.
      if (plan && !plan.junctionsReady) {
        const draft = plan.route;
        const hid = hikeId;
        const stop = onPlanFinished((d, done) => {
          if (d.line !== draft.line) return;
          stop();
          if (!recording || hikeId !== hid || routeKey !== keyOf(draft)) return;
          void Recorder.setRoute({ route: done.route })
            .then((st) => {
              if (hikeId !== hid) return;
              useRoute(toLive(done), keyOf(done.route));
              return applyState(st);
            })
            .catch((err) => log("LATE_JUNCTIONS_ERROR", { error: String(err) }));
        });
      }
      log("START", { hikeId, route: plan?.route.name ?? null, junctions: plan?.route.junctions.length ?? 0, activity });
      return id;
    } catch (err) {
      note = errorText(err);
      noteCode = String((err as { code?: string })?.code ?? "");
      log("REC_ERROR", { error: String(err) });
      throw err;
    } finally {
      busy = false;
      tick();
      scheduleRender();
      void catchUp("start");
    }
  };

  const start = () =>
    begin((r) => Recorder.start({ hikeId: newHikeId(), activity, route: r, ...navOptions() })).catch(() => {});

  // Phase 4: a hike just recorded opens its summary on the You tab; a debug replay never does.
  // Kept by id, so a replay stopped some other way (a gate, through the plugin) leaves nothing
  // behind that could hold back the next real hike's summary.
  const replayIds = new Set<string>();
  const replay = (opts: ReplayOptions) =>
    begin(async (r) => {
      const o: ReplayOptions = { activity, ...navOptions(), ...opts };
      if (o.route === undefined) o.route = r;
      const id = await Recorder.replay(o);
      replayIds.add(id.hikeId);
      return id;
    });

  const stop = async (discard = false) => {
    if (busy || !recording) return;
    busy = true;
    note = "";
    scheduleRender();
    try {
      const done = await Recorder.stop();
      log("STOP", done);
      recording = false;
      doneNote = "Hike saved to the You tab";
      // A recording too short to be a hike goes to the trash, never to the You list (B3).
      if (discard) {
        replayIds.delete(done.hikeId);
        try {
          await Library.deleteTrack({ hikeId: done.hikeId });
          doneNote = "Recording discarded";
          log("DISCARD", { hikeId: done.hikeId });
        } catch (err) {
          log("DISCARD_ERROR", { error: String(err) });
        }
      }
      if (hikeId) keepPrevious(hikeId, null);
      useRoute(null, "");
      releaseGraph();
      // The You tab answers with the hike summary (you/index.ts mount, you/summary.ts).
      if (!discard && !replayIds.delete(done.hikeId)) window.dispatchEvent(new CustomEvent("sb-hike-saved", { detail: { hikeId: done.hikeId } }));
    } catch (err) {
      note = "The recording did not stop. Try again.";
      noteCode = "";
      log("REC_ERROR", { error: String(err) });
    } finally {
      busy = false;
      tick();
      render();
    }
  };

  /** Stop opens a confirm first; only Stop and save in it ends the recording. */
  let confirming: ReturnType<typeof confirmStop> | null = null;
  let asking = false;
  /** A discard is offered only when the whole track was read and it and the service both call it short. */
  const knownDistance = async (): Promise<number> => {
    const hid = hikeId;
    if (!hid || readDone !== hid) return Infinity;
    let native = 0;
    try {
      native = (await Recorder.navState()).stats?.distanceM ?? 0;
    } catch {
      /* a stand-in without navigation */
    }
    return Math.max(native, current().distanceM);
  };
  const askStop = async () => {
    if (busy || !recording || confirming || asking) return;
    asking = true;
    const distance = await knownDistance();
    asking = false;
    if (busy || !recording) return;
    confirming = confirmStop(distance);
    const answer = await confirming.done;
    confirming = null;
    if (answer) await stop(answer === "discard");
  };

  startButton.addEventListener("click", () => void start());

  // ---- the live controls ----------------------------------------------------------------------

  // Each control ignores taps while its own call runs (Phase 3 board), and a sheet open over the
  // screen takes every tap until it closes.
  const running = new Set<string>();
  const once = async (key: string, fn: () => Promise<void>) => {
    if (running.has(key)) return;
    running.add(key);
    try {
      await fn();
    } finally {
      running.delete(key);
    }
  };

  const pickActivity = async () => {
    if (sheetOpen()) return;
    const a = await chooseActivity(activity);
    if (a && a !== activity) await setActivity(a);
  };

  const setRoute = async (next: Planned | null, keepOld: boolean) => {
    const s = await Recorder.setRoute({ route: next?.route ?? null });
    if (!keepOld) previous = null;
    useRoute(next ? toLive(next) : null, next ? keyOf(next.route) : "");
    await applyState(s);
  };

  const navOf = (r: LiveRoute | null): NavRoute | null => (r ? { kind: r.kind, ref: r.ref, name: r.name, line: r.line, junctions: r.junctions } : null);

  /** Way back shows on at the tap; if the service refuses, it goes back off and says why. */
  /** The route a way back replaced, kept on the page for the hike, so a reload still finds it. */
  const PRE_KEY = (hid: string) => `sb.record.prewayback.${hid}`;
  const keepPrevious = (hid: string, r: LiveRoute | null) => {
    previous = r;
    try {
      if (r) localStorage.setItem(PRE_KEY(hid), JSON.stringify(navOf(r)));
      else localStorage.removeItem(PRE_KEY(hid));
    } catch {
      /* page memory still holds it */
    }
  };
  const findPrevious = (hid: string): LiveRoute | null => {
    if (previous) return previous;
    try {
      const raw = JSON.parse(localStorage.getItem(PRE_KEY(hid)) ?? "null") as NavRoute | null;
      return raw && Array.isArray(raw.line) && raw.line.length > 1 ? toLive({ route: raw }) : null;
    } catch {
      return null;
    }
  };

  /** Once per session, when routes come without junctions because the pack has no usable graph. */
  let saidNoGraph = false;
  const noteGraph = () => {
    if (saidNoGraph || !graphMissing()) return;
    saidNoGraph = true;
    say("Junctions are not shown: the maps are missing their path network.");
  };

  /** Way back shows on at the tap; if the service refuses, it goes back off and says why. */
  const wayBack = () =>
    once("wayback", async () => {
      const hid = hikeId;
      if (!hid) return;
      const leaving = route?.kind === "wayback";
      live?.setControl("wayback", { busy: true, pressed: !leaving });
      try {
        if (leaving) {
          // Back to the route the way back replaced; with none known, following simply stops.
          const back = findPrevious(hid);
          if (!back) return await unfollow();
          const st = await Recorder.setRoute({ route: navOf(back) });
          if (hikeId !== hid) return;
          keepPrevious(hid, null);
          useRoute(back, keyOf(back));
          await applyState(st);
          return;
        }
        const good = current().series;
        const p = good.length >= 2 ? await wayBackRoute(good, hid) : null;
        if (hikeId !== hid || !recording) return;
        if (!p) {
          live?.setControl("wayback", { pressed: false });
          return say("Walk a little first; there is no track to follow back yet.");
        }
        const was = route;
        const st = await Recorder.setRoute({ route: p.route });
        if (hikeId !== hid) return;
        keepPrevious(hid, was);
        useRoute(toLive(p), keyOf(p.route));
        await applyState(st);
        noteGraph();
      } catch (err) {
        log("WAYBACK_ERROR", { error: String(err) });
        live?.setControl("wayback", { pressed: leaving });
        say(leaving ? "The route did not come back. Try again." : "The way back could not be set. Try again.");
      } finally {
        live?.setControl("wayback", { busy: false });
        scheduleRender();
      }
    });

  /** Ends following mid-hike; the recording goes on, and Undo brings the route back. */
  const unfollow = () =>
    once("unfollow", async () => {
      const hid = hikeId;
      const was = route;
      if (!hid || !was) return;
      const before = was.kind === "wayback" ? findPrevious(hid) : null;
      try {
        const st = await Recorder.setRoute({ route: null });
        if (hikeId !== hid) return;
        keepPrevious(hid, null);
        useRoute(null, "");
        await applyState(st);
        live?.toast(
          was.kind === "wayback" ? "Way back is off" : "Stopped following the route",
          () => {
            if (hikeId !== hid) return;
            void Recorder.setRoute({ route: navOf(was) })
              .then((s) => {
                if (hikeId !== hid) return;
                keepPrevious(hid, before);
                useRoute(was, keyOf(was));
                return applyState(s);
              })
              .catch(() => say("The route before did not come back. Try again."));
          },
        );
      } catch (err) {
        log("UNFOLLOW_ERROR", { error: String(err) });
        say("The route did not stop. Try again.");
      }
    });

  const nearby = () =>
    once("nearby", async () => {
      if (sheetOpen()) return;
      const hid = hikeId;
      const data = await exploreData;
      const here: [number, number] | null = lastFix ? [lastFix.lon, lastFix.lat] : route ? route.line[0] : null;
      if (!data || !here) return say("Nearby hikes need your position first");
      live?.setControl("nearby", { busy: true });
      let list;
      try {
        list = await nearbyHikes(data.hikes, here, route?.kind === "hike" ? route.ref : null);
      } finally {
        live?.setControl("nearby", { busy: false });
      }
      if (hikeId !== hid || !recording) return;
      const pick = await chooseNearby(list, route?.name ?? null);
      if (!pick || hikeId !== hid || !recording) return;
      const was = route;
      live?.setControl("nearby", { busy: true });
      try {
        const p = await routeToNearby(pick, here);
        if (hikeId !== hid || !recording) return;
        await setRoute(p, false);
        if (hid) keepPrevious(hid, null);
        noteGraph();
        // A switch can be taken back: Undo restores the route followed before.
        live?.toast(`Following ${pick.h.name}`, () => {
          if (hikeId !== hid) return;
          void Recorder.setRoute({ route: navOf(was) })
            .then((st) => {
              if (hikeId !== hid) return;
              useRoute(was, keyOf(was));
              return applyState(st);
            })
            .catch(() => say("The route before did not come back. Try again."));
        });
      } catch (err) {
        log("NEARBY_ERROR", { error: String(err) });
        say("That hike could not be followed. Try again.");
      } finally {
        live?.setControl("nearby", { busy: false });
      }
    });

  const unWaypoint = async (id: string | null, m: Mark) => {
    if (!id) return;
    try {
      const r = await Recorder.removeWaypoint({ hikeId: id, t: m.t });
      if (r.removed) marks = marks.filter((x) => x !== m);
      say(r.removed ? `${m.name} removed` : "The waypoint was not found");
    } catch (err) {
      say("The waypoint was not removed. Try again.");
      log("WAYPOINT_ERROR", { error: String(err) });
    }
    scheduleRender();
  };

  const waypoint = () =>
    once("waypoint", async () => {
      try {
        const m = await Recorder.addWaypoint();
        marks = [...marks, m];
        live?.confirm("waypoint", m.name);
        // A mistap is undone from the toast for 8 s; after that, from the hike page (B4).
        const id = hikeId;
        live?.toast(`${m.name} saved`, () => void unWaypoint(id, m), 8000);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        say(code === "NO_FIX" ? "No GPS fix yet. Try again in a moment." : "The waypoint was not saved. Try again.");
        log("WAYPOINT_ERROR", { error: String(err) });
      }
      scheduleRender();
    });

  const photo = (debugJpegBase64?: string) =>
    once("photo", async () => {
      try {
        const r = await Recorder.takePhoto(debugJpegBase64 ? { debugJpegBase64 } : {});
        // Leaving the camera without a photo is your own choice: nothing to say about it.
        if (!r.cancelled && r.mark) {
          marks = [...marks, r.mark];
          live?.confirm("photo", r.mark.name);
        }
      } catch (err) {
        const code = (err as { code?: string })?.code;
        say(code === "NO_FIX" ? "No GPS fix yet. Try again in a moment." : "The photo was not saved. Try again.");
        log("PHOTO_ERROR", { error: String(err) });
      }
      scheduleRender();
    });

  // ---- lifecycle ------------------------------------------------------------------------------

  /** Back from Android's settings: a location note that no longer holds goes. */
  const recheckLocation = async () => {
    const code = noteCode;
    if (code !== "DENIED" && code !== "LOCATION_OFF") return;
    const s = await Recorder.status().catch(() => null);
    // The status cannot read the phone's location switch, so that note goes on any return; Start says it again.
    if (noteCode !== code || (code === "DENIED" && s?.location !== "precise")) return;
    note = "";
    noteCode = "";
    renderIdle();
  };

  onUnitsChange(() => {
    renderIdle();
    scheduleRender();
  });
  let lastOptions = JSON.stringify(navOptions());
  onSettingsChange(() => {
    const now = JSON.stringify(navOptions());
    if (now === lastOptions) return;
    lastOptions = now;
    // Through a promise, so a plugin without the method (an older build, a gate's stand-in) only logs.
    if (recording)
      void Promise.resolve()
        .then(() => Recorder.setNavOptions(navOptions()))
        .catch((err) => log("NAV_OPTIONS_ERROR", { error: String(err) }));
  });
  renderIdle();

  Object.assign(recordHooks, {
    state: () => ({
      tab: document.querySelector('.tab[aria-selected="true"]')?.id.replace("tab-", "") ?? null,
      recording,
      routeName: route?.name ?? getPlanned()?.route.name ?? null,
      routeKind: route?.kind ?? getPlanned()?.route.kind ?? null,
      junctions: route?.junctions.length ?? getPlanned()?.route.junctions.length ?? 0,
      offRoute: !!(route && nav?.offRoute),
      progressM: nav?.progressM ?? null,
      sheet: sheetOpen(),
      stats: (() => { const c = current(); return { distanceM: c.distanceM, climbM: c.climbM, movingS: c.movingS }; })(),
      marks: marks.length,
      activity,
      next: live?.state().next ?? null,
      banner: live?.state().banner ?? null,
      toast: live ? live.state().toast : idleToast.hidden ? null : idleToast.querySelector(".rec-toast-text")!.textContent,
      feedback: live?.state().feedback ?? null,
      status: live ? (note || null) : status.hidden ? null : status.textContent,
    }),
    replay: (opts: ReplayOptions) => replay(opts),
    /** The Stop button's flow in one call: opens the confirm and presses Stop and save. */
    stop: async () => {
      void askStop();
      for (let i = 0; i < 40 && !confirming; i++) await new Promise((r) => setTimeout(r, 25));
      confirming?.stop();
      for (let i = 0; i < 200 && recording; i++) await new Promise((r) => setTimeout(r, 25));
      return { recording };
    },
    /** Only opens the confirm, for a capture of it. */
    confirmStop: async () => {
      void askStop();
      await new Promise((r) => setTimeout(r, 300));
      return { sheet: sheetOpen() };
    },
    wayBack: async () => {
      await wayBack();
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      return { routeKind: route?.kind ?? null, routeName: route?.name ?? null };
    },
    openNearby: async () => {
      void nearby();
      await new Promise((r) => setTimeout(r, 300));
      return { sheet: sheetOpen() };
    },
    openActivity: async () => {
      void pickActivity();
      await new Promise((r) => setTimeout(r, 300));
      return { sheet: sheetOpen() };
    },
    openRouteList: async () => {
      ctx.show("record");
      void openRoutes();
      for (let i = 0; i < 40 && sheetOpen() !== "routes"; i++) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 300));
      return { sheet: sheetOpen() };
    },
    closeSheet: async () => {
      closeSheet();
      await new Promise((r) => setTimeout(r, 100));
      return { sheet: sheetOpen() };
    },
    waypoint: async () => {
      await waypoint();
      return { marks: marks.length, toast: live?.toastText() ?? null, feedback: live?.feedback() ?? null };
    },
    photo: async (debugJpegBase64?: string) => {
      await photo(debugJpegBase64);
      return { marks: marks.length, toast: live?.toastText() ?? null, feedback: live?.feedback() ?? null };
    },
    liveStats: async () => {
      await queue;
      const s = stats.snapshot();
      return { distanceM: s.distanceM, climbM: s.climbM, movingS: s.movingS, fixes: s.fixes, goodFixes: s.goodFixes, elevationSource: s.elevationSource };
    },
    /** Hides any toast now, so the next capture shows only its own state. */
    dismissToast: () => {
      live?.hideToast();
      live?.resetFeedback();
      clearTimeout(idleToastTimer);
      idleToast.hidden = true;
      return true;
    },
    mapIdle: async () => {
      await live?.map.ready;
      await live?.map.idle();
      return true;
    },
  });

  if (!available) return;
  ctx.onShow(() => {
    visible = true;
    live?.map.resize();
    if (!recording) void recent.refresh();
    void catchUp("show");
  });
  ctx.onHide(() => {
    visible = false;
    tick();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void recheckLocation();
    void catchUp("visible");
  });
  void Recorder.addListener("fix", onFix);
  void Promise.resolve()
    .then(() => Recorder.addListener("nav", onNav))
    .catch(() => {});
  void catchUp("load");
}
