// The live screen's map (Phase 3): the region pack's trail map with the route to follow, your
// track so far, the next junction, the marks (where the car is, the route's end, your waypoints
// and photos, map/marks.ts) and your dot with its heading and accuracy ring. The dot is fed by
// the recorder's own fixes (one source for the map and the numbers; before the first, the last
// known position, grey with its age), and by the compass for
// heading while you stand still. Off route, a dashed line runs from you to the nearest point of
// the route. The camera follows you with the dot low on the map, so more ground ahead shows,
// until you move the map; the follow button brings it back. Made when a recording starts,
// removed when it stops.
//
// Colours are the shared map tokens in style.css: --map-route (wide, cased, drawn over the track
// and over trail labels, so it never breaks) and --map-track (thin, a hue no trail class uses).
// The route is drawn only from where you are on it onward; behind you it is left out, so the
// track shows where you have been, on a way back too.
import { LngLatBounds, Map as MapLibre, Marker, AttributionControl, type GeoJSONSource } from "maplibre-gl";
import type { Junction, Mark } from "../recorder";
import type { Packs } from "../packs/loader";
import { bindMap, packStyle } from "../map/map-style";
import { addMarkImages, markLayer } from "../map/marks";
import { effectiveFlavor } from "../shared";
import { cumulative, nearestOn, pointAt, type LL } from "./geo";
import { moveCamera } from "../shared/motion";
import { foldCredit } from "../shared/credit";
import { fitAge, markAge, meElement } from "../map/location";
import { watchPosition, type Position, type PositionState } from "../shared/position";

type Fix = { lon: number; lat: number; acc: number | null; brg: number | null; spd: number | null };
type Geometry = { type: "LineString"; coordinates: LL[] } | { type: "Point"; coordinates: LL } | { type: "Polygon"; coordinates: LL[][] };
type FC = { type: "FeatureCollection"; features: Array<{ type: "Feature"; properties: Record<string, unknown>; geometry: Geometry }> };

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const empty = (): FC => ({ type: "FeatureCollection", features: [] });
const lineFC = (coords: readonly LL[]): FC =>
  coords.length > 1 ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords as LL[] } }] } : empty();
const pointFC = (p: LL | null): FC => (p ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: p } }] } : empty());

function ring(lon: number, lat: number, m: number): FC {
  const coords: LL[] = [];
  const dLat = m / 111_320;
  const dLon = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    coords.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [coords] } }] };
}

export class LiveMap {
  readonly ready: Promise<boolean>;
  private map: MapLibre | null = null;
  private unbind: (() => void) | null = null;
  private marker: Marker;
  private dot: HTMLElement;
  private route: LL[] = [];
  private routeCum: number[] = [];
  private progressM: number | null = null;
  private track: LL[] = [];
  private car: LL | null = null;
  private marks: Mark[] = [];
  private next: Junction | null = null;
  private fix: Fix | null = null;
  private offRoute = false;
  private compass: number | null = null;
  private following = true;
  private fitted = false;
  private removed = false;
  private shared: Position | null = null;
  private sharedState: PositionState = "off";
  private fixAt = 0;
  private stopWatching: () => void;

  constructor(
    private container: HTMLElement,
    packs: Packs,
    private followButton: HTMLButtonElement,
  ) {
    this.dot = meElement();
    this.marker = new Marker({ element: this.dot, rotationAlignment: "map", pitchAlignment: "map" });
    followButton.addEventListener("click", () => {
      this.following = true;
      followButton.hidden = true;
      this.pad();
      if (this.fix && this.map) moveCamera(this.map, { center: [this.fix.lon, this.fix.lat], zoom: Math.max(this.map.getZoom(), 15), duration: 400 });
    });
    this.ready = this.start(packs);
    this.stopWatching = watchPosition((p, state) => {
      this.shared = p;
      this.sharedState = state;
      this.paintShared();
    });
  }

  /** Before the first recorder fix the dot is the last known position; later, only its age. */
  private paintShared() {
    const map = this.map;
    const p = this.shared;
    if (!map || !p) return;
    // A recorder fix just handed to setFix beats the copy kept from an earlier run.
    const current = this.sharedState === "live" || (p.source === "last-known" && Date.now() - this.fixAt < 15_000);
    markAge(this.dot, current ? null : p.at);
    if (!current) {
      this.dot.querySelector<HTMLElement>(".me-cone")!.hidden = true;
      this.marker.setRotation(map.getBearing());
    }
    fitAge(this.dot);
    if (this.fix) return;
    this.marker.setLngLat([p.lon, p.lat]);
    if (!this.dot.isConnected) this.marker.addTo(map);
    this.set("live-ring", current ? ring(p.lon, p.lat, p.accuracyM ?? 0) : empty());
    if (!this.fitted && this.route.length < 2 && this.track.length < 2) map.jumpTo({ center: [p.lon, p.lat], zoom: 15 });
  }

  private async start(packs: Packs): Promise<boolean> {
    await packs.ready();
    const style = await packStyle(packs);
    if (!style || this.removed) return false;
    const map = new MapLibre({
      container: this.container,
      style: style(effectiveFlavor()),
      center: [-122.5776, 37.9293],
      zoom: 14,
      maxZoom: 17,
      attributionControl: false,
    });
    this.map = map;
    map.addControl(new AttributionControl({ compact: true }), "bottom-right");
    foldCredit(map);
    this.unbind = bindMap(map, style);
    map.on("render", () => fitAge(this.dot));
    map.on("style.load", () => this.addLayers());
    map.on("resize", () => this.pad());
    map.on("dragstart", (e) => {
      if (!(e as { originalEvent?: Event }).originalEvent) return;
      this.following = false;
      this.followButton.hidden = false;
    });
    window.addEventListener("deviceorientationabsolute", this.onOrientation);
    await new Promise<void>((r) => map.once("load", () => r()));
    this.pad();
    this.fit();
    this.paintShared();
    return true;
  }

  /** While following, the dot sits a third of the way up from the bottom. */
  private pad() {
    const map = this.map;
    if (!map) return;
    const h = map.getContainer().clientHeight;
    map.setPadding(this.following ? { top: Math.round(h * 0.3), bottom: 0, left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 });
  }

  private onOrientation = (e: Event) => {
    const alpha = (e as DeviceOrientationEvent).alpha;
    if (alpha === null) return;
    this.compass = (360 - alpha + (screen.orientation?.angle ?? 0)) % 360;
    this.drawHeading();
  };

  private addLayers() {
    const map = this.map;
    if (!map) return;
    addMarkImages(map);
    const add = (id: string, data: FC) => {
      if (!map.getSource(id)) map.addSource(id, { type: "geojson", data });
    };
    add("live-route", lineFC(this.ahead()));
    add("live-track", lineFC(this.track));
    add("live-gap", this.gapData());
    add("live-ring", this.fix ? ring(this.fix.lon, this.fix.lat, this.fix.acc ?? 0) : empty());
    add("live-next", pointFC(this.next ? [this.next.lon, this.next.lat] : null));
    add("live-marks", this.marksData());
    const width = (a: number, b: number) => ["interpolate", ["linear"], ["zoom"], 10, a, 16, b] as unknown as number;
    const round = { "line-cap": "round", "line-join": "round" } as const;
    // Track first and thin; the route over it, wide and cased, over the labels too.
    map.addLayer({ id: "live-ring-fill", type: "fill", source: "live-ring", paint: { "fill-color": css("--me-ring") } });
    map.addLayer({ id: "live-ring-line", type: "line", source: "live-ring", paint: { "line-color": css("--me"), "line-width": 1.5 } });
    map.addLayer({ id: "live-track-casing", type: "line", source: "live-track", layout: round, paint: { "line-color": css("--map-track-casing"), "line-width": width(3.5, 5.5) } });
    map.addLayer({ id: "live-track", type: "line", source: "live-track", layout: round, paint: { "line-color": css("--map-track"), "line-width": width(1.5, 2.5) } });
    map.addLayer({ id: "live-route-casing", type: "line", source: "live-route", layout: round, paint: { "line-color": css("--map-route-casing"), "line-width": width(6, 11) } });
    map.addLayer({ id: "live-route", type: "line", source: "live-route", layout: round, paint: { "line-color": css("--map-route"), "line-width": width(3, 6) } });
    map.addLayer({ id: "live-gap", type: "line", source: "live-gap", layout: { "line-cap": "round" }, paint: { "line-color": css("--ink"), "line-width": 2, "line-dasharray": [1.5, 2] } });
    map.addLayer({ id: "live-next", type: "circle", source: "live-next", paint: { "circle-radius": 8, "circle-color": css("--paper"), "circle-stroke-color": css("--map-route"), "circle-stroke-width": 4 } });
    map.addLayer(markLayer("live-marks", "live-marks"));
  }

  /** The route from your progress on it to its end; all of it before the first fix on it. */
  private ahead(): LL[] {
    const at = this.progressM;
    if (at === null || this.route.length < 2 || at <= 0) return this.route;
    const out: LL[] = [pointAt(this.route, this.routeCum, at)];
    for (let i = 0; i < this.route.length; i++) if (this.routeCum[i] > at) out.push(this.route[i]);
    return out;
  }

  /** Where you are along the route; redrawn when it moved a few metres. */
  setProgress(m: number | null) {
    if (m === this.progressM || (m !== null && this.progressM !== null && Math.abs(m - this.progressM) < 3)) return;
    this.progressM = m;
    this.set("live-route", lineFC(this.ahead()));
  }

  private marksData(): FC {
    const feats: FC["features"] = [];
    if (this.car) feats.push({ type: "Feature", properties: { kind: "start" }, geometry: { type: "Point", coordinates: this.car } });
    if (this.route.length > 1) feats.push({ type: "Feature", properties: { kind: "finish" }, geometry: { type: "Point", coordinates: this.route[this.route.length - 1] } });
    for (const m of this.marks) feats.push({ type: "Feature", properties: { kind: m.kind }, geometry: { type: "Point", coordinates: [m.lon, m.lat] } });
    return { type: "FeatureCollection", features: feats };
  }

  /** Off route: from your dot to the nearest point of the route. */
  private gapData(): FC {
    if (!this.offRoute || !this.fix || this.route.length < 2) return empty();
    const here: LL = [this.fix.lon, this.fix.lat];
    const at = nearestOn(this.route, this.routeCum, here);
    return lineFC([here, pointAt(this.route, this.routeCum, at.atM)]);
  }

  private set(id: string, data: FC) {
    (this.map?.getSource(id) as GeoJSONSource | undefined)?.setData(data);
  }

  /** Shows the route, or the track alone, in view; once, before the first fix takes over. */
  private fit() {
    const map = this.map;
    if (!map || this.fitted) return;
    const pts = this.route.length > 1 ? this.route : this.track;
    if (this.fix) {
      this.fitted = true;
      map.jumpTo({ center: [this.fix.lon, this.fix.lat], zoom: 15 });
      return;
    }
    if (pts.length > 1) {
      const b = new LngLatBounds();
      for (const p of pts) b.extend(p);
      map.fitBounds(b, { padding: 36, animate: false, maxZoom: 16 });
    }
  }

  setRoute(line: readonly LL[]) {
    this.route = line.map((p) => [p[0], p[1]] as LL);
    this.routeCum = cumulative(this.route);
    this.progressM = null;
    this.set("live-route", lineFC(this.ahead()));
    this.set("live-marks", this.marksData());
    this.set("live-gap", this.gapData());
    if (!this.fix) this.fit();
  }

  /**
   * The track so far. Re-sent to the map at most every 2 s (the last call always lands), so a
   * long hike does not upload its whole line on every fix.
   */
  private trackTimer = 0;
  private trackSentAt = 0;
  setTrack(coords: readonly LL[]) {
    const hadCar = this.car !== null;
    this.track = coords as LL[];
    this.car = this.track[0] ?? this.car;
    if (!hadCar && this.car) this.set("live-marks", this.marksData());
    const send = () => {
      this.trackTimer = 0;
      this.trackSentAt = performance.now();
      this.set("live-track", lineFC(this.track));
    };
    const wait = 2000 - (performance.now() - this.trackSentAt);
    if (wait <= 0) send();
    else if (!this.trackTimer) this.trackTimer = window.setTimeout(send, wait);
  }

  setMarks(marks: readonly Mark[]) {
    this.marks = [...marks];
    this.set("live-marks", this.marksData());
  }

  setNext(j: Junction | null) {
    if (j === this.next) return;
    this.next = j;
    this.set("live-next", pointFC(j ? [j.lon, j.lat] : null));
  }

  setOffRoute(off: boolean) {
    if (off === this.offRoute) return;
    this.offRoute = off;
    this.set("live-gap", this.gapData());
  }

  setFix(f: Fix) {
    this.fix = f;
    this.fixAt = Date.now();
    const map = this.map;
    if (!map) return;
    this.marker.setLngLat([f.lon, f.lat]);
    if (!this.dot.isConnected) this.marker.addTo(map);
    this.set("live-ring", ring(f.lon, f.lat, f.acc ?? 0));
    this.set("live-gap", this.gapData());
    this.drawHeading();
    this.paintShared();
    if (!this.fitted) this.fit();
    else if (this.following && !map.isMoving()) moveCamera(map, { center: [f.lon, f.lat], duration: 500 });
  }

  private drawHeading() {
    const f = this.fix;
    const moving = f && f.spd !== null && f.spd > 1 && f.brg !== null;
    const heading = moving ? f!.brg : this.compass;
    const cone = this.dot.querySelector<HTMLElement>(".me-cone")!;
    cone.hidden = heading === null || heading === undefined;
    if (heading !== null && heading !== undefined) this.marker.setRotation(heading);
  }

  resize() {
    this.map?.resize();
  }

  /** Resolves when everything in view is drawn (the headless gate waits on it). */
  async idle(): Promise<void> {
    const map = this.map;
    if (!map) return;
    if (map.loaded() && map.areTilesLoaded() && !map.isMoving()) return;
    await Promise.race([new Promise<void>((r) => map.once("idle", () => r())), new Promise<void>((r) => setTimeout(r, 10_000))]);
  }

  remove() {
    this.removed = true;
    this.stopWatching();
    clearTimeout(this.trackTimer);
    window.removeEventListener("deviceorientationabsolute", this.onOrientation);
    this.unbind?.();
    this.marker.remove();
    this.map?.remove();
    this.map = null;
  }
}
