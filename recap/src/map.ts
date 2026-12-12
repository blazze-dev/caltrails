// The 3D map of a recap: MapLibre GL JS 6.20.0 with the app's trail style over the recap's own
// tiles, terrain in 3D, the track, the hiker's dot and the photos and waypoints where they were
// taken. Two cameras: the whole hike from above, or following the dot from behind.
//
// The follow camera is set every frame from targets (step), never by a running animation, so any
// input retargets it instead of stopping it half way: a sideways drag or two fingers turn it,
// pinch and wheel zoom it, and when a ridge covers the dot it tilts down and backs off until the
// dot shows again.
import { Map as MapLibre, Marker, addProtocol, setWorkerUrl, type GeoJSONSourceSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { HikeJson } from "../../app/src/share/format";
import { recapStyle, template, terrainTile, trackLayers, walkedGradient, TRACK_COLORS, type HeightCache, type RecapScheme } from "../../app/src/share/map";
import { ICONS } from "./icons";
import type { Track } from "./track";

setWorkerUrl(workerUrl);

// Tiles come from this recap's own folder. A base tile it does not carry is empty; a terrain tile
// it does not carry is drawn from a lower zoom it does (a corridor's edge, the sea). Never an error.
const missing = new Set<string>();
async function tileBytes(rel: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (missing.has(rel)) return null;
  const res = await fetch(new URL(rel, document.baseURI), { signal });
  if (res.ok) return res.arrayBuffer();
  if (res.status === 404) {
    missing.add(rel);
    return null;
  }
  throw new Error(`tile ${rel} answered ${res.status}`);
}
const heights: HeightCache = new Map();
const fallbacks = { terrain: 0 };
(window as unknown as { __recapTiles: typeof fallbacks }).__recapTiles = fallbacks;
addProtocol("recap", async (req, abort) => {
  const rel = req.url.slice("recap://".length);
  const data = await tileBytes(rel, abort.signal);
  if (data) return { data };
  const t = /^terrain\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(rel);
  if (!t) return { data: new ArrayBuffer(0) };
  fallbacks.terrain++;
  return { data: await terrainTile(Number(t[1]), Number(t[2]), Number(t[3]), (p) => tileBytes(p), heights) };
});

/** Slow out of rest, slow into rest. */
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const INTRO_MS = 900;
const PITCH = 62;
/** How far the camera tilts down and backs off, at most, while a ridge covers the dot. */
const PITCH_FLOOR = 20;
const ZOOM_BACK = 1;

export type MapEvents = {
  photo(index: number): void;
  waypoint(index: number): void;
  /** The viewer moved the camera by hand. */
  moved(): void;
  /** The accessible name of a pin. */
  label(kind: "photo" | "waypoint", index: number): string;
};

/** A camera; `pad` is the map padding [top, right, bottom, left], top being the follow lead. */
type Cam = { lon: number; lat: number; bearing: number; pitch: number; zoom: number; pad: [number, number, number, number] };

export class RecapMap {
  readonly map: MapLibre;
  readonly ready: Promise<void>;
  private readonly me: Marker;
  private readonly geo: number[];
  private readonly pins: Array<{ el: HTMLButtonElement; kind: "photo" | "waypoint"; index: number }> = [];
  private mode: "whole" | "follow" = "whole";
  private chase = 0;
  private offset = 0;
  private d = 0;
  private scheme: RecapScheme;
  private zoomGoal: number;
  private pitchGoal = PITCH;
  private lift = 0;
  private clearSince = 0;
  private intro: { t0: number; from: Cam } | null = null;
  private settleUntil = 0;
  private last = 0;
  /** Set by a pause: the camera stays where it stopped until the dot or the view moves again. */
  private frozen = false;
  /** The camera this class last set, to tell its own moves from the viewer's. */
  private applied: { zoom: number; pitch: number; bearing: number } | null = null;
  private applying = false;
  private readonly coarse = matchMedia("(pointer: coarse)").matches;

  constructor(
    private readonly host: HTMLElement,
    private readonly hike: HikeJson,
    private readonly track: Track,
    private readonly on: MapEvents,
    private readonly reducedMotion: boolean,
  ) {
    this.scheme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    this.zoomGoal = host.clientWidth < 600 ? 14.6 : 15.1;
    // Cumulative length along the drawn line, for the walked part's share (line-progress).
    this.geo = [0];
    const rows = track.rows;
    for (let i = 1; i < rows.length; i++) {
      const k = Math.cos((rows[i][1] * Math.PI) / 180);
      this.geo.push(this.geo[i - 1] + Math.hypot((rows[i][0] - rows[i - 1][0]) * k, rows[i][1] - rows[i - 1][1]));
    }
    this.map = new MapLibre({
      container: host,
      style: this.style(),
      bounds: hike.bounds,
      fitBoundsOptions: { padding: this.padding() },
      attributionControl: false,
      keyboard: false,
      maxPitch: 78,
      pitch: 0,
      canvasContextAttributes: { antialias: true },
    });
    const el = document.createElement("div");
    el.className = "rc-me";
    this.me = new Marker({ element: el }).setLngLat([rows[0][0], rows[0][1]]).addTo(this.map);
    this.ready = new Promise((resolve) => this.map.once("load", () => resolve()));
    this.map.on("style.load", () => this.decorate());
    this.addPins();
    this.bindOrbit();
    this.bindKeys();
    this.gestures();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      this.scheme = e.matches ? "dark" : "light";
      this.map.setStyle(this.style());
    });
  }

  private style() {
    const base = document.baseURI;
    return recapStyle({
      scheme: this.scheme,
      base: "recap://base/{z}/{x}/{y}.mvt",
      terrain: "recap://terrain/{z}/{x}/{y}.webp",
      glyphs: template(new URL("/map/fonts/{fontstack}/{range}.pbf", base).href),
      sprite: new URL(`/map/sprites/${this.scheme}`, base).href,
      bounds: this.hike.tileBounds,
    });
  }

  /** Room around the whole hike for the pins, which stand above and beside their points. */
  private padding() {
    const w = this.host.clientWidth;
    const side = Math.round(Math.min(80, Math.max(60, w * 0.08)) / 4) * 4;
    return { top: 72, bottom: 36, left: side, right: side };
  }

  /** The follow camera keeps the dot in the lower part of the map, so more of the way ahead shows. */
  private leadPx() {
    return Math.round(this.host.clientHeight * 0.32);
  }

  /** Terrain, sky and the track, after every style load (a scheme change reloads the style). */
  private decorate(): void {
    const m = this.map;
    const css = getComputedStyle(document.documentElement);
    const token = (name: string) => css.getPropertyValue(name).trim();
    m.setTerrain({ source: "terrain3d", exaggeration: 1.3 });
    // The sky in the theme's own tokens: --sky above, the card colour at the horizon and in the fog.
    m.setSky({ "sky-color": token("--sky"), "horizon-color": token("--card"), "fog-color": token("--card"), "sky-horizon-blend": 0.7, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.35, "atmosphere-blend": 0 });
    const coords = this.track.coords();
    const track: GeoJSONSourceSpecification = { type: "geojson", lineMetrics: true, data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } } };
    const ends: GeoJSONSourceSpecification = { type: "geojson", data: { type: "MultiPoint", coordinates: [coords[0], coords[coords.length - 1]] } };
    m.addSource("track", track);
    m.addSource("ends", ends);
    for (const layer of trackLayers(this.scheme, { walked: true })) m.addLayer(layer);
    this.paintWalked();
  }

  /** Photos and waypoints on the map. They are not tab stops: the lane above the profile is. */
  private addPins(): void {
    const pin = (kind: "photo" | "waypoint", index: number, face: HTMLElement, lon: number, lat: number) => {
      const el = document.createElement("button");
      el.type = "button";
      el.tabIndex = -1;
      el.className = `rc-pin rc-pin-${kind}`;
      el.append(face);
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (kind === "photo") this.on.photo(index);
        else this.on.waypoint(index);
      });
      new Marker({ element: el, anchor: "bottom", offset: [0, 4] }).setLngLat([lon, lat]).addTo(this.map);
      this.pins.push({ el, kind, index });
    };
    this.hike.photos.forEach((p, i) => {
      const face = document.createElement("span");
      face.className = "rc-pin-face";
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = p.file;
      face.append(img);
      pin("photo", i, face, p.lon, p.lat);
    });
    this.hike.waypoints.forEach((w, i) => {
      const face = document.createElement("span");
      face.className = "rc-pin-face";
      face.innerHTML = ICONS.flag18;
      if (w.name) {
        const name = document.createElement("span");
        name.className = "rc-pin-name";
        name.textContent = w.name;
        face.append(name);
      }
      pin("waypoint", i, face, w.lon, w.lat);
    });
    this.relabel();
  }

  relabel(): void {
    for (const p of this.pins) p.el.setAttribute("aria-label", this.on.label(p.kind, p.index));
  }

  /** Phones: in the whole-hike view one finger scrolls the page and two move the map. */
  private gestures(): void {
    if (!this.coarse) return;
    if (this.mode === "whole") this.map.cooperativeGestures.enable();
    else this.map.cooperativeGestures.disable();
  }

  /** In the follow camera a sideways drag turns the view around the dot; up and down still scroll the page on a phone. */
  private bindOrbit(): void {
    const box = this.map.getCanvasContainer();
    let from: { x: number; y: number; id: number; pitch: number; offset: number } | null = null;
    box.addEventListener("pointerdown", (e) => {
      if (this.mode !== "follow" || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
      from = { x: e.clientX, y: e.clientY, id: e.pointerId, pitch: this.pitchGoal, offset: this.offset };
    });
    box.addEventListener("pointermove", (e) => {
      if (!from || from.id !== e.pointerId) return;
      this.offset = from.offset - (e.clientX - from.x) * 0.4;
      if (e.pointerType === "mouse") this.pitchGoal = Math.max(PITCH_FLOOR, Math.min(75, from.pitch - (e.clientY - from.y) * 0.25));
      this.touch();
      this.on.moved();
    });
    const end = (e: PointerEvent) => {
      if (from?.id === e.pointerId) from = null;
    };
    box.addEventListener("pointerup", end);
    box.addEventListener("pointercancel", end);
    // MapLibre's own handlers (wheel and pinch zoom, two-finger turn and tilt, right-drag) move the
    // camera between our frames; apply() reads what they changed and takes it as the new target.
    // Their events carry no originalEvent here, so any move keeps the loop alive.
    this.map.on("move", () => {
      if (this.mode === "follow" && !this.applying) this.touch();
    });
    const user = (e: unknown) => !!(e as { originalEvent?: Event }).originalEvent;
    for (const type of ["dragstart", "zoomstart", "pitchstart", "rotatestart"] as const)
      this.map.on(type, (e) => {
        if (user(e)) this.on.moved();
      });
  }

  /** Arrow keys, plus and minus on the focused map, applied at once. */
  private bindKeys(): void {
    const canvas = this.map.getCanvas();
    canvas.addEventListener("keydown", (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      const k = e.key;
      const zoom = k === "+" || k === "=" ? 1 : k === "-" || k === "_" ? -1 : 0;
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
      if (!zoom && !arrow) return;
      e.preventDefault();
      this.on.moved();
      if (this.mode === "follow") {
        if (zoom) this.zoomGoal = Math.max(10, Math.min(18, this.zoomGoal + zoom));
        if (arrow) {
          this.offset += arrow[0] * 15;
          this.pitchGoal = Math.max(PITCH_FLOOR, Math.min(75, this.pitchGoal - arrow[1] * 5));
        }
        this.intro = null;
        this.apply(performance.now());
        this.touch();
      } else if (zoom) this.map.jumpTo({ zoom: this.map.getZoom() + zoom });
      else if (arrow) this.map.panBy([arrow[0] * 100, arrow[1] * 100], { duration: 0 });
    });
  }

  /** Keeps the frame loop alive long enough to see whether the move covered the dot. */
  private touch(): void {
    this.frozen = false;
    this.settleUntil = performance.now() + 400;
    this.onBusy?.();
  }

  /** Set by the page: start its frame loop. */
  onBusy: (() => void) | null = null;

  private paintWalked(): void {
    const m = this.map;
    if (!m.getLayer("walked-line")) return;
    const p = this.track.at(this.d);
    const rows = this.track.rows;
    const i0 = Math.max(0, p.i - 1);
    const span = rows[p.i][4] - rows[i0][4];
    const f = span > 0 ? (p.d - rows[i0][4]) / span : 1;
    const share = (this.geo[i0] + (this.geo[p.i] - this.geo[i0]) * f) / (this.geo[this.geo.length - 1] || 1);
    const c = TRACK_COLORS[this.scheme];
    m.setPaintProperty("walked-line", "line-gradient", walkedGradient(c.line, share));
    m.setPaintProperty("walked-casing", "line-gradient", walkedGradient(c.casing, share));
  }

  /** Moves the dot to `d` metres along; the follow camera comes with it on the next frame. */
  setPosition(d: number): void {
    this.d = d;
    const p = this.track.at(d);
    this.me.setLngLat([p.lon, p.lat]);
    this.paintWalked();
    if (this.mode === "follow") this.touch();
  }

  /** The direction of travel a few hundred metres ahead, eased so GPS wiggles do not swing the view. */
  stepChase(dtMs: number, snap = false): void {
    const want = this.track.bearing(this.d, Math.min(260, this.track.total / 6));
    if (snap) {
      this.chase = want;
      return;
    }
    const diff = ((want - this.chase + 540) % 360) - 180;
    this.chase = (this.chase + diff * (1 - Math.exp(-dtMs / 1400)) + 360) % 360;
  }

  /** One frame of the follow camera. True while it still has somewhere to go. */
  step(now: number, playing: boolean): boolean {
    const dt = this.last ? Math.min(250, now - this.last) : 16;
    this.last = now;
    if (this.mode !== "follow" || this.frozen) return false;
    // Tilt-back eases the way the bearing does (stepChase): toward its goal by 1 - e^(-dt/tau),
    // quick to lift off a ridge, slow to settle back (design plan D.5).
    const ease = (goal: number, tauMs: number) => {
      this.lift += (goal - this.lift) * (1 - Math.exp(-dt / tauMs));
      if (Math.abs(goal - this.lift) < 1e-3) this.lift = goal;
    };
    if (this.covered()) {
      ease(1, 170);
      this.clearSince = now;
    } else if (playing && this.lift > 0 && now - this.clearSince > 1500) ease(0, 1000);
    this.apply(now);
    return this.intro != null || this.covered() || now < this.settleUntil || (playing && this.lift > 0);
  }

  private target(): Cam {
    const p = this.track.at(this.d);
    return {
      lon: p.lon,
      lat: p.lat,
      bearing: this.chase + this.offset,
      pitch: this.pitchGoal + (PITCH_FLOOR - this.pitchGoal) * this.lift,
      zoom: this.zoomGoal - ZOOM_BACK * this.lift,
      pad: [this.leadPx(), 0, 0, 0],
    };
  }

  /** Takes whatever the viewer changed since the last frame (zoom, tilt, turn) as the new target. */
  private adopt(): void {
    const a = this.applied;
    if (!a) return;
    const z = this.map.getZoom();
    const p = this.map.getPitch();
    const turn = ((this.map.getBearing() - a.bearing + 540) % 360) - 180;
    if (Math.abs(z - a.zoom) > 1e-3) {
      this.zoomGoal = z + ZOOM_BACK * this.lift;
      if (this.intro) this.intro.from.zoom = z;
    }
    if (Math.abs(p - a.pitch) > 1e-3) {
      if (this.lift < 1) this.pitchGoal = Math.max(PITCH_FLOOR, Math.min(75, (p - PITCH_FLOOR * this.lift) / (1 - this.lift)));
      if (this.intro) this.intro.from.pitch = p;
    }
    if (Math.abs(turn) > 1e-3) {
      this.offset += turn;
      if (this.intro) this.intro.from.bearing += turn;
    }
  }

  private apply(now: number): void {
    this.adopt();
    let c = this.target();
    if (this.intro) {
      const k = easeInOut(Math.min(1, (now - this.intro.t0) / INTRO_MS));
      const f = this.intro.from;
      const turn = ((c.bearing - f.bearing + 540) % 360) - 180;
      c = {
        lon: f.lon + (c.lon - f.lon) * k,
        lat: f.lat + (c.lat - f.lat) * k,
        bearing: f.bearing + turn * k,
        pitch: f.pitch + (c.pitch - f.pitch) * k,
        zoom: f.zoom + (c.zoom - f.zoom) * k,
        pad: f.pad.map((v, i) => v + (c.pad[i] - v) * k) as Cam["pad"],
      };
      if (k >= 1) this.intro = null;
    }
    this.applying = true;
    this.map.jumpTo({ center: [c.lon, c.lat], bearing: c.bearing, pitch: c.pitch, zoom: c.zoom, padding: { top: c.pad[0], right: c.pad[1], bottom: c.pad[2], left: c.pad[3] } });
    this.applying = false;
    this.applied = { zoom: this.map.getZoom(), pitch: this.map.getPitch(), bearing: this.map.getBearing() };
  }

  covered(): boolean {
    return this.me.getElement().classList.contains("maplibregl-marker-covered");
  }

  get following(): boolean {
    return this.mode === "follow";
  }

  bearing(): number {
    return this.map.getBearing();
  }

  /** Into the follow camera: the camera travels alongside the dot for 900 ms, or jumps with less motion. */
  follow(): void {
    this.map.stop();
    this.stepChase(0, true);
    const c = this.map.getCenter();
    const pd = this.map.getPadding();
    const from: Cam = { lon: c.lng, lat: c.lat, bearing: this.map.getBearing(), pitch: this.map.getPitch(), zoom: this.map.getZoom(), pad: [pd.top ?? 0, pd.right ?? 0, pd.bottom ?? 0, pd.left ?? 0] };
    this.mode = "follow";
    this.applied = null;
    this.host.classList.add("rc-follow");
    this.map.dragPan.disable();
    this.gestures();
    this.intro = this.reducedMotion ? null : { t0: performance.now(), from };
    this.apply(performance.now());
    this.touch();
  }

  /** The whole hike from above, tilted. */
  whole(animate = !this.reducedMotion): void {
    this.map.stop();
    this.intro = null;
    this.mode = "whole";
    this.host.classList.remove("rc-follow");
    this.map.dragPan.enable();
    this.gestures();
    // The fit's padding becomes the map's padding, so the follow camera's lead blends from it.
    const cam = this.map.cameraForBounds(this.hike.bounds, { padding: this.padding(), pitch: 45, bearing: 0, absolutePadding: true });
    if (!cam) return;
    const target = { ...cam, pitch: 45, bearing: 0 };
    if (animate) this.map.easeTo({ ...target, duration: 900, easing: easeInOut });
    else this.map.jumpTo(target);
  }

  /** Pause: whatever camera move is under way stops where it is. */
  hold(): void {
    this.map.stop();
    this.intro = null;
    this.frozen = true;
  }

  /** For the gate. */
  state() {
    return { covered: this.covered(), lift: this.lift, pitch: this.map.getPitch(), zoom: this.map.getZoom(), intro: !!this.intro, sky: this.map.getSky()?.["sky-color"] ?? null };
  }

  resize(): void {
    this.map.resize();
  }
}
