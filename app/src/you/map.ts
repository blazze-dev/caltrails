// Maps on the You tab: one hike's track, and every track drawn together. Same trail style and
// region pack as the Map tab (app/style/style.ts), without contours, plus your own lines in the
// route colour from you.css. Each map is made when its view opens and removed when it closes,
// so the WebView never holds more GL contexts than it shows.
import { AttributionControl, LngLatBounds, Map, addProtocol, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { flavorScheme, trailStyle, type FlavorName } from "../../style/style";
import { applyMapLayers, effectiveFlavor, onSettingsChange, onThemeChange } from "../shared";
import { addMarkImages, markLayer } from "../map/marks";
import type { Archives } from "./data";

setWorkerUrl(workerUrl);

// The map flavor from the theme setting (shared/theme.ts): Trailhead light or dark, which follows
// the phone by default, or a named theme's own flavor.
const flavor = (): FlavorName => effectiveFlavor();

// The pmtiles:// protocol is one global handler. The Map tab registers its own with the same
// three archives under the same keys, so whichever registers last serves both tabs alike.
let protocol: Protocol | null = null;
function register(a: Archives) {
  if (!protocol) {
    protocol = new Protocol();
    addProtocol("pmtiles", protocol.tile);
  }
  for (const p of [a.base, a.trails, a.terrain]) protocol.add(p);
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function style(a: Archives) {
  const key = (p: { source: { getKey(): string } }) => `pmtiles://${p.source.getKey()}`;
  const name = flavor();
  return trailStyle(name, {
    base: { url: key(a.base) },
    trails: { url: key(a.trails) },
    terrain: { url: key(a.terrain) },
    glyphs: new URL("map/fonts/{fontstack}/{range}.pbf", document.baseURI).href.replace(/%7B/g, "{").replace(/%7D/g, "}"),
    sprite: new URL(`map/sprites/${flavorScheme(name)}`, document.baseURI).href,
  });
}

export type Line = { id: string; coords: Array<[number, number]> };

export interface YouMap {
  map: Map;
  /** Draws the lines (replacing any before) and fits the view to them. */
  setLines(lines: Line[], opts?: { ends?: boolean; padding?: number }): void;
  /** Moves the profile's dot, or hides it with null. */
  setDot(at: [number, number] | null): void;
  /** Waypoints and photos as pins (Phase 3); a tap calls opts.onMark with the pin's index. */
  setMarks(marks: ReadonlyArray<{ kind: "waypoint" | "photo"; lat: number; lon: number }>): void;
  /** Resolves when the map has drawn everything in view. */
  idle(): Promise<void>;
  remove(): void;
}

/** Bounds of every coordinate, [[w, s], [e, n]]. */
export function boundsOf(lines: Line[]): [[number, number], [number, number]] | null {
  const b = new LngLatBounds();
  let any = false;
  for (const l of lines)
    for (const c of l.coords) {
      b.extend(c);
      any = true;
    }
  return any ? (b.toArray() as [[number, number], [number, number]]) : null;
}

/** Maps alive right now; the headless gate waits on them before each screenshot. */
const live = new Set<YouMap>();
(window as unknown as { __sbYouMapsIdle: () => Promise<number> }).__sbYouMapsIdle = async () => {
  await Promise.all([...live].map((m) => m.idle()));
  return live.size;
};

export function createYouMap(container: HTMLElement, archives: Archives, opts: { interactive: boolean; onPick?: (id: string) => void; onMark?: (index: number) => void }): YouMap {
  register(archives);
  let lines: Line[] = [];
  let ends = false;
  let padding = 32;
  let dot: [number, number] | null = null;
  let marks: ReadonlyArray<{ kind: "waypoint" | "photo"; lat: number; lon: number }> = [];
  const map = new Map({
    container,
    style: style(archives),
    interactive: opts.interactive,
    attributionControl: false,
    maxZoom: 17,
    bounds: [[-122.65, 37.85], [-122.5, 37.95]],
    fitBoundsOptions: { padding },
  });
  map.addControl(new AttributionControl({ compact: false }), "bottom-right");

  const data = () => ({
    type: "FeatureCollection" as const,
    features: lines.map((l) => ({ type: "Feature" as const, properties: { id: l.id }, geometry: { type: "LineString" as const, coordinates: l.coords } })),
  });
  const endData = () => ({
    type: "FeatureCollection" as const,
    features: !ends
      ? []
      : lines.flatMap((l) =>
          l.coords.length
            ? [
                { type: "Feature" as const, properties: { kind: "start" }, geometry: { type: "Point" as const, coordinates: l.coords[0] } },
                { type: "Feature" as const, properties: { kind: "finish" }, geometry: { type: "Point" as const, coordinates: l.coords[l.coords.length - 1] } },
              ]
            : [],
        ),
  });
  const markData = () => ({
    type: "FeatureCollection" as const,
    features: marks.map((m, i) => ({ type: "Feature" as const, properties: { i, kind: m.kind }, geometry: { type: "Point" as const, coordinates: [m.lon, m.lat] } })),
  });
  const dotData = () => ({
    type: "FeatureCollection" as const,
    features: dot ? [{ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: dot } }] : [],
  });

  // Custom layers go again after every style change (light and dark follow the system).
  const addLayers = () => {
    // Your own track in the shared map tokens (style.css --map-track), as on the live screen.
    const route = css("--map-track");
    const casing = css("--map-track-casing");
    const paper = css("--paper");
    addMarkImages(map);
    map.addSource("you-lines", { type: "geojson", data: data() });
    map.addSource("you-ends", { type: "geojson", data: endData() });
    map.addSource("you-dot", { type: "geojson", data: dotData() });
    map.addSource("you-marks", { type: "geojson", data: markData() });
    map.addLayer({ id: "you-casing", type: "line", source: "you-lines", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": casing, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4.5, 13, 8] } });
    map.addLayer({ id: "you-line", type: "line", source: "you-lines", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": route, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 13, 4] } });
    // Start, finish, waypoints and photos: the one set of marks every map uses (map/marks.ts).
    map.addLayer(markLayer("you-ends", "you-ends"));
    map.addLayer(markLayer("you-marks", "you-marks"));
    map.addLayer({ id: "you-dot", type: "circle", source: "you-dot", paint: { "circle-radius": 8, "circle-color": route, "circle-stroke-color": paper, "circle-stroke-width": 3 } });
    applyMapLayers(map);
  };
  map.on("style.load", addLayers);
  const stopScheme = onThemeChange(() => map.setStyle(style(archives)));
  const stopSettings = onSettingsChange(() => {
    if (map.isStyleLoaded()) applyMapLayers(map);
  });

  if (opts.onPick) {
    const pick = opts.onPick;
    map.on("click", (e) => {
      const box: [[number, number], [number, number]] = [[e.point.x - 12, e.point.y - 12], [e.point.x + 12, e.point.y + 12]];
      const hit = map.queryRenderedFeatures(box, { layers: ["you-line"] })[0];
      const id = hit?.properties?.id;
      if (typeof id === "string") pick(id);
    });
  }

  if (opts.onMark) {
    const tapped = opts.onMark;
    map.on("click", (e) => {
      const box: [[number, number], [number, number]] = [[e.point.x - 16, e.point.y - 16], [e.point.x + 16, e.point.y + 16]];
      const hit = map.getLayer("you-marks") ? map.queryRenderedFeatures(box, { layers: ["you-marks"] })[0] : undefined;
      const i = hit?.properties?.i;
      if (typeof i === "number") tapped(i);
    });
  }

  const fit = () => {
    const b = boundsOf(lines);
    if (b) map.fitBounds(b, { padding, animate: false, maxZoom: 16 });
  };

  const handle: YouMap = {
    map,
    setLines(next, o = {}) {
      lines = next;
      ends = !!o.ends;
      padding = o.padding ?? padding;
      (map.getSource("you-lines") as GeoJSONSource | undefined)?.setData(data());
      (map.getSource("you-ends") as GeoJSONSource | undefined)?.setData(endData());
      if (map.loaded()) fit();
      else map.once("load", fit);
    },
    setMarks(next) {
      marks = next;
      (map.getSource("you-marks") as GeoJSONSource | undefined)?.setData(markData());
    },
    setDot(at) {
      dot = at;
      (map.getSource("you-dot") as GeoJSONSource | undefined)?.setData(dotData());
    },
    async idle() {
      if (map.loaded() && map.areTilesLoaded() && !map.isMoving()) return;
      // A map that cannot draw (hidden, or its context lost) never goes idle; do not wait forever.
      await Promise.race([new Promise<void>((r) => map.once("idle", () => r())), new Promise<void>((r) => setTimeout(r, 10_000))]);
    },
    remove() {
      live.delete(handle);
      stopScheme();
      stopSettings();
      map.remove();
    },
  };
  live.add(handle);
  return handle;
}
