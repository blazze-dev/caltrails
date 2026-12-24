// Your position on the map: a dot with a heading cone and an accuracy ring, fed by the app's one
// position stream (shared/position.ts) while the Map tab is on screen, and by the compass for
// heading when standing still. An old position shows grey with its age.
import { Marker, type GeoJSONSource, type Map } from "maplibre-gl";
import { ICONS } from "../icons";
import { onThemeChange } from "../shared";
import { moveCamera } from "../shared/motion";
import { ageWords, askPosition, watchPosition, type Position, type PositionState } from "../shared/position";
import "./location.css";

type Banner = "finding" | "denied" | "nofix" | null;

const BANNER_TEXT: Record<Exclude<Banner, null>, string> = {
  finding: "Finding your location",
  denied: "Location is off for CalTrails. Allow it in Android settings, then try again.",
  nofix: "No location yet. The phone finds you faster under open sky.",
};

// The accuracy ring takes the look's own tokens (style.css, themes.gen.css): --map-me for the line
// (--me in Trailhead, 7:1 on the map ground in a named theme) and --me-ring for the fill, read
// when drawn and again on a theme change.
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ring = () => ({ line: css("--map-me") || css("--me"), fill: css("--me-ring") });

type Ring = { type: "Feature"; properties: Record<string, never>; geometry: { type: "Polygon"; coordinates: [number, number][][] } };

function circle(lon: number, lat: number, meters: number, steps = 64): Ring {
  const coords: [number, number][] = [];
  const dLat = meters / 111_320;
  const dLon = meters / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    coords.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [coords] } };
}

/** The dot's element: heading cone, dot and the age of an old position. */
export function meElement(): HTMLElement {
  const el = document.createElement("div");
  el.className = "me";
  el.innerHTML = `<div class="me-cone" hidden></div><div class="me-dot"></div><div class="me-age" hidden></div>`;
  return el;
}

/** Greys the dot and says how old the position is; a null time clears both. */
export function markAge(el: HTMLElement, at: number | null) {
  el.classList.toggle("stale", at !== null);
  const age = el.querySelector<HTMLElement>(".me-age")!;
  age.hidden = at === null;
  age.textContent = at === null ? "" : ageWords(at);
}

/** Keeps the age label whole: below the dot, else above it, else not shown. */
export function fitAge(el: HTMLElement) {
  const age = el.querySelector<HTMLElement>(".me-age")!;
  const box = el.closest(".maplibregl-map")?.getBoundingClientRect();
  if (age.hidden || !box) return;
  const fits = () => {
    const r = age.getBoundingClientRect();
    return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
  };
  age.classList.remove("above", "out");
  if (fits()) return;
  age.classList.add("above");
  if (!fits()) age.classList.add("out");
}

export class LocationLayer {
  private stop: (() => void) | null = null;
  private centerNext = false;
  private hasOpened = false;
  private moving = false;
  private noFixTimer = 0;
  private last: Position | null = null;
  private state: PositionState = "off";
  private compass: number | null = null;
  private marker: Marker;
  private el: HTMLElement;

  constructor(
    private map: Map,
    private button: HTMLButtonElement,
    private banner: HTMLElement,
  ) {
    this.el = meElement();
    this.marker = new Marker({ element: this.el, rotationAlignment: "map", pitchAlignment: "map" });
    this.button.addEventListener("click", () => void this.locate());
    this.banner.addEventListener("click", () => this.showBanner(null));
    map.on("style.load", () => this.addLayers());
    if (map.isStyleLoaded()) this.addLayers();
    map.on("render", () => fitAge(this.el));
    // A move of yours, or of anything else, ends the wait to centre on you.
    map.on("movestart", () => {
      if (!this.moving) this.centerNext = false;
    });
    // The Map tab lives as long as the app, so this listener does too.
    onThemeChange(() => this.paintRing());
    this.resume();
  }

  /** The Map tab came into view. */
  resume() {
    if (this.stop) return;
    window.addEventListener("deviceorientationabsolute", this.onOrientation);
    this.stop = watchPosition((p, state) => this.onPosition(p, state));
  }

  /** The Map tab left the screen: let go of GPS (it lingers briefly) and stop the compass. */
  pause() {
    this.stop?.();
    this.stop = null;
    window.removeEventListener("deviceorientationabsolute", this.onOrientation);
    clearTimeout(this.noFixTimer);
  }

  /**
   * The Map tab's first opening: centre on you, at once on the last known position and again
   * when a live fix lands. Only the first call counts. Do not call it when the map was opened
   * on a park or a hike.
   */
  opened() {
    if (this.hasOpened) return;
    this.hasOpened = true;
    this.centerNext = true;
    this.centerIfWaiting();
  }

  private async locate() {
    this.centerNext = true;
    if (this.last) this.centerIfWaiting();
    else this.showBanner("finding");
    if (!(await askPosition())) {
      this.centerNext = false;
      this.setButton("off");
      this.showBanner("denied");
      return;
    }
    clearTimeout(this.noFixTimer);
    this.noFixTimer = window.setTimeout(() => {
      if (!this.last) this.showBanner("nofix");
    }, 30_000);
  }

  private onOrientation = (e: Event) => {
    const alpha = (e as DeviceOrientationEvent).alpha;
    if (alpha === null) return;
    const screenAngle = screen.orientation?.angle ?? 0;
    this.compass = (360 - alpha + screenAngle) % 360;
    this.drawHeading();
  };

  private onPosition(p: Position | null, state: PositionState) {
    this.last = p;
    this.state = state;
    if (state === "live") {
      this.setButton("on");
      this.showBanner(null);
    }
    if (!p) return;
    this.marker.setLngLat([p.lon, p.lat]);
    markAge(this.el, state === "live" ? null : p.at);
    if (!this.el.isConnected) this.marker.addTo(this.map);
    (this.map.getSource("me-accuracy") as GeoJSONSource | undefined)?.setData(this.accuracy());
    this.drawHeading();
    fitAge(this.el);
    this.centerIfWaiting();
  }

  /** The ring is drawn for a live position only. */
  private accuracy(): Ring | { type: "FeatureCollection"; features: [] } {
    const p = this.last;
    return p && this.state === "live" && p.accuracyM !== null ? circle(p.lon, p.lat, p.accuracyM) : { type: "FeatureCollection", features: [] };
  }

  private centerIfWaiting() {
    const p = this.last;
    if (!this.centerNext || !p) return;
    this.moving = true;
    moveCamera(this.map, { center: [p.lon, p.lat], zoom: Math.max(this.map.getZoom(), 14), duration: 600 });
    this.moving = false;
    if (this.state === "live") this.centerNext = false;
  }

  private drawHeading() {
    const p = this.last;
    const cone = this.el.querySelector<HTMLElement>(".me-cone")!;
    // An old position has no heading, and its age stays upright.
    if (this.state !== "live") {
      cone.hidden = true;
      this.marker.setRotation(this.map.getBearing());
      return;
    }
    const moving = p && p.speedMs !== null && p.speedMs > 1 && p.headingDeg !== null;
    const heading = moving ? p!.headingDeg : this.compass;
    cone.hidden = heading === null;
    if (heading !== null) this.marker.setRotation(heading);
  }

  private paintRing() {
    const { line, fill } = ring();
    if (this.map.getLayer("me-accuracy-fill")) this.map.setPaintProperty("me-accuracy-fill", "fill-color", fill);
    if (this.map.getLayer("me-accuracy-line")) this.map.setPaintProperty("me-accuracy-line", "line-color", line);
  }

  private addLayers() {
    const { line, fill } = ring();
    if (!this.map.getSource("me-accuracy")) this.map.addSource("me-accuracy", { type: "geojson", data: this.accuracy() });
    const before = this.map.getLayer("contour-label") ? "contour-label" : undefined;
    if (!this.map.getLayer("me-accuracy-fill"))
      this.map.addLayer({ id: "me-accuracy-fill", type: "fill", source: "me-accuracy", paint: { "fill-color": fill } }, before);
    if (!this.map.getLayer("me-accuracy-line"))
      this.map.addLayer({ id: "me-accuracy-line", type: "line", source: "me-accuracy", paint: { "line-color": line, "line-width": 1.5 } }, before);
  }

  private setButton(state: "on" | "off") {
    this.button.innerHTML = state === "off" ? ICONS.locateOff : ICONS.locate;
    this.button.dataset.state = state;
  }

  private showBanner(kind: Banner) {
    this.banner.hidden = kind === null;
    this.banner.dataset.kind = kind ?? "";
    this.banner.textContent = kind ? BANNER_TEXT[kind] : "";
  }
}
