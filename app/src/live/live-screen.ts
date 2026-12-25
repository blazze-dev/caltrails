// The live screen (Phase 3): the Record tab while a hike records. Above everything, the name of
// the trail you are on, when the pack is sure of it. Then it holds exactly the six items
// of PLAN.md's "see myself hiking" (the dot with heading, accuracy and breadcrumb; the elevation
// strip with climb left and distance left; time back at the car and the turn-around time against
// sunset; the next junction and its turn; the off-route alert; the lock-screen stats, which the
// service draws), the recording's numbers, and the controls HANDOFF section 6 names: activity
// type, waypoint, photo, way back to the start, nearby hikes, and Stop. Nothing more.
//
// Order follows what a hiker acts on (Phase 3 board): the next junction, loudest; then what is
// left (distance, climb, back at the car, sunset); the profile; then what is done (time,
// distance, climb, pace), smaller. Waypoint, Photo, Way back and Nearby sit in a dock above the
// tab bar while the body scrolls under it; Stop sits at the end of the body, well clear of them.
//
// It only draws. record/record-tab.ts owns the recorder, the stats and the route, and calls
// render() with everything; the service decides off route and progress (recorder.ts contract).
import type { Packs } from "../packs/loader";
import type { Activity, Junction, Mark, NavFix } from "../recorder";
import { textZoom } from "../shared/text-zoom";
import { distanceParts, elevationParts, formatClock, formatDistance, formatDuration, paceParts, speedParts, type Parts, type TrackStats } from "../shared";
import { sunTimes } from "../trail/sun";
import { HeadingTracker, carLines, courseAlong, eta, isDark, pathFacts, positionAfter, routeAhead, type Heading } from "./eta";
import { fitLine } from "./fit";
import { bearing, cumulative, dist, pointAt, type LL } from "./geo";
import { LIVE_ICONS, turnIcon } from "./icons";
import { LiveMap } from "./live-map";
import type { RouteProfile } from "./nav";
import { climbToEach, indexAt, isOutAndBack } from "./route";
import { sunsetText } from "./sunset-text";
import { linesWithFix, startedAway } from "./car-place";
import { drawStrip, type StripMarks } from "./strip";

export const ACTIVITY_LABEL: Record<Activity, string> = { hike: "Hike", walk: "Walk", run: "Run", bike: "Bike", ride: "Ride" };
// One line icon per activity, on the app's 24 px grid in currentColor. Ride is on horseback.
const actSvg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
export const ACTIVITY_ICON: Record<Activity, string> = {
  // A peak with a smaller one behind it.
  hike: actSvg('<path d="M2 20 9 8l4 6 2-3 7 9z"/><path d="m7.5 10.5 1.5 1.5 1.5-1.5"/>'),
  // A figure mid-stride.
  walk: actSvg('<circle cx="13" cy="4" r="1.8"/><path d="m10 21 2.5-6.5L15 17v4"/><path d="m12.5 14.5.5-6.5-3.5 2-1 3.5"/><path d="m13 8 2.5 3 2.5 1"/>'),
  // A figure leaning into a run.
  run: actSvg('<circle cx="15" cy="4" r="1.8"/><path d="m5 21 4-4.5 2.5 1L14 13"/><path d="M14 13 12 8.5 8 9.5 6 12.5"/><path d="m12 8.5 3.5 1.5 1.5 3.5 3 .5"/><path d="m14 13 3 2.5-1 5"/>'),
  // A bicycle.
  bike: actSvg('<circle cx="5.5" cy="16.5" r="3.5"/><circle cx="18.5" cy="16.5" r="3.5"/><path d="M5.5 16.5 9 9h6.5l3 7.5"/><path d="m9 9 3.5 7.5 3-7.5"/><path d="M8 6h3M15 6.5h2.5"/>'),
  // A horse's head and mane.
  ride: actSvg('<path d="M18 21c0-6 1-10-3-14l-.5-4-2.5 3H10L3.5 13a2 2 0 0 0 2.5 3l3.5-1.5c1 2 .5 4-1 6.5"/><circle cx="10.5" cy="9.5" r="0.75" fill="currentColor"/>'),
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** A number and its unit from units.ts: a no-break space between them, none before a unit that starts with a slash. */
export const parts = (p: Parts) => `${esc(p.value)}${p.unit.startsWith("/") ? "" : " "}<span class="rec-unit">${esc(p.unit)}</span>`;
/** A clock time, or a dash-free blank for a time that cannot be (never a throw mid-render). */
const clock = (ms: number) => (Number.isFinite(ms) ? formatClock(ms) : "");
/** How long a toast or a control's confirmation stays; a headless gate holds them longer to shoot them at every width. */
export const toastMs = () => (globalThis as { __sbToastMs?: number }).__sbToastMs ?? 3500;
const feedbackMs = () => (globalThis as { __sbFeedbackMs?: number }).__sbFeedbackMs ?? 1500;

/** The route being followed, as the screen needs it. */
export type LiveRoute = {
  kind: "hike" | "route" | "wayback";
  ref: string | null;
  name: string;
  line: LL[];
  junctions: Junction[];
  lengthM: number;
};

export type LiveView = {
  nowMs: number;
  elapsedS: number;
  stats: TrackStats;
  route: LiveRoute | null;
  profile: RouteProfile | null;
  nav: NavFix | null;
  activity: Activity;
  marks: Mark[];
  fix: { lat: number; lon: number; acc: number | null; brg: number | null; spd: number | null } | null;
  /** The recording's first fix: where the car is. */
  car: LL | null;
  /** The trail you are on, or null when the pack is not sure. */
  trail: string | null;
  status: string;
  /** The status says something is wrong, not only that it is waiting. */
  problem: boolean;
};

export type LiveActions = {
  stop(): void;
  activity(): void;
  waypoint(): void;
  photo(): void;
  wayBack(): void;
  nearby(): void;
  unfollow(): void;
};

/** Dock taps this soon after the screen appears are the second half of a double tap on Start. */
const DOCK_SETTLE_MS = 700;

const TURN_WORDS: Record<Junction["turn"], string> = {
  straight: "Straight on",
  "bear-left": "Bear left",
  "bear-right": "Bear right",
  left: "Turn left",
  right: "Turn right",
  "sharp-left": "Sharp left",
  "sharp-right": "Sharp right",
};

/**
 * A junction in two lines at most: the distance and the turn ("0.52 mi", "Bear left"), then the
 * trail it goes onto ("onto Alta Ave Trail"), which is one line fitted by fit.ts: smaller, then
 * cut after a whole word with an ellipsis.
 */
export function junctionText(j: Junction): { turn: string; onto: string | null } {
  const onto = j.onto ? (j.turn === "straight" ? `along ${j.onto}` : `onto ${j.onto}`) : null;
  return { turn: TURN_WORDS[j.turn], onto };
}

/** "3 h 41 min before sunset", "25 min after sunset". */
const PLACE_KEY = "switchback.startedAway";
// Storage can be refused; the car's place is then worked out from the route alone.
function readPlace(): string | null {
  try {
    return localStorage.getItem(PLACE_KEY);
  } catch {
    return null;
  }
}
let kept = "";
function keepPlace(value: string): void {
  if (value === kept) return;
  try {
    localStorage.setItem(PLACE_KEY, value);
    kept = value;
  } catch {
    /* asked again at the next reading */
  }
}

export class LiveScreen {
  readonly el: HTMLElement;
  readonly map: LiveMap;
  private shown: { route: LiveRoute | null; marks: number; track: number; fix: unknown; texts: Map<HTMLElement, string> } = { route: null, marks: -1, track: -1, fix: null, texts: new Map() };
  private toastTimer = 0;
  private feedbackTimers = new Map<string, number>();
  private resize: ResizeObserver;
  private last: LiveView | null = null;
  private zoom = 1;
  private along: { route: LiveRoute | null; tracker: HeadingTracker; advised: boolean } = { route: null, tracker: new HeadingTracker(), advised: false };
  private cum: { line: LL[]; at: number[] } = { line: [], at: [] };
  private undo: (() => void) | null = null;
  private readonly mountedAt = performance.now();

  constructor(host: HTMLElement, packs: Packs, private act: LiveActions) {
    this.el = document.createElement("div");
    this.el.className = "live";
    const control = (k: string, icon: string, label: string, extra = "") =>
      `<button type="button" class="live-control" data-live="${k}"${extra}><span class="live-control-icon">${icon}</span><span class="live-control-label">${label}</span></button>`;
    this.el.innerHTML = `
      <div class="live-map-wrap">
        <div class="map live-map"></div>
        <div class="live-banner" role="alert" hidden>${LIVE_ICONS.alert}<span class="live-banner-text" data-min="14"></span></div>
        <button type="button" class="map-button live-follow" aria-label="Follow my position" hidden>${LIVE_ICONS.follow}</button>
        <p class="live-on" hidden><span class="live-on-pill"><span class="live-on-text" data-min="13"></span></span></p>
      </div>
      <div class="live-body">
        <p class="rec-status" aria-live="polite" hidden></p>
        <div class="live-next" hidden>
          <span class="live-next-icon"></span>
          <span class="live-next-text">
            <span class="live-next-line"><span class="live-next-dist"></span><span class="live-next-turn"></span></span>
            <span class="live-next-onto" data-min="15"></span>
          </span>
        </div>
        <section class="live-ahead" aria-label="What is left">
          <div class="live-figs">
            <p class="live-fig"><span class="live-fig-v" data-v="fig1" data-key-figure></span></p>
            <p class="live-fig"><span class="live-fig-v" data-v="fig2"></span></p>
          </div>
          <p class="live-turn-passed" data-row="passed" hidden>Turnaround time has passed</p>
          <p class="live-eta" data-row="back"><span class="live-eta-label" data-v="back-label">Back at the car</span><span class="live-eta-value" data-v="back"></span></p>
          <p class="live-eta-sub" data-row="gap" data-v="sunset-gap"></p>
          <p class="live-eta" data-row="start" hidden><span class="live-eta-label" data-v="start-label">Back at the car</span><span class="live-eta-value" data-v="start-at"></span></p>
          <p class="live-eta-sub" data-row="start-gap" data-v="start-gap" hidden></p>
          <p class="live-eta" data-row="back-now" hidden><span class="live-eta-label">Turn back now: at the car</span><span class="live-eta-value" data-v="back-now"></span></p>
          <p class="live-eta" data-row="turn"><span class="live-eta-label">Recommended turnaround</span><span class="live-eta-value" data-v="turn"></span></p>
          <p class="live-eta" data-row="car-by"><span class="live-eta-label">At the car by</span><span class="live-eta-value" data-v="car-by"></span></p>
        </section>
        <section class="live-strip" aria-label="Elevation">
          <h2 class="live-strip-title" data-min="13"></h2>
          <svg class="live-strip-svg" aria-hidden="true"></svg>
          <button type="button" class="text-button live-unfollow" hidden>Stop following</button>
        </section>
        <section class="live-done" aria-label="So far">
          <div class="live-done-head">
            <span class="rec-value live-time" data-v="time">0:00</span>
            <button type="button" class="live-activity" aria-label="Activity"><span class="live-activity-label"></span>${LIVE_ICONS.chevron}</button>
          </div>
          <dl class="live-stats">
            <div><dt>Distance</dt><dd class="rec-value" data-v="dist"></dd></div>
            <div><dt>Climb</dt><dd class="rec-value" data-v="climb"></dd></div>
            <div><dt data-v="pace-label">Pace</dt><dd class="rec-value" data-v="pace"></dd></div>
          </dl>
        </section>
      </div>
      <div class="live-dock">
        <button type="button" class="button button-stop rec-button live-stop" data-state="stop">Stop recording</button>
        ${control("waypoint", LIVE_ICONS.waypoint, "Waypoint")}
        ${control("photo", LIVE_ICONS.photo, "Photo")}
        ${control("wayback", LIVE_ICONS.wayBack, "Way back", ' aria-pressed="false"')}
        ${control("nearby", LIVE_ICONS.nearby, "Nearby")}
        <div class="toast live-toast" role="status" hidden><span class="live-toast-text"></span><button type="button" class="live-toast-undo" hidden>Undo</button></div>
      </div>`;
    host.append(this.el);
    this.map = new LiveMap(this.el.querySelector(".live-map")!, packs, this.el.querySelector(".live-follow")!);
    this.el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest(".live-toast-undo")) {
        const run = this.undo;
        this.hideToast();
        run?.();
        return;
      }
      if (t.closest(".live-activity")) return this.act.activity();
      if (t.closest(".live-unfollow")) return this.act.unfollow();
      // A real tap has a detail count; a keyboard press does not and is never held back.
      if (e.detail > 0 && t.closest("[data-live], .rec-button") && performance.now() - this.mountedAt < DOCK_SETTLE_MS) return;
      const b = t.closest<HTMLElement>("[data-live]");
      if (b) {
        const k = b.dataset.live;
        if (k === "waypoint") this.act.waypoint();
        else if (k === "photo") this.act.photo();
        else if (k === "wayback") this.act.wayBack();
        else if (k === "nearby") this.act.nearby();
        return;
      }
      if (t.closest(".rec-button")) this.act.stop();
    });
    let width = 0;
    this.resize = new ResizeObserver(() => {
      if (this.el.clientWidth === width) return;
      width = this.el.clientWidth;
      this.shown.texts.clear();
      this.map.resize();
      if (this.last) this.render(this.last);
    });
    this.resize.observe(this.el);
  }

  private q<T extends Element = HTMLElement>(sel: string): T {
    return this.el.querySelector<T>(sel)! as T;
  }
  private v(k: string): HTMLElement {
    return this.q(`[data-v="${k}"]`);
  }

  setBusy(text: string | null) {
    const b = this.q<HTMLButtonElement>(".rec-button");
    b.textContent = text ?? "Stop recording";
    b.disabled = text !== null;
  }

  /** A failure, or a switch that can be undone. Never covers the controls; only Undo takes taps. */
  toast(text: string, undo?: () => void, ms = undo ? Math.max(8000, toastMs()) : toastMs()) {
    const t = this.q(".live-toast");
    this.q(".live-toast-text").textContent = text;
    const u = this.q<HTMLButtonElement>(".live-toast-undo");
    u.hidden = !undo;
    this.undo = undo ?? null;
    t.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.hideToast(), ms);
  }

  hideToast() {
    clearTimeout(this.toastTimer);
    this.undo = null;
    this.q(".live-toast").hidden = true;
  }

  toastText(): string | null {
    const t = this.q(".live-toast");
    return t.hidden ? null : this.q(".live-toast-text").textContent;
  }

  /** A control says it worked, in its own place: a check and what was saved, for a moment. */
  confirm(control: "waypoint" | "photo", label: string) {
    const b = this.q(`[data-live="${control}"]`);
    clearTimeout(this.feedbackTimers.get(control));
    b.dataset.done = "true";
    b.querySelector(".live-control-icon")!.innerHTML = LIVE_ICONS.done;
    b.querySelector(".live-control-label")!.textContent = label;
    this.feedbackTimers.set(
      control,
      window.setTimeout(() => {
        delete b.dataset.done;
        b.querySelector(".live-control-icon")!.innerHTML = control === "waypoint" ? LIVE_ICONS.waypoint : LIVE_ICONS.photo;
        b.querySelector(".live-control-label")!.textContent = control === "waypoint" ? "Waypoint" : "Photo";
      }, feedbackMs()),
    );
  }

  /** Puts every control back to its own icon and name at once. */
  resetFeedback() {
    for (const control of ["waypoint", "photo"] as const) {
      clearTimeout(this.feedbackTimers.get(control));
      const b = this.q(`[data-live="${control}"]`);
      delete b.dataset.done;
      b.querySelector(".live-control-icon")!.innerHTML = control === "waypoint" ? LIVE_ICONS.waypoint : LIVE_ICONS.photo;
      b.querySelector(".live-control-label")!.textContent = control === "waypoint" ? "Waypoint" : "Photo";
    }
  }

  feedback(): string | null {
    const done = [...this.el.querySelectorAll<HTMLElement>('.live-control[data-done="true"]')];
    return done.length ? done.map((b) => b.querySelector(".live-control-label")!.textContent).join(", ") : null;
  }

  /** Busy controls ignore taps; Way back shows its new state at once. */
  setControl(control: "waypoint" | "photo" | "wayback" | "nearby", state: { busy?: boolean; pressed?: boolean }) {
    const b = this.q<HTMLElement>(`[data-live="${control}"]`);
    if (state.busy !== undefined) b.setAttribute("aria-busy", String(state.busy));
    if (state.pressed !== undefined) b.setAttribute("aria-pressed", String(state.pressed));
  }

  /** One part of the screen; a part that throws is logged and the rest still draws. */
  /** Sunset and turn-around on the strip, worked out in the "left" block. */
  private stripMarks: StripMarks | null = null;

  private block(name: string, fn: () => void) {
    try {
      fn();
    } catch (err) {
      console.log(`SB_LIVE_RENDER_ERROR ${JSON.stringify({ block: name, error: String(err) })}`);
    }
  }

  private shape: { line: LL[] | null; outAndBack: boolean } = { line: null, outAndBack: false };
  /** Whether the route is an out and back, worked out once for each line. */
  private comesBack(route: LiveRoute): boolean {
    if (this.shape.line !== route.line) this.shape = { line: route.line, outAndBack: isOutAndBack(route.line) };
    return this.shape.outAndBack;
  }

  /** The route's own direction where you are, over the 10 m either side. */
  private routeBearing(route: LiveRoute | null, at: number | null): number | null {
    if (!route || at === null || route.line.length < 2) return null;
    if (this.cum.line !== route.line) this.cum = { line: route.line, at: cumulative(route.line) };
    const [a, b] = [pointAt(route.line, this.cum.at, at - 10), pointAt(route.line, this.cum.at, at + 10)];
    return a[0] === b[0] && a[1] === b[1] ? null : bearing(a, b);
  }

  render(view: LiveView) {
    this.last = view;
    const { stats, route, nav } = view;
    this.el.dataset.route = route ? "yes" : "none";
    const offRoute = !!(route && nav?.offRoute);
    const progress = route && nav?.progressM != null ? nav.progressM : null;
    let climbLeft: number | null = null;
    let remaining: number | null = null;
    // Which way along the route, and what was last advised; both start over with a new route.
    if (route !== this.along.route) this.along = { route, tracker: new HeadingTracker(), advised: false };
    const path = pathFacts(stats.series, stats.distanceM);
    const heading: Heading = this.along.tracker.push(path.distanceM, progress, courseAlong(view.fix, this.routeBearing(route, progress), nav?.offM ?? Infinity));

    this.block("map", () => {
      // Map.
      if (route !== this.shown.route) {
        this.map.setRoute(route?.line ?? []);
        this.shown.route = route;
      }
      if (stats.series.length !== this.shown.track) {
        this.map.setTrack(stats.series.map((p) => [p.lon, p.lat] as LL));
        this.shown.track = stats.series.length;
      }
      if (view.marks.length !== this.shown.marks) {
        this.map.setMarks(view.marks);
        this.shown.marks = view.marks.length;
      }
      this.map.setOffRoute(offRoute);
      this.map.setProgress(progress);
      if (view.fix && view.fix !== this.shown.fix) {
        this.map.setFix(view.fix);
        this.shown.fix = view.fix;
      }
    });
    this.block("offroute", () => {
      // Off route.
      const banner = this.q(".live-banner");
      banner.hidden = !offRoute;
      if (offRoute) this.fit(this.q(".live-banner-text"), nav?.offM != null ? `Off route, ${formatDistance(nav.offM, undefined, { small: true })} from the route` : "Off route");
    });
    this.block("junction", () => {
      // Next junction.
      const next = route && nav?.next != null ? route.junctions[nav.next] ?? null : null;
      const nextRow = this.q(".live-next");
      nextRow.hidden = !next || offRoute || progress === null;
      this.map.setNext(next && !offRoute ? next : null);
      if (next && !nextRow.hidden) {
        const words = junctionText(next);
        const icon = this.q(".live-next-icon");
        if (icon.dataset.turn !== next.turn) {
          icon.innerHTML = turnIcon(next.turn);
          icon.dataset.turn = next.turn;
        }
        this.q(".live-next-dist").textContent = formatDistance(Math.max(0, next.atM - (progress ?? 0)), undefined, { small: true });
        this.q(".live-next-turn").textContent = words.turn;
        const onto = this.q(".live-next-onto");
        onto.hidden = !words.onto;
        if (words.onto) this.fit(onto, words.onto);
      }
    });
    this.block("trail", () => {
      const on = this.q(".live-on");
      on.hidden = !view.trail;
      if (on.hidden) return;
      // A changed text size alters the text but not the screen's width, so it is fitted again.
      const zoom = textZoom();
      const name = this.q(".live-on-text");
      // Also when the font arrived after the fit and the text no longer fits.
      if (zoom !== this.zoom || name.scrollWidth > name.clientWidth) this.shown.texts.delete(name);
      this.zoom = zoom;
      this.fit(name, `On ${view.trail}`);
    });
    this.block("left", () => {
      // What is left.
      let climbLeft: number | null = null;
      let remaining: number | null = null;
      let climbToStart = 0;
      let climbToEnd = 0;
      if (route) {
        const toEnd = Math.max(0, route.lengthM - (progress ?? 0));
        remaining = heading === -1 ? Math.max(0, progress ?? 0) : toEnd;
        const prof = view.profile;
        if (prof) {
          const i = Math.max(0, indexAt(prof.d, progress ?? 0));
          climbToEnd = Math.max(0, prof.climbTo[prof.climbTo.length - 1] - prof.climbTo[i]);
          const back = climbToEach([...prof.e].reverse());
          climbToStart = Math.max(0, back[back.length - 1] - back[back.length - 1 - i]);
          climbLeft = heading === -1 ? climbToStart : climbToEnd;
        }
        this.v("fig1").parentElement!.hidden = false;
        this.v("fig1").innerHTML = `${parts(distanceParts(remaining))}<span class="live-fig-l"> left</span>`;
        this.v("fig2").innerHTML = climbLeft === null ? `<span class="live-none">Climb ahead unknown</span>` : `${parts(elevationParts(climbLeft))}<span class="live-fig-l"> to climb</span>`;
      } else {
        // No route: what it takes to go back the way you came.
        // The way back is as long as the way so far, which Distance already shows (design plan D.8).
        this.v("fig1").innerHTML = "";
        this.v("fig1").parentElement!.hidden = true;
        this.v("fig2").innerHTML = `${parts(elevationParts(stats.descentM))}<span class="live-fig-l"> to climb back</span>`;
      }

      // Back at the car, against sunset.
      const here = view.fix ?? (route?.line[0] ? { lat: route.line[0][1], lon: route.line[0][0] } : null);
      const sun = here ? sunTimes(new Date(view.nowMs), here.lat, here.lon) : { sunrise: null, sunset: null };
      // Between today's sunset and the next sunrise it is dark: before dawn, today's sunset is the
      // coming evening, so there is nothing to turn round for; the line says it is after sunset.
      const dark = isDark(view.nowMs, sun.sunrise?.getTime() ?? null, sun.sunset?.getTime() ?? null);
      const sunsetMs = sun.sunset && !dark ? sun.sunset.getTime() : null;
      // A way back ends where the recording began; the route followed before it says whether that
      // was its trailhead, and it is kept for a reloaded page.
      const followed = route && route.kind !== "wayback" ? routeAhead(route.line, view.car, { lengthM: route.lengthM, progressM: 0, climbToEndM: 0, climbToStartM: 0, offM: 0, heading: 0 }) : null;
      const place = startedAway(view.car, followed, readPlace());
      if (place.save) keepPlace(place.save);
      const e = eta({
        nowMs: view.nowMs,
        activity: view.activity,
        distanceM: path.distanceM,
        retraceM: path.backM,
        movingS: stats.movingS,
        climbM: stats.climbM,
        descentM: stats.descentM,
        route: route
          ? routeAhead(route.line, view.car, { lengthM: route.lengthM, progressM: progress ?? 0, climbToEndM: climbToEnd, climbToStartM: climbToStart, offM: nav?.offM ?? 0, heading, lastHeading: this.along.tracker.last, turned: this.along.tracker.turned, wayBack: route.kind === "wayback", startedAway: place.away, outAndBack: this.comesBack(route) })
          : null,
        sunsetMs,
        dark,
        was: this.along.advised,
      });
      this.along.advised = !!route && e.advise;
      const lines = linesWithFix(view.car, () => carLines(e, { nowMs: view.nowMs, route: !!route, sunsetMs, dark, clock, gap: (at, set) => sunsetText(at, set, formatDuration) }));
      const box = this.q(".live-ahead");
      const rows = [...box.querySelectorAll<HTMLElement>(":scope > [data-row]")];
      for (const row of rows) {
        const l = lines.find((x) => x.row === row.dataset.row);
        row.hidden = !l;
        if (!l) continue;
        const value = row.querySelector<HTMLElement>(".live-eta-value");
        const label = row.querySelector<HTMLElement>(".live-eta-label") ?? row;
        label.textContent = l.label;
        if (value) value.textContent = l.value;
        // The warning paragraph is always in the problem colour (live.css).
        if (row.dataset.row !== "passed") (value ?? row).dataset.tone = l.problem ? "problem" : "";
      }
      // Moved in the page itself, so a screen reader hears the same order.
      const order = lines.map((l) => l.row);
      if (rows.filter((r) => !r.hidden).map((r) => r.dataset.row).join() !== order.join()) for (const k of order) box.append(this.q(`[data-row="${k}"]`));
      // Also with a turnaround or both places a car may be listed: more lines to clear the dock.
      const press = e.urgent || e.turn !== null || e.startS !== null;
      if (this.el.hasAttribute("data-urgent") !== press) {
        this.el.toggleAttribute("data-urgent", press);
        this.map.resize();
      }
      // The same two facts on the elevation strip, where they fall on the route.
      this.stripMarks = null;
      const prof = view.profile;
      // The strip reads forwards, so it is marked only while walking that way.
      if (route && prof && !dark && sunsetMs !== null && route.kind !== "wayback" && heading !== -1 && e.startS === null) {
        const at = progress ?? 0;
        const sunsetM = positionAfter(prof.d, prof.e, at, (sunsetMs - view.nowMs) / 1000, e.factor);
        const turnM = e.turn?.kind === "by" ? positionAfter(prof.d, prof.e, at, (e.turn.atMs - view.nowMs) / 1000, e.factor) : null;
        this.stripMarks = { sunsetM, turnM, turnLabel: e.turn?.kind === "by" ? `Turn by ${clock(e.turn.atMs)}` : "" };
      }
    });
    this.block("profile", () => {
      // The profile.
      const svg = this.q<SVGSVGElement>(".live-strip-svg");
      this.q(".live-unfollow").hidden = !route;
      if (route) {
        this.fit(this.q(".live-strip-title"), route.name);
        drawStrip(svg, view.profile, progress ?? 0, this.stripMarks);
      } else {
        this.fit(this.q(".live-strip-title"), "Your climb so far");
        const own = stats.series.filter((p) => p.e !== null);
        drawStrip(svg, own.length > 1 ? { d: own.map((p) => p.d), e: own.map((p) => p.e!) } : null, own.length > 1 ? own[own.length - 1].d : null);
      }
    });
    this.block("done", () => {
      // What is done.
      this.v("time").textContent = formatDuration(view.elapsedS, "clock");
      this.v("dist").innerHTML = parts(distanceParts(stats.distanceM));
      this.v("climb").innerHTML = parts(elevationParts(stats.climbM));
      const fast = view.activity === "bike" || view.activity === "ride";
      this.v("pace-label").textContent = fast ? "Speed" : "Pace";
      if (fast) this.v("pace").innerHTML = parts(speedParts(stats.movingS > 0 ? stats.distanceM / stats.movingS : 0));
      else {
        const p = paceParts(stats.paceSPerM);
        this.v("pace").innerHTML = p ? parts(p) : `<span class="live-none">None yet</span>`;
      }
      this.q(".live-activity-label").textContent = ACTIVITY_LABEL[view.activity];
      this.q(".live-activity").setAttribute("aria-label", `Activity: ${ACTIVITY_LABEL[view.activity]}`);
    });
    this.block("controls", () => {
      const wb = this.q('[data-live="wayback"]');
      if (wb.getAttribute("aria-busy") !== "true") wb.setAttribute("aria-pressed", String(route?.kind === "wayback"));
      const status = this.q(".rec-status");
      status.textContent = view.status;
      status.hidden = !view.status;
      status.dataset.tone = view.problem ? "problem" : "";
    });
  }

  /** Fits a one-line text when the text or the width changed (fit.ts). */
  private fit(el: HTMLElement, text: string) {
    if (this.shown.texts.get(el) === text && el.clientWidth) return;
    this.shown.texts.set(el, text);
    fitLine(el, text);
  }

  state() {
    const banner = this.q(".live-banner");
    const next = this.q(".live-next");
    const onto = this.q(".live-next-onto");
    return {
      banner: banner.hidden ? null : this.q(".live-banner-text").getAttribute("aria-label") ?? this.q(".live-banner-text").textContent,
      trail: this.q(".live-on").hidden ? null : this.q(".live-on-text").getAttribute("aria-label") ?? this.q(".live-on-text").textContent,
      next: next.hidden ? null : `${this.q(".live-next-dist").textContent} ${this.q(".live-next-turn").textContent}${onto.hidden ? "" : ` ${onto.getAttribute("aria-label") ?? onto.textContent}`}`,
      toast: this.toastText(),
      feedback: this.feedback(),
    };
  }

  destroy() {
    this.resize.disconnect();
    clearTimeout(this.toastTimer);
    for (const t of this.feedbackTimers.values()) clearTimeout(t);
    this.map.remove();
    this.el.remove();
  }
}
