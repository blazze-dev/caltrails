// Your position on the map: a dot with a heading cone and an accuracy ring. Uses the WebView's
// geolocation (GPS works in airplane mode) while the Map tab is on screen, and the compass for
// heading when standing still. Starts by itself only when location is already allowed.
import { Marker, type GeoJSONSource, type Map } from "maplibre-gl";
import { ICONS } from "../icons";
import { onThemeChange } from "../shared";
import { moveCamera } from "../shared/motion";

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

export class LocationLayer {
  private watch: number | null = null;
  private wanted = false;
  private centerNext = false;
  private last: GeolocationPosition | null = null;
  private compass: number | null = null;
  private marker: Marker;
  private el: HTMLElement;
  private paused = true;

  constructor(
    private map: Map,
    private button: HTMLButtonElement,
    private banner: HTMLElement,
  ) {
    this.el = document.createElement("div");
    this.el.className = "me";
    this.el.innerHTML = `<div class="me-cone" hidden></div><div class="me-dot"></div>`;
    this.marker = new Marker({ element: this.el, rotationAlignment: "map", pitchAlignment: "map" });
    this.button.addEventListener("click", () => this.locate());
    this.banner.addEventListener("click", () => this.showBanner(null));
    map.on("style.load", () => this.addLayers());
    if (map.isStyleLoaded()) this.addLayers();
    // The Map tab lives as long as the app, so this listener does too.
    onThemeChange(() => this.paintRing());
    void navigator.permissions
      ?.query({ name: "geolocation" as PermissionName })
      .then((p) => {
        if (p.state === "granted") {
          this.wanted = true;
          if (!this.paused) this.startWatch();
        }
      })
      .catch(() => {});
    document.addEventListener("visibilitychange", () => void this.recheck());
    this.resume();
  }

  /** Back from Android settings with location now allowed: drop the banner and start. */
  private async recheck() {
    if (document.visibilityState !== "visible" || this.banner.dataset.kind !== "denied") return;
    const state = await navigator.permissions?.query({ name: "geolocation" as PermissionName }).then((p) => p.state).catch(() => null);
    if (state !== "granted") return;
    this.showBanner(null);
    this.setButton("on");
    this.wanted = true;
    if (!this.paused) this.startWatch();
  }

  /** The Map tab came into view. */
  resume() {
    this.paused = false;
    if (this.wanted) this.startWatch();
  }

  /** The Map tab left the screen: stop GPS and the compass to save battery. */
  pause() {
    this.paused = true;
    this.stopWatch();
  }

  private locate() {
    this.wanted = true;
    this.centerNext = true;
    if (this.last) this.center(this.last);
    else this.showBanner("finding");
    this.stopWatch();
    this.startWatch();
  }

  private startWatch() {
    if (this.watch !== null || !navigator.geolocation) return;
    this.watch = navigator.geolocation.watchPosition(
      (pos) => this.onFix(pos),
      (err) => this.onError(err),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
    window.addEventListener("deviceorientationabsolute", this.onOrientation);
  }

  private stopWatch() {
    if (this.watch !== null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
    window.removeEventListener("deviceorientationabsolute", this.onOrientation);
  }

  private onOrientation = (e: Event) => {
    const alpha = (e as DeviceOrientationEvent).alpha;
    if (alpha === null) return;
    const screenAngle = screen.orientation?.angle ?? 0;
    this.compass = (360 - alpha + screenAngle) % 360;
    this.drawHeading();
  };

  private onFix(pos: GeolocationPosition) {
    this.last = pos;
    this.setButton("on");
    if (this.banner.dataset.kind === "finding" || this.banner.dataset.kind === "nofix") this.showBanner(null);
    const { longitude: lon, latitude: lat, accuracy } = pos.coords;
    this.marker.setLngLat([lon, lat]);
    if (!this.marker.getElement().isConnected) this.marker.addTo(this.map);
    (this.map.getSource("me-accuracy") as GeoJSONSource | undefined)?.setData(circle(lon, lat, accuracy));
    this.drawHeading();
    if (this.centerNext) this.center(pos);
  }

  private onError(err: GeolocationPositionError) {
    if (err.code === err.PERMISSION_DENIED) {
      this.wanted = false;
      this.stopWatch();
      this.setButton("off");
      this.showBanner("denied");
    } else if (!this.last) {
      this.showBanner("nofix");
    }
  }

  private center(pos: GeolocationPosition) {
    this.centerNext = false;
    moveCamera(this.map, { center: [pos.coords.longitude, pos.coords.latitude], zoom: Math.max(this.map.getZoom(), 14), duration: 600 });
  }

  private drawHeading() {
    const c = this.last?.coords;
    const moving = c && c.speed !== null && c.speed > 1 && c.heading !== null && !Number.isNaN(c.heading);
    const heading = moving ? c!.heading : this.compass;
    const cone = this.el.querySelector<HTMLElement>(".me-cone")!;
    cone.hidden = heading === null || heading === undefined;
    if (heading !== null && heading !== undefined) this.marker.setRotation(heading);
  }

  private paintRing() {
    const { line, fill } = ring();
    if (this.map.getLayer("me-accuracy-fill")) this.map.setPaintProperty("me-accuracy-fill", "fill-color", fill);
    if (this.map.getLayer("me-accuracy-line")) this.map.setPaintProperty("me-accuracy-line", "line-color", line);
  }

  private addLayers() {
    const { line, fill } = ring();
    if (!this.map.getSource("me-accuracy")) {
      const c = this.last?.coords;
      this.map.addSource("me-accuracy", {
        type: "geojson",
        data: c ? circle(c.longitude, c.latitude, c.accuracy) : { type: "FeatureCollection", features: [] },
      });
    }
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
