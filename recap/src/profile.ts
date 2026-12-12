// The elevation profile is the scrubber: distance along, height up, the walked part filled in.
// Dragging it (or the arrow keys) moves the dot on the map. Photos and waypoints sit in a lane
// above it at the distance they were taken; marks closer than 44 px share one button with a count.
import { ICONS } from "./icons";
import type { Track } from "./track";

export type LaneMark = { kind: "photo" | "waypoint"; d: number; index: number };

export type ProfileEvents = {
  /** "cancel": the browser took the gesture as a scroll; put back what was there before. */
  scrub(d: number, phase: "start" | "move" | "end" | "cancel"): void;
  mark(group: LaneMark[]): void;
  /** Space or K while the scrubber has focus. */
  toggle(): void;
  valueText(d: number): string;
  /** The accessible name of one lane button. */
  label(group: LaneMark[]): string;
};

const NS = "http://www.w3.org/2000/svg";
const HIT = 44;
/** A touch becomes a scrub only after this much sideways travel, more sideways than down. */
const SLOP = 8;

export class Profile {
  private width = 0;
  private height = 0;
  private d = 0;
  private readonly clip: SVGRectElement;
  private readonly cursor: SVGLineElement;
  private readonly dot: SVGCircleElement;
  private readonly ahead: SVGPathElement;
  private readonly walked: SVGPathElement;
  private readonly ridge: SVGPathElement;
  private readonly ticks: SVGGElement;
  private readonly observer: ResizeObserver;
  private groups: Array<{ el: HTMLButtonElement; marks: LaneMark[] }> = [];
  private lit: { kind: LaneMark["kind"]; index: number } | null = null;
  private stop = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly svg: SVGSVGElement,
    private readonly lane: HTMLElement,
    private readonly track: Track,
    private readonly marks: LaneMark[],
    private readonly on: ProfileEvents,
  ) {
    svg.innerHTML = `<defs><clipPath id="rc-walked-clip"><rect x="0" y="0" width="0" height="1000"/></clipPath></defs>
      <path class="rc-ahead"/><path class="rc-walked" clip-path="url(#rc-walked-clip)"/><g class="rc-ticks"></g><path class="rc-ridge"/>
      <line class="rc-cursor" y1="0"/><circle class="rc-dot" r="7"/>`;
    this.clip = svg.querySelector("clipPath rect")!;
    this.ahead = svg.querySelector(".rc-ahead")!;
    this.walked = svg.querySelector(".rc-walked")!;
    this.ridge = svg.querySelector(".rc-ridge")!;
    this.ticks = svg.querySelector(".rc-ticks")!;
    this.cursor = svg.querySelector(".rc-cursor")!;
    this.dot = svg.querySelector(".rc-dot")!;
    host.setAttribute("aria-valuemax", String(Math.round(track.total)));
    lane.hidden = marks.length === 0;
    lane.setAttribute("role", "toolbar");
    lane.setAttribute("aria-label", "Photos and waypoints");
    this.bind();
    this.bindLane();
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(host);
    this.draw();
  }

  private x(d: number): number {
    return this.track.total > 0 ? (d / this.track.total) * this.width : 0;
  }

  private y(e: number | null): number {
    const t = this.track;
    const pad = 8;
    if (e == null || !t.hasElevation) return this.height * 0.6;
    // At least 30 m of height on the axis, so a flat walk does not read as a climb.
    const span = Math.max(t.hi - t.lo, 30);
    const mid = (t.hi + t.lo) / 2;
    return this.height - pad - ((e - (mid - span / 2)) / span) * (this.height - 2 * pad);
  }

  draw(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return;
    this.width = w;
    this.height = h;
    this.svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const rows = this.track.rows;
    // At most two points per pixel column.
    const step = Math.max(1, Math.floor(rows.length / (w * 2)));
    let line = "";
    let last = -1;
    for (let i = 0; i < rows.length; i += step) {
      line += `${line ? "L" : "M"}${this.x(rows[i][4]).toFixed(1)} ${this.y(rows[i][2]).toFixed(1)}`;
      last = i;
    }
    if (last !== rows.length - 1) {
      const r = rows[rows.length - 1];
      line += `L${this.x(r[4]).toFixed(1)} ${this.y(r[2]).toFixed(1)}`;
    }
    const area = `${line}L${w} ${h}L0 ${h}Z`;
    this.ahead.setAttribute("d", area);
    this.walked.setAttribute("d", area);
    this.ridge.setAttribute("d", line);
    this.cursor.setAttribute("y2", String(h));
    this.layoutLane();
    this.set(this.d);
  }

  /** Marks within 44 px of a group's first mark join it; each group is one button, 44 px apart or more. */
  private layoutLane(): void {
    const sorted = [...this.marks].sort((a, b) => a.d - b.d);
    const found: Array<{ x: number; marks: LaneMark[] }> = [];
    for (const m of sorted) {
      const x = this.x(m.d);
      const g = found[found.length - 1];
      if (g && x - g.x < HIT) g.marks.push(m);
      else found.push({ x, marks: [m] });
    }
    // Keep each button inside the lane; a group pushed in from an edge stays 44 px from its neighbour.
    const half = HIT / 2;
    for (let i = 0; i < found.length; i++) found[i].x = Math.max(found[i].x, half, i ? found[i - 1].x + HIT : -Infinity);
    for (let i = found.length - 1; i >= 0; i--) found[i].x = Math.min(found[i].x, this.width - half, i < found.length - 1 ? found[i + 1].x - HIT : Infinity);
    this.lane.replaceChildren();
    this.ticks.replaceChildren();
    this.groups = found.map((g, i) => {
      const el = document.createElement("button");
      el.type = "button";
      el.tabIndex = i === this.stop ? 0 : -1;
      el.style.left = `${g.x}px`;
      const face = document.createElement("span");
      if (g.marks.length > 1) {
        face.className = "rc-count";
        face.textContent = String(g.marks.length);
      } else face.innerHTML = g.marks[0].kind === "photo" ? ICONS.photo16 : ICONS.flag16;
      el.append(face);
      el.setAttribute("aria-label", this.on.label(g.marks));
      el.addEventListener("click", () => {
        this.stop = i;
        this.on.mark(g.marks);
      });
      this.lane.append(el);
      for (const m of g.marks) {
        const t = document.createElementNS(NS, "line");
        t.setAttribute("class", "rc-tick");
        const x = this.x(m.d).toFixed(1);
        t.setAttribute("x1", x);
        t.setAttribute("x2", x);
        t.setAttribute("y1", "0");
        t.setAttribute("y2", String(this.y(this.track.at(m.d).e)));
        this.ticks.append(t);
      }
      return { el, marks: g.marks };
    });
    if (this.stop >= this.groups.length) this.stop = 0;
    this.paintLit();
  }

  /** Moves the cursor, the dot and the walked fill to `d` metres. */
  set(d: number): void {
    this.d = d;
    const x = this.x(d);
    const p = this.track.at(d);
    this.clip.setAttribute("width", String(Math.max(0, x)));
    this.cursor.setAttribute("x1", x.toFixed(1));
    this.cursor.setAttribute("x2", x.toFixed(1));
    this.dot.setAttribute("cx", x.toFixed(1));
    this.dot.setAttribute("cy", this.y(p.e).toFixed(1));
    this.host.setAttribute("aria-valuenow", String(Math.round(d)));
    this.host.setAttribute("aria-valuetext", this.on.valueText(d));
  }

  /** Lights the button holding this mark, or none. */
  highlight(kind: LaneMark["kind"] | null, index = -1): void {
    this.lit = kind ? { kind, index } : null;
    this.paintLit();
  }

  private paintLit(): void {
    for (const g of this.groups) g.el.classList.toggle("rc-on", !!this.lit && g.marks.some((m) => m.kind === this.lit!.kind && m.index === this.lit!.index));
  }

  /** Re-reads the buttons' names, after a change of units. */
  relabel(): void {
    for (const g of this.groups) g.el.setAttribute("aria-label", this.on.label(g.marks));
  }

  /** The lane is one tab stop; the arrow keys move along it. */
  private bindLane(): void {
    this.lane.addEventListener("keydown", (e) => {
      const i = this.groups.findIndex((g) => g.el === document.activeElement);
      if (i < 0 || e.altKey || e.metaKey || e.ctrlKey) return;
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: this.groups.length - 1 }[e.key];
      if (to == null) return;
      e.preventDefault();
      this.stop = Math.max(0, Math.min(this.groups.length - 1, to));
      this.groups.forEach((g, j) => (g.el.tabIndex = j === this.stop ? 0 : -1));
      this.groups[this.stop].el.focus();
    });
  }

  private bind(): void {
    const dAt = (clientX: number) => {
      const r = this.host.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width))) * this.track.total;
    };
    // A mouse scrubs at once. A finger first has to show it means sideways: up and down stays the page's scroll.
    let drag: { id: number; x0: number; y0: number; started: boolean; mouse: boolean } | null = null;
    this.host.addEventListener("pointerdown", (e) => {
      if (drag || (e.pointerType === "mouse" && e.button !== 0)) return;
      drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, started: e.pointerType === "mouse", mouse: e.pointerType === "mouse" };
      if (drag.mouse) {
        this.host.setPointerCapture(e.pointerId);
        this.on.scrub(dAt(e.clientX), "start");
      }
    });
    this.host.addEventListener("pointermove", (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (!drag.started) {
        const dx = Math.abs(e.clientX - drag.x0);
        const dy = Math.abs(e.clientY - drag.y0);
        if (dx <= SLOP || dx <= dy) return;
        drag.started = true;
        this.host.setPointerCapture(e.pointerId);
        this.on.scrub(dAt(e.clientX), "start");
        return;
      }
      this.on.scrub(dAt(e.clientX), "move");
    });
    this.host.addEventListener("pointerup", (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const { started, x0, y0 } = drag;
      drag = null;
      if (started) this.on.scrub(dAt(e.clientX), "end");
      else if (Math.hypot(e.clientX - x0, e.clientY - y0) <= SLOP) {
        // A still tap commits where it lifts.
        this.on.scrub(dAt(e.clientX), "start");
        this.on.scrub(dAt(e.clientX), "end");
      }
    });
    this.host.addEventListener("pointercancel", (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const { started } = drag;
      drag = null;
      if (started) this.on.scrub(this.d, "cancel");
    });
    this.host.addEventListener("keydown", (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        this.on.toggle();
        return;
      }
      const t = this.track.total;
      const steps: Record<string, number> = { ArrowRight: t / 100, ArrowUp: t / 100, ArrowLeft: -t / 100, ArrowDown: -t / 100, PageUp: t / 10, PageDown: -t / 10 };
      let next: number | null = null;
      if (e.key in steps) next = this.d + steps[e.key];
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = t;
      if (next == null) return;
      e.preventDefault();
      this.on.scrub(Math.max(0, Math.min(t, next)), "end");
    });
  }

  /** For the gate: the lane buttons' centres and counts. */
  laneLayout(): Array<{ x: number; count: number }> {
    return this.groups.map((g) => ({ x: parseFloat(g.el.style.left), count: g.marks.length }));
  }

  destroy(): void {
    this.observer.disconnect();
  }
}
