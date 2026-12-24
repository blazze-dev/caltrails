// The trail map style over the region pack, shared by the Map tab, Explore's map view and the
// trail page. Sets up the pmtiles:// protocol on the OPFS copies and maplibre-contour inside
// MapLibre's own workers, once (HANDOFF section 7 item 1, checked headless on 2026-11-28), then
// hands out styles for the look and units on screen (job 2.14's settings, job T's themes). bindMap
// keeps a map in step with those settings: restyled when the look or units change, layers shown
// or hidden by the map settings on every style load.
import { addProtocol, getGlobalDispatcher, setWorkerUrl, type GeoJSONSource, type Map, type StyleSpecification } from "maplibre-gl";
import type { Feature, FeatureCollection, Point } from "geojson";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import contourWorkerUrl from "../../../node_modules/maplibre-contour/dist/add-protocol-worker.js?url";
import mlcontour from "maplibre-contour";
import { FileSource, PMTiles, Protocol } from "pmtiles";
import { HIKE_NAMES, PARK_NAMES, contourOptions, flavorScheme, trailStyle, type FlavorName, type HeightUnit, type Units } from "../../style/style";
import { exploreData, type ExploreData } from "../explore/explore-tab";
import type { Packs } from "../packs/loader";
import { M_PER_FT, applyMapLayers, effectiveFlavor, getUnits, onSettingsChange, onThemeChange, onUnitsChange, roundParts } from "../shared";

/** Heights on the map in the units on screen, from units.ts (its factor and its unit label). */
export const heightUnit = (units: Units): HeightUnit => ({
  units,
  perMetre: units === "metric" ? 1 : 1 / M_PER_FT,
  label: ` ${roundParts(0, "elevation", units).unit}`,
});

export const MOUNT_TAM: [number, number] = [-122.5776, 37.9293]; // East Peak
export const CAMERA_KEY = "sb.map.camera";

setWorkerUrl(workerUrl);

export type StyleFor = (name: FlavorName, units?: Units) => StyleSpecification;
let ready: Promise<StyleFor> | null = null;

/** Resolves a style builder once the pack is ready. Null when the pack lacks a map file. */
export function packStyle(packs: Packs): Promise<StyleFor | null> {
  const base = packs.file("base");
  const trails = packs.file("trails");
  const terrain = packs.file("terrain");
  if (!base || !trails || !terrain) return Promise.resolve(null);
  ready ??= (async () => {
    const protocol = new Protocol();
    for (const f of [base, trails, terrain]) protocol.add(new PMTiles(new FileSource(f)));
    addProtocol("pmtiles", protocol.tile);
    const config = {
      demUrlPattern: `pmtiles://${terrain.name}/{z}/{x}/{y}`,
      encoding: "terrarium",
      maxzoom: 12,
      minzoom: 0,
      sparse: false,
      cacheSize: 100,
      timeoutMs: 10_000,
    };
    const dispatcher = getGlobalDispatcher();
    // The script answers "contour-worker" once it runs in a worker; each answer gets the config.
    await dispatcher.registerMessageHandler("contour-worker", async () => {
      await dispatcher.broadcast("contour-worker", config);
    });
    await dispatcher.importScript(new URL(contourWorkerUrl, document.baseURI).href);
    // The library's own encoder writes the options into the URL the worker protocol reads; the
    // options (spacing and multiplier) follow the units, so each system has its own tile URL.
    const encoder = new mlcontour.DemSource({ url: "unused://{z}/{x}/{y}", maxzoom: 12, worker: false });
    const contourUrl = (units: Units) => {
      const o = contourOptions(heightUnit(units));
      const encoded = encoder.contourProtocolUrl({ ...o, thresholds: o.thresholds as Record<number, number[]>, overzoom: 1 });
      return `dem-contour://${encoded.split("://")[1]}`;
    };
    return (name: FlavorName, units: Units = getUnits()) =>
      trailStyle(
        name,
        {
          base: { url: `pmtiles://${base.name}` },
          trails: { url: `pmtiles://${trails.name}` },
          terrain: { url: `pmtiles://${terrain.name}` },
          contours: { tiles: [contourUrl(units)] },
          glyphs: new URL("map/fonts/{fontstack}/{range}.pbf", document.baseURI).href.replace(/%7B/g, "{").replace(/%7D/g, "}"),
          // Sprites exist for light and dark only; a named theme uses its scheme's.
          sprite: new URL(`map/sprites/${flavorScheme(name)}`, document.baseURI).href,
        },
        heightUnit(units),
      );
  })();
  return ready;
}

type Points = FeatureCollection<Point>;
const point = (coordinates: [number, number], properties: Record<string, unknown>): Feature<Point> => ({ type: "Feature", properties, geometry: { type: "Point", coordinates } });

let names: { from: ExploreData; hikes: Points; parks: Points } | null = null;
/** The name points every map draws, built once from the search file: two per hike, one per park. */
export function namePoints(from: ExploreData) {
  if (names?.from === from) return names;
  const hikes = from.hikes.flatMap((h) => {
    if (h.longTrail) return [];
    const props = { id: h.id, name: h.name, difficulty: h.difficulty, curated: h.curated, km: h.distanceM / 1000 };
    return [point(h.centre, { ...props, where: "middle" }), point(h.start, { ...props, where: "start" })];
  });
  const parks = from.parks.filter((p) => p.hikes > 0).map((p) => point(p.label ?? p.centre, { id: p.id, name: p.name, hikes: p.hikes }));
  return (names = { from, hikes: { type: "FeatureCollection", features: hikes }, parks: { type: "FeatureCollection", features: parks } });
}

/**
 * Keeps a map in step with the settings: a new style when the look (any theme change, including
 * between two themes of one scheme) or the units change, and the map layer settings applied on
 * every style load and whenever the settings change.
 * Returns the function that stops all of it (a page that closes calls it).
 */
export function bindMap(map: Map, style: StyleFor): () => void {
  const restyle = () => map.setStyle(style(effectiveFlavor(), getUnits()));
  let stopped = false;
  const fillNames = () =>
    void exploreData.then((d) => {
      if (stopped || !d) return;
      const n = namePoints(d);
      (map.getSource(HIKE_NAMES) as GeoJSONSource | undefined)?.setData(n.hikes);
      (map.getSource(PARK_NAMES) as GeoJSONSource | undefined)?.setData(n.parks);
    });
  const layers = () => {
    applyMapLayers(map);
    fillNames();
  };
  map.on("style.load", layers);
  const stops = [onThemeChange(restyle), onUnitsChange(restyle), onSettingsChange(layers)];
  return () => {
    stopped = true;
    map.off("style.load", layers);
    for (const stop of stops) stop();
  };
}

export function savedCamera(): { center: [number, number]; zoom: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(CAMERA_KEY) ?? "null");
    if (raw && Array.isArray(raw.center) && typeof raw.zoom === "number") return raw;
  } catch {
    /* storage can be missing in a private window */
  }
  return { center: MOUNT_TAM, zoom: 14 };
}
