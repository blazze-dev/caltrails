// The recap page: one shared hike, played as a 3D flyover the viewer can pause, scrub and turn.
// Reads only from its own r/<id>/ folder (hike.json, photos, tiles), all by relative URL.
import "./style.css";
import { ID_RE, fileRule, ownName, type HikeJson } from "../../app/src/share/format";
import { NBSP, distanceParts, elevationParts, formatDuration, joinParts, paceParts, splitLengthM, type Parts, type Units } from "../../app/src/shared/units";
import { FlatMap } from "./flat";
import { ICONS } from "./icons";
import { Profile, type LaneMark } from "./profile";
import { Track } from "./track";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $("app");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

type State = "loading" | "ready" | "missing" | "error";

function setState(state: State, title = "", text = "", retry = false): void {
  app.dataset.state = state;
  app.setAttribute("aria-busy", String(state === "loading"));
  const box = $("state");
  box.hidden = state === "loading" || state === "ready";
  if (!box.hidden) {
    $("state-title").textContent = title;
    $("state-text").textContent = text;
    $("retry").hidden = !retry;
    document.title = title;
  }
}

const MISSING = () => setState("missing", "This recap is not here", "The link may be incomplete, or the person who shared it has taken it down.");
const FAILED = () => setState("error", "This recap did not load", "Check the connection, then try again.", true);
const BROKEN = () => setState("error", "This recap cannot be shown", "Its file is damaged. Ask for a new link.");

const ACTIVITY: Record<HikeJson["activity"], string> = { hike: "Hike", walk: "Walk", run: "Run", bike: "Bike ride", ride: "Ride" };

/** Remembers, on this device only, that a recap was opened, so the flyover plays by itself once. */
const seen = {
  key: (id: string) => `sb.recap.seen.${id}`,
  has(id: string): boolean {
    try {
      return localStorage.getItem(this.key(id)) === "1";
    } catch {
      return false;
    }
  },
  mark(id: string): void {
    try {
      localStorage.setItem(this.key(id), "1");
    } catch {
      /* private windows may refuse; the flyover then plays each visit */
    }
  },
};

// ---- text helpers -------------------------------------------------------------------------------

/**
 * Numbers in the display face and units in the body face, joined as units.ts joins them (a
 * no-break space, none before a pace's "/mi"), so a copy reads "1 h 39 min" and "20:08/mi".
 */
function figure(parts: Parts[], joiner = NBSP): DocumentFragment {
  const f = document.createDocumentFragment();
  parts.forEach((p, i) => {
    if (i) f.append(" ");
    const n = document.createElement("span");
    n.className = "rc-num";
    n.textContent = p.value;
    f.append(n);
    if (p.unit) {
      const u = document.createElement("span");
      u.className = "rc-unit";
      u.textContent = `${joiner}${p.unit}`;
      f.append(u);
    }
  });
  return f;
}

function durationParts(seconds: number): Parts[] {
  const tokens = formatDuration(seconds).split(/[\s ]+/);
  const out: Parts[] = [];
  for (let i = 0; i < tokens.length; i += 2) out.push({ value: tokens[i], unit: tokens[i + 1] ?? "" });
  return out;
}

/** Shrinks a one-line text until it fits its box, down to `min` px; past that it may wrap, balanced. */
function fitLine(el: HTMLElement, min: number): void {
  el.style.fontSize = "";
  el.classList.remove("rc-wraps");
  let size = parseFloat(getComputedStyle(el).fontSize);
  while (el.scrollWidth > el.clientWidth + 0.5 && size > min) {
    size -= 1;
    el.style.fontSize = `${size}px`;
  }
  if (el.scrollWidth > el.clientWidth + 0.5) el.classList.add("rc-wraps");
}

/**
 * Words (or, where words are not spaced, characters) on each rendered line of a text block.
 * A wrapped line holds five or more, or it reads as a stray (HANDOFF rule 9).
 */
function lineCounts(el: HTMLElement): number[] {
  const node = el.firstChild;
  if (!(node instanceof Text)) return [];
  const spaced = /\s/.test(node.data.trim());
  const pieces = spaced ? [...node.data.matchAll(/\S+/g)].map((m) => ({ i: m.index!, n: m[0].length })) : [...new Intl.Segmenter(el.lang || undefined, { granularity: "grapheme" }).segment(node.data)].map((g) => ({ i: g.index, n: g.segment.length }));
  const range = document.createRange();
  const lines: Array<{ mid: number; n: number }> = [];
  for (const p of pieces) {
    range.setStart(node, p.i);
    range.setEnd(node, p.i + p.n);
    const r = range.getClientRects()[0];
    if (!r) continue;
    const mid = r.top + r.height / 2;
    const line = lines.find((l) => Math.abs(l.mid - mid) < r.height / 2);
    if (line) line.n++;
    else lines.push({ mid, n: 1 });
  }
  return lines.map((l) => l.n);
}

/**
 * The title on one line, smaller as needed down to 20 px. Past that it wraps, balanced, and
 * keeps shrinking (to 12 px at most) while any line would hold fewer than five words.
 */
function fitTitle(el: HTMLElement): void {
  fitLine(el, 20);
  if (!el.classList.contains("rc-wraps")) return;
  let size = parseFloat(getComputedStyle(el).fontSize);
  const ok = () => {
    const n = lineCounts(el);
    return n.length <= 1 || n.every((c) => c >= 5);
  };
  while (size > 12 && !ok()) {
    size -= 1;
    el.style.fontSize = `${size}px`;
    // Back on one line at this size: no wrapping needed after all.
    el.classList.remove("rc-wraps");
    if (el.scrollWidth <= el.clientWidth + 0.5) return;
    el.classList.add("rc-wraps");
  }
}

// ---- the page -----------------------------------------------------------------------------------

interface Stage {
  setPosition(d: number): void;
}

class Recap {
  private readonly track: Track;
  private units: Units;
  private d = 0;
  private playing = false;
  private ended = false;
  private touched = false;
  private raf = 0;
  private last = 0;
  readonly seconds: number;
  private readonly rate: number;
  private before: { d: number; playing: boolean } | null = null;
  private stage: Stage | null = null;
  private map: import("./map").RecapMap | null = null;
  private readonly profile: Profile;
  private shownPhoto = -1;
  private nowSplit = -1;
  private cardHeld = false;
  private viewing = -1;
  private readonly preloaded = new Set<number>();
  private readonly marks: LaneMark[];

  constructor(
    private readonly hike: HikeJson,
    private readonly id: string,
  ) {
    this.track = new Track(hike);
    this.units = hike.units === "metric" ? "metric" : "imperial";
    // The whole hike plays in 30 to 90 seconds: six seconds a kilometre.
    this.seconds = Math.min(90, Math.max(30, (this.track.total / 1000) * 6));
    this.rate = this.track.total / this.seconds;
    document.title = hike.title;
    const lang = hike.locale || "";
    for (const id of ["title", "where"]) $(id).lang = lang;
    $("title").textContent = hike.title;
    const when = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: hike.timeZone || undefined }).format(hike.startedAt);
    $("when").textContent = `${ACTIVITY[hike.activity] ?? "Hike"} on ${when}`;
    $("where").textContent = hike.hike ? (hike.hike.park ?? (hike.hike.name !== hike.title ? hike.hike.name : "")) : "";

    this.marks = [
      ...hike.photos.map((p, i) => ({ kind: "photo" as const, d: p.d, index: i })),
      ...hike.waypoints.map((w, i) => ({ kind: "waypoint" as const, d: w.d, index: i })),
    ].sort((a, b) => a.d - b.d);
    this.profile = new Profile($("profile"), $<HTMLElement>("profile-svg") as unknown as SVGSVGElement, $("lane"), this.track, this.marks, {
      scrub: (d, phase) => this.scrub(d, phase),
      mark: (group) => this.jump(group[0].d),
      toggle: () => (this.playing ? this.pause() : void this.play()),
      valueText: (d) => `${joinParts(distanceParts(d, this.units))}, ${formatDuration(this.track.at(d).s)} in`,
      label: (group) => this.groupLabel(group),
    });

    this.buttons();
    this.renderNumbers();
    this.renderPhotos();
    setState("ready");
    this.fit();
    addEventListener("resize", () => this.fit());
    void this.mountStage();
    this.setPosition(0);
  }

  private fit(): void {
    fitTitle($("title"));
    fitLine($("when"), 12);
    fitLine($("where"), 12);
    fitLine(document.querySelector<HTMLElement>(".rc-credits")!, 10);
    // The lead numbers share one row: smaller type before any of them wraps.
    const lead = $("lead");
    lead.style.fontSize = "";
    let size = 32;
    while (lead.scrollWidth > lead.clientWidth + 0.5 && size > 20) {
      size -= 2;
      lead.style.setProperty("--lead-size", `${size}px`);
    }
    if (size === 32) lead.style.removeProperty("--lead-size");
  }

  // ---- words for marks ---------------------------------------------------------------------------

  private at(d: number): string {
    return joinParts(distanceParts(d, this.units));
  }

  /** "Photo at 1.4 mi", or the owner's own name and where. */
  private markLabel(m: LaneMark): string {
    const own = m.kind === "photo" ? ownName(this.hike.photos[m.index].name) : ownName(this.hike.waypoints[m.index].name);
    const noun = m.kind === "photo" ? "Photo" : "Waypoint";
    return own ? `${own}, ${noun.toLowerCase()} at ${this.at(m.d)}` : `${noun} at ${this.at(m.d)}`;
  }

  private groupLabel(group: LaneMark[]): string {
    if (group.length === 1) return this.markLabel(group[0]);
    const kinds = new Set(group.map((m) => m.kind));
    const noun = kinds.size > 1 ? "photos and waypoints" : kinds.has("photo") ? "photos" : "waypoints";
    return `${group.length} ${noun} from ${this.at(group[0].d)} to ${this.at(group[group.length - 1].d)}`;
  }

  /** A photo's caption: where, in bold ink, then its own name or its place in the list, lighter. */
  private caption(i: number, where: HTMLElement, rest: HTMLElement): void {
    const p = this.hike.photos[i];
    where.textContent = this.at(p.d);
    rest.textContent = ownName(p.name) ?? `Photo ${i + 1} of ${this.hike.photos.length}`;
  }

  // ---- map or drawing --------------------------------------------------------------------------

  private async mountStage(): Promise<void> {
    const host = $("map");
    if (!webglWorks()) return this.flat(host);
    try {
      const { RecapMap } = await import("./map");
      const map = new RecapMap(
        host,
        this.hike,
        this.track,
        {
          photo: (i) => this.jump(this.hike.photos[i].d),
          waypoint: (i) => this.jump(this.hike.waypoints[i].d),
          moved: () => {
            this.touched = true;
          },
          label: (kind, index) => this.markLabel({ kind, index, d: kind === "photo" ? this.hike.photos[index].d : this.hike.waypoints[index].d }),
        },
        reducedMotion,
      );
      map.onBusy = () => this.kick();
      map.map.on("webglcontextlost", () => {
        this.map = null;
        map.map.remove();
        this.flat(host);
      });
      this.map = map;
      this.stage = map;
      await map.ready;
      app.dataset.map = "ready";
      map.whole(false);
      this.setPosition(this.d);
      this.paintButtons();
      map.map.once("idle", () => {
        app.dataset.idle = "1";
        // The flyover plays by itself on a first visit on this device only, never with less motion
        // asked for, and never once the viewer has taken over.
        const first = !seen.has(this.id);
        seen.mark(this.id);
        if (first && !reducedMotion && !this.touched) setTimeout(() => !this.touched && void this.play(), 600);
      });
    } catch (err) {
      console.log(`SB_RECAP_MAP ${String(err)}`);
      this.map = null;
      this.flat(host);
    }
  }

  private flat(host: HTMLElement): void {
    host.querySelectorAll(".maplibregl-canvas-container, .maplibregl-control-container, canvas, .maplibregl-marker").forEach((n) => n.remove());
    app.dataset.map = "ready";
    app.dataset.gl = "off";
    app.dataset.idle = "1";
    this.stage = new FlatMap(host, this.hike, this.track);
    this.stage.setPosition(this.d);
    $("whole").hidden = true;
  }

  // ---- controls --------------------------------------------------------------------------------

  private buttons(): void {
    $("play").addEventListener("click", () => {
      this.touched = true;
      if (this.playing) this.pause();
      else void this.play();
    });
    $("whole").addEventListener("click", () => {
      this.touched = true;
      if (!this.map) return;
      if (this.map.following) this.map.whole();
      else this.map.follow();
      this.paintButtons();
    });
    for (const b of document.querySelectorAll<HTMLButtonElement>(".rc-units button"))
      b.addEventListener("click", () => {
        this.units = b.dataset.units === "metric" ? "metric" : "imperial";
        this.renderNumbers();
        this.setPosition(this.d);
        this.profile.relabel();
        this.map?.relabel();
      });
    // The card stays up while it has focus or a finger on it, even as the dot moves on.
    const card = $("card");
    card.addEventListener("focusin", () => (this.cardHeld = true));
    card.addEventListener("focusout", () => {
      this.cardHeld = false;
      this.photoAt(this.d);
    });
    card.addEventListener("pointerdown", () => (this.cardHeld = true));
    const letGo = () => {
      this.cardHeld = card.contains(document.activeElement);
      this.photoAt(this.d);
    };
    card.addEventListener("pointerup", letGo);
    card.addEventListener("pointercancel", letGo);
    $("card-open").addEventListener("click", () => this.view(this.shownPhoto));
    const view = $<HTMLDialogElement>("view");
    $("view-close").addEventListener("click", () => view.close());
    $("view-prev").addEventListener("click", () => this.view(this.viewing - 1));
    $("view-next").addEventListener("click", () => this.view(this.viewing + 1));
    $("view-prev").innerHTML = ICONS.prev;
    $("view-next").innerHTML = ICONS.next;
    view.addEventListener("click", (e) => {
      if (e.target === e.currentTarget) view.close();
    });
    view.addEventListener("keydown", (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowLeft") this.view(this.viewing - 1);
      else if (e.key === "ArrowRight") this.view(this.viewing + 1);
      else return;
      e.preventDefault();
    });
    view.addEventListener("close", () => {
      this.viewing = -1;
      this.cardHeld = false;
      this.photoAt(this.d);
    });
    this.paintButtons();
  }

  private paintButtons(): void {
    const play = $("play");
    play.innerHTML = this.playing ? ICONS.pause : this.ended ? ICONS.replay : ICONS.play;
    play.setAttribute("aria-label", this.playing ? "Pause" : this.ended ? "Play again" : "Play the flyover");
    const whole = $("whole");
    const following = this.map?.following ?? false;
    whole.innerHTML = following ? ICONS.whole : ICONS.follow;
    whole.setAttribute("aria-label", following ? "Show the whole hike" : "Follow the dot");
  }

  /** The dot sets off at once; the camera travels alongside it into the follow view. */
  async play(): Promise<void> {
    if (this.playing) return;
    if (this.ended || this.d >= this.track.total) {
      this.d = 0;
      this.ended = false;
      this.setPosition(0);
    }
    this.playing = true;
    if (this.map && !this.map.following && !reducedMotion) this.map.follow();
    this.paintButtons();
    this.last = performance.now();
    this.kick();
  }

  pause(): void {
    this.playing = false;
    this.map?.hold();
    this.paintButtons();
  }

  /** Starts the frame loop if it is not running; a request made during a frame is that frame's. */
  private kick(): void {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(now: number): void {
    // Held while the frame runs, so nothing it calls starts a second loop.
    this.raf = -1;
    // Wall-clock time, so a slow phone skips frames instead of slowing the hike down; a frame
    // stamped before the loop started counts as none.
    const dt = Math.max(0, Math.min(1000, now - this.last));
    this.last = Math.max(this.last, now);
    if (this.playing) {
      this.d = Math.min(this.track.total, this.d + (this.rate * dt) / 1000);
      if (this.d >= this.track.total) {
        this.playing = false;
        this.ended = true;
        this.paintButtons();
      }
      if (this.map?.following) this.map.stepChase(dt);
      this.setPosition(this.d);
    }
    const moving = this.map?.step(now, this.playing) ?? false;
    this.raf = this.playing || moving ? requestAnimationFrame((t) => this.frame(t)) : 0;
  }

  private scrub(d: number, phase: "start" | "move" | "end" | "cancel"): void {
    this.touched = true;
    if (phase === "start") {
      this.before = { d: this.d, playing: this.playing };
      this.playing = false;
    }
    if (phase === "cancel") {
      // The browser took it as a scroll: back to where the dot was, playing if it was.
      const b = this.before;
      this.before = null;
      if (b) {
        this.d = b.d;
        this.setPosition(b.d);
        if (b.playing) void this.play();
      }
      return;
    }
    this.ended = false;
    this.d = d;
    this.map?.stepChase(0, true);
    this.setPosition(d);
    if (phase === "end") {
      const resume = this.before?.playing && d < this.track.total;
      this.before = null;
      if (resume) {
        this.playing = true;
        this.kick();
      }
    }
    this.paintButtons();
  }

  private jump(d: number): void {
    this.touched = true;
    this.playing = false;
    this.ended = false;
    this.d = d;
    this.map?.stepChase(0, true);
    this.setPosition(d);
    this.paintButtons();
  }

  // ---- position --------------------------------------------------------------------------------

  private setPosition(d: number): void {
    const p = this.track.at(d);
    this.stage?.setPosition(d);
    this.profile.set(d);
    $("read-d").textContent = this.at(d);
    $("read-t").textContent = `${formatDuration(p.s, "clock")} in`;
    $("read-e").textContent = p.e == null ? "" : `at ${joinParts(elevationParts(p.e, this.units))}`;
    this.photoAt(d);
    this.splitAt(d);
  }

  /** The photo taken here shows while the dot is at it and a little past it, or while it is held. */
  private photoAt(d: number): void {
    const after = Math.max(120, this.track.total * 0.035);
    let pick = -1;
    let best = Infinity;
    this.hike.photos.forEach((p, i) => {
      const off = d - p.d;
      if (off >= -15 && off <= after && Math.abs(off) < best) {
        best = Math.abs(off);
        pick = i;
      }
      // Load the next photos before the dot gets there.
      if (off < 0 && off > -800 && !this.preloaded.has(i)) {
        this.preloaded.add(i);
        new Image().src = p.file;
      }
    });
    if (this.cardHeld && this.shownPhoto >= 0) pick = this.shownPhoto;
    this.profile.highlight(pick >= 0 ? "photo" : null, pick);
    if (pick === this.shownPhoto) return;
    this.shownPhoto = pick;
    const card = $("card");
    card.hidden = pick < 0;
    if (pick < 0) return;
    const p = this.hike.photos[pick];
    const img = $<HTMLImageElement>("card-img");
    img.src = p.file;
    img.width = p.w;
    img.height = p.h;
    this.caption(pick, $("card-at"), $("card-name"));
    $("card-open").setAttribute("aria-label", `Open the photo, ${this.markLabel({ kind: "photo", index: pick, d: p.d })}`);
  }

  private splitAt(d: number): void {
    const list = this.units === "imperial" ? this.hike.splits.mi : this.hike.splits.km;
    const i = Math.min(Math.floor(d / splitLengthM(this.units)), list.length - 1);
    if (i === this.nowSplit) return;
    this.nowSplit = i;
    $("splits").querySelectorAll("tbody tr").forEach((tr, j) => tr.classList.toggle("rc-now", j === i && d > 0));
  }

  // ---- numbers, splits, photos -----------------------------------------------------------------

  private renderNumbers(): void {
    const u = this.units;
    const s = this.hike.stats;
    for (const b of document.querySelectorAll<HTMLButtonElement>(".rc-units button")) b.setAttribute("aria-pressed", String(b.dataset.units === u));
    const pace = paceParts(s.paceSPerM, u);
    const unknown = () => {
      const x = document.createElement("span");
      x.className = "rc-unknown";
      x.textContent = "Unknown";
      return x;
    };
    const fill = (dl: HTMLElement, rows: Array<[string, string, Node]>) => {
      dl.replaceChildren();
      for (const [key, label, value] of rows) {
        const div = document.createElement("div");
        div.dataset.stat = key;
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        dd.append(value);
        div.append(dt, dd);
        dl.append(div);
      }
    };
    fill($("lead"), [
      ["distance", "Distance", figure([distanceParts(s.distanceM, u)])],
      ["moving", "Moving time", figure(durationParts(s.movingS))],
      ["climb", "Climb", figure([elevationParts(s.climbM, u)])],
    ]);
    fill($("second"), [
      ["pace", "Pace", pace ? figure([pace], "") : unknown()],
      ["high", "High point", s.highPointM == null ? unknown() : figure([elevationParts(s.highPointM, u)])],
    ]);

    const splits = u === "imperial" ? this.hike.splits.mi : this.hike.splits.km;
    $("splits-section").hidden = splits.length === 0;
    const table = $<HTMLTableElement>("splits");
    table.replaceChildren();
    const head = table.createTHead().insertRow();
    for (const t of [u === "imperial" ? "Mile" : "Kilometre", "Time", "Climb"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = t;
      head.append(th);
    }
    const body = table.createTBody();
    for (const sp of splits) {
      const tr = body.insertRow();
      tr.insertCell().textContent = sp.partial ? `Last ${joinParts(distanceParts(sp.distanceM, u))}` : String(sp.index);
      tr.insertCell().textContent = formatDuration(sp.movingS, "clock");
      tr.insertCell().textContent = joinParts(elevationParts(sp.climbM, u));
    }
    this.nowSplit = -1;

    $("axis-0").textContent = `0${NBSP}${distanceParts(0, u).unit}`;
    $("axis-1").textContent = joinParts(distanceParts(this.track.total, u));
    this.hike.photos.forEach((p, i) => document.querySelector(`[data-photo="${i}"]`)?.setAttribute("aria-label", `Open ${this.markLabel({ kind: "photo", index: i, d: p.d })}`));
    if (this.shownPhoto >= 0) this.caption(this.shownPhoto, $("card-at"), $("card-name"));
    if (this.viewing >= 0) this.caption(this.viewing, $("view-at"), $("view-name"));
    if (app.dataset.state === "ready") this.fit();
  }

  private renderPhotos(): void {
    const list = $("thumbs");
    $("photos-section").hidden = this.hike.photos.length === 0;
    list.replaceChildren();
    this.hike.photos.forEach((p, i) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.photo = String(i);
      b.setAttribute("aria-label", `Open ${this.markLabel({ kind: "photo", index: i, d: p.d })}`);
      const img = document.createElement("img");
      img.src = p.file;
      img.alt = "";
      img.loading = "lazy";
      img.width = p.w;
      img.height = p.h;
      b.append(img);
      b.addEventListener("click", () => this.view(i));
      li.append(b);
      list.append(li);
    });
  }

  /** The photo viewer; opening it pauses the flyover. Wraps around at either end. */
  private view(i: number): void {
    const n = this.hike.photos.length;
    if (!n || i < -n) return;
    const k = ((i % n) + n) % n;
    const p = this.hike.photos[k];
    if (this.playing) this.pause();
    this.viewing = k;
    const img = $<HTMLImageElement>("view-img");
    img.src = p.file;
    img.width = p.w;
    img.height = p.h;
    img.alt = ownName(p.name) ?? `Photo at ${this.at(p.d)}`;
    this.caption(k, $("view-at"), $("view-name"));
    $("view-prev").hidden = $("view-next").hidden = n < 2;
    const view = $<HTMLDialogElement>("view");
    if (!view.open) view.showModal();
  }

  /** For the headless gate. */
  probe() {
    return {
      d: this.d,
      total: this.track.total,
      seconds: this.seconds,
      playing: this.playing,
      ended: this.ended,
      following: this.map?.following ?? false,
      bearing: this.map?.bearing() ?? null,
      photo: this.shownPhoto,
      viewing: this.viewing,
      gl: !!this.map,
      dot: this.track.at(this.d),
      camera: this.map?.state() ?? null,
      lane: this.profile.laneLayout(),
    };
  }
}

function webglWorks(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

async function start(): Promise<void> {
  setState("loading");
  const id = location.pathname.split("/")[2] ?? "";
  if (!/^\/r\/[^/]+\/$/.test(location.pathname) || !ID_RE.test(id)) return MISSING();
  let res: Response;
  try {
    res = await fetch("hike.json", { cache: "no-cache" });
  } catch {
    return FAILED();
  }
  if (res.status === 404) return MISSING();
  if (!res.ok) return FAILED();
  let text: string;
  try {
    text = await res.text();
  } catch {
    return FAILED();
  }
  // From here a problem is the file's own: it arrived, and cannot be shown.
  let hike: HikeJson;
  try {
    hike = JSON.parse(text);
  } catch {
    return BROKEN();
  }
  if (hike?.format !== 1 || !Array.isArray(hike.track) || hike.track.length < 2) return BROKEN();
  // Only this recap's own photo files, never another address.
  hike.photos = (Array.isArray(hike.photos) ? hike.photos : []).filter((p) => typeof p?.file === "string" && fileRule(p.file)?.kind === "photo");
  hike.waypoints = Array.isArray(hike.waypoints) ? hike.waypoints : [];
  try {
    const recap = new Recap(hike, id);
    (window as unknown as { __recap: Recap }).__recap = recap;
  } catch (err) {
    // A hike.json without its stats or splits, or with a zone this browser does not know.
    console.log(`SB_RECAP_BROKEN ${String(err)}`);
    BROKEN();
  }
}

$("retry").addEventListener("click", () => void start());
void start();
