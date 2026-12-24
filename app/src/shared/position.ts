// Where you are, once for the whole app: every map and list reads this, so there is never a
// second GPS session. On the phone it is the recorder plugin's own stream (PositionStream.kt);
// in a plain browser it is navigator.geolocation. While a hike records, the recorder's fixes
// win. The last position is kept on the phone, so it can show at once, marked as old.
import { Capacitor } from "@capacitor/core";
import { Recorder, recorderAvailable } from "../recorder";

export type Position = {
  lon: number; lat: number;
  accuracyM: number | null; headingDeg: number | null; speedMs: number | null; altM: number | null;
  /** When the fix was taken, epoch ms. */
  at: number;
  source: "gps" | "fused" | "recorder" | "last-known";
};
export type PositionState = "off" | "denied" | "finding" | "live" | "stale";

/** A fix older than this is shown as old. */
export const STALE_MS = 15_000;
/** GPS stays on this long after the last map lets go. */
export const LINGER_MS = 30_000;
/** A recorder fix this recent keeps every other source out. */
const RECORDER_HOLD_MS = 10_000;
/** While old, listeners are told again this often, so the age in words moves on. */
const AGE_TICK_MS = 30_000;

/** What a source says when asked to start. "ask": not allowed yet, and it must not prompt. */
export type StartResult = "ok" | "denied" | "off" | "ask";

export type PositionSource = {
  start(push: (p: Position) => void, denied: () => void): Promise<StartResult>;
  stop(): void;
  /** Prompts if needed. */
  ask(push: (p: Position) => void): Promise<boolean>;
};

export type PositionEnv = {
  source: PositionSource;
  now(): number;
  /** setTimeout that returns its own cancel. */
  later(fn: () => void, ms: number): () => void;
  /** Subscribes to the recorder's fixes; called once. */
  recorder?(push: (p: Position) => void): void;
  load?(): Position | null;
  save?(p: Position): void;
};

type Listener = (p: Position | null, state: PositionState) => void;

/** The shared state behind the exports below; app/src/shared/test/check-position.mjs drives it. */
export function createPositions(env: PositionEnv) {
  const listeners = new Set<Listener>();
  const saved = env.load?.() ?? null;
  let last: Position | null = saved && { ...saved, source: "last-known" };
  let running = false;
  let denied = false;
  let blocked = false;
  let visible = true;
  let warmed = false;
  let recorderOn = false;
  let recorderAt = 0;
  let savedAt = 0;
  let generation = 0;
  let cancelLinger: (() => void) | null = null;
  let cancelTick: (() => void) | null = null;

  const state = (): PositionState => {
    if (denied) return "denied";
    if (last && last.source !== "last-known" && env.now() - last.at < STALE_MS) return "live";
    if (last) return "stale";
    return running ? "finding" : "off";
  };

  const clearTick = () => {
    cancelTick?.();
    cancelTick = null;
  };

  const emit = () => {
    clearTick();
    const s = state();
    for (const fn of [...listeners]) fn(last, s);
    if (!listeners.size || !last) return;
    const wait = s === "live" ? last.at + STALE_MS - env.now() + 1 : AGE_TICK_MS;
    clearTick();
    cancelTick = env.later(emit, wait);
  };

  const accept = (p: Position) => {
    const now = env.now();
    if (p.source === "recorder") {
      if (now - p.at < RECORDER_HOLD_MS) recorderAt = now;
    } else if (recorderAt && now - recorderAt < RECORDER_HOLD_MS) return;
    // Never step back in time, except that any real fix replaces the copy kept from last time.
    if (last && p.at < last.at && (last.source !== "last-known" || p.source === "last-known")) return;
    last = p;
    denied = false;
    if (p.source !== "last-known" && now - savedAt > 10_000) {
      savedAt = now;
      env.save?.(p);
    }
    emit();
  };

  const stop = () => {
    cancelLinger?.();
    cancelLinger = null;
    if (!running) return;
    running = false;
    generation++;
    env.source.stop();
  };

  const run = () => {
    if (!recorderOn) {
      recorderOn = true;
      env.recorder?.(accept);
    }
    if (!visible || running) return;
    running = true;
    blocked = false;
    const mine = ++generation;
    const settle = (result: StartResult) => {
      if (mine !== generation) return;
      denied = result === "denied";
      blocked = result !== "ok";
      if (blocked) running = false;
      emit();
    };
    void env.source
      .start(accept, () => {
        if (mine === generation) env.source.stop();
        settle("denied");
      })
      .then(settle, () => settle("off"));
  };

  const linger = () => {
    cancelLinger?.();
    cancelLinger = running
      ? env.later(() => {
          cancelLinger = null;
          stop();
        }, LINGER_MS)
      : null;
  };

  const warm = () => {
    warmed = true;
    run();
    if (!listeners.size) linger();
  };

  return {
    lastPosition: () => last,
    positionState: state,
    /** True once the latest start was refused, so waiting is pointless. */
    blocked: () => blocked,
    watchPosition(fn: Listener): () => void {
      listeners.add(fn);
      cancelLinger?.();
      cancelLinger = null;
      run();
      fn(last, state());
      if (listeners.size === 1 && last) emit();
      return () => {
        if (!listeners.delete(fn) || listeners.size) return;
        clearTick();
        linger();
      };
    },
    warmPosition: warm,
    async askPosition(): Promise<boolean> {
      const ok = await env.source.ask(accept).catch(() => false);
      denied = !ok;
      if (ok) {
        blocked = false;
        if (listeners.size) run();
      }
      emit();
      return ok;
    },
    /** The app left the screen: GPS off at once. */
    hide() {
      visible = false;
      clearTick();
      stop();
    },
    show() {
      visible = true;
      if (listeners.size) {
        run();
        emit();
      } else if (warmed) warm();
    },
  };
}

/** How old a fix is, in words. */
export function ageWords(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "Under a minute ago";
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (min < 60) return say(min, "minute");
  if (min < 24 * 60) return say(Math.floor(min / 60), "hour");
  return say(Math.floor(min / (24 * 60)), "day");
}

// ---- the real sources --------------------------------------------------------------------------

const standIn = () => Boolean((globalThis as { __sbRecorderStandIn?: unknown }).__sbRecorderStandIn);
const native = () => !standIn() && Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Recorder");

type PositionPlugin = Pick<typeof Recorder, "positionStart" | "positionStop" | "positionAsk"> & {
  addListener(eventName: "position", listener: (p: Position) => void): Promise<unknown>;
};

/** The plugin's stream. The last request wins: a stop during a start leaves it stopped. */
export function pluginSource(plugin: PositionPlugin = Recorder): PositionSource {
  let turn = 0;
  let push: (p: Position) => void = () => {};
  let listening: Promise<unknown> | null = null;
  return {
    async start(to) {
      push = to;
      const mine = ++turn;
      listening ??= plugin.addListener("position", (p) => push(p));
      await listening;
      if (mine !== turn) return "ok";
      const r = await plugin.positionStart();
      if (r.last) push(r.last);
      return r.state;
    },
    stop() {
      turn++;
      void plugin.positionStop().catch(() => {});
    },
    async ask() {
      return (await plugin.positionAsk()).granted;
    },
  };
}

function browserSource(): PositionSource {
  let watch: number | null = null;
  // Set once a prompt was answered with yes, for browsers that keep reporting "prompt".
  let allowed = false;
  const from = (g: GeolocationPosition): Position => ({
    lon: g.coords.longitude,
    lat: g.coords.latitude,
    accuracyM: g.coords.accuracy ?? null,
    headingDeg: g.coords.heading === null || Number.isNaN(g.coords.heading) ? null : (g.coords.heading ?? null),
    speedMs: g.coords.speed ?? null,
    altM: g.coords.altitude ?? null,
    at: g.timestamp,
    source: "gps",
  });
  let turn = 0;
  const clear = () => {
    turn++;
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    watch = null;
  };
  return {
    async start(push, denied) {
      clear();
      const mine = turn;
      if (typeof navigator === "undefined" || !navigator.geolocation) return "off";
      const permission = await navigator.permissions
        ?.query({ name: "geolocation" as PermissionName })
        .then((p) => p.state)
        .catch(() => "prompt");
      if (permission === "denied") return "denied";
      if (permission !== "granted" && !allowed) return "ask";
      if (mine !== turn) return "ok";
      watch = navigator.geolocation.watchPosition(
        (g) => push(from(g)),
        (err) => {
          if (err.code === err.PERMISSION_DENIED) denied();
        },
        { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
      );
      return "ok";
    },
    stop: clear,
    ask(push) {
      if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve(false);
      return new Promise((resolve) =>
        navigator.geolocation.getCurrentPosition(
          (g) => {
            allowed = true;
            push(from(g));
            resolve(true);
          },
          (err) => {
            allowed = err.code !== err.PERMISSION_DENIED;
            resolve(allowed);
          },
          { enableHighAccuracy: true, maximumAge: 60_000, timeout: 20_000 },
        ),
      );
    },
  };
}

const KEY = "sb.lastPosition";

function phoneEnv(): PositionEnv {
  return {
    source: native() ? pluginSource() : browserSource(),
    now: () => Date.now(),
    later(fn, ms) {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
    recorder(push) {
      if (!recorderAvailable()) return;
      // A fix event is sent as the fix is written, so it is new now, whatever time a replay wrote.
      void Recorder.addListener("fix", (f) =>
        push({ lon: f.lon, lat: f.lat, accuracyM: f.acc, headingDeg: f.brg, speedMs: f.spd, altM: f.alt, at: Date.now(), source: "recorder" }),
      ).catch(() => {});
    },
    load() {
      try {
        const p = JSON.parse(localStorage.getItem(KEY) ?? "null") as Position | null;
        return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.at) ? p : null;
      } catch {
        return null;
      }
    },
    save(p) {
      try {
        localStorage.setItem(KEY, JSON.stringify(p));
      } catch {
        /* not critical */
      }
    },
  };
}

let shared: ReturnType<typeof createPositions> | null = null;

function store() {
  if (shared) return shared;
  const made = createPositions(phoneEnv());
  shared = made;
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? made.show() : made.hide()));
  }
  return made;
}

/** Last fix at once (possibly old), or null. */
export function lastPosition(): Position | null {
  return store().lastPosition();
}

export function positionState(): PositionState {
  return store().positionState();
}

/** Calls back at once with what is known, then on every change. Returns the stop function.
 *  GPS runs while anyone subscribes and for 30 s after the last one stops. */
export function watchPosition(fn: (p: Position | null, state: PositionState) => void): () => void {
  return store().watchPosition(fn);
}

/** Called once by main.ts at start: warms GPS if location is already allowed. Never prompts. */
export function warmPosition(): void {
  store().warmPosition();
}

/** Prompts if needed. Resolves false when refused. */
export function askPosition(): Promise<boolean> {
  return store().askPosition();
}

/** The first position no older than `maxAgeMs`, or null when not allowed or none in time. */
export function freshPosition(maxAgeMs: number, timeoutMs: number): Promise<Position | null> {
  return new Promise((resolve) => {
    let done = false;
    let stop: (() => void) | null = null;
    const finish = (p: Position | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop?.();
      resolve(p);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    stop = store().watchPosition((p) => {
      if (p && Date.now() - p.at <= maxAgeMs) finish(p);
      else if (store().blocked()) finish(null);
    });
    if (done) stop();
  });
}
