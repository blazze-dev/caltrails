// Map tab (job 2.8): basemap, trails in trailStyle, hillshade, contour lines from maplibre-contour,
// and your position. Every layer reads the region pack from OPFS; nothing needs the network.
import { AttributionControl, Map } from "maplibre-gl";
import { foldCredit } from "../shared/credit";
import type { TabContext } from "../frame";
import { ICONS } from "../icons";
import { renderPackState } from "../packs/pack-view";
import { LocationLayer } from "./location";
import { mountMapSearch } from "./map-search";
import { mountMapHikes } from "./map-hikes";
import { mountMapCard, type MapCard } from "./map-card";
import { setOpeners } from "../shared/open";
import type { Park } from "../explore/search-data";
import { effectiveFlavor } from "../shared";
import { CAMERA_KEY, bindMap, packStyle, savedCamera } from "./map-style";

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);

export interface MapHandle {
  map: Map;
  rendered(): { trails: number; contours: number };
}

export function mount(ctx: TabContext) {
  const { root, packs } = ctx;
  root.innerHTML = `<div class="map-wrap" hidden><div class="map" id="map"></div>
    <button type="button" class="map-button map-locate" aria-label="Show my location">${ICONS.locate}</button>
    <div class="map-banner" role="status" hidden></div></div>
    <div class="pack-state pack-state-map"></div>`;
  const wrap = root.querySelector<HTMLElement>(".map-wrap")!;
  const stateEl = root.querySelector<HTMLElement>(".pack-state")!;
  const locateButton = root.querySelector<HTMLButtonElement>(".map-locate")!;
  const banner = root.querySelector<HTMLElement>(".map-banner")!;
  let map: Map | null = null;
  let visible = false;
  let location: LocationLayer | null = null;
  /** A park asked for before the map was built. */
  let pending: Park | null = null;
  let opened = false;
  const card: MapCard = mountMapCard(wrap, () => ctx.show("map"));
  const hikes = mountMapHikes(wrap, mountMapSearch(wrap, () => map, () => card), () => map);
  setOpeners({
    parkOnMap: (p) => {
      pending = p;
      ctx.show("map");
      showPending();
    },
  });
  const showPending = () => {
    if (!map || !pending) return;
    map.resize();
    card.showPark(pending);
    pending = null;
  };

  packs.subscribe((state) => {
    wrap.hidden = state.phase !== "ready";
    stateEl.hidden = state.phase === "ready";
    if (state.phase !== "ready") renderPackState(stateEl, state, packs);
    else if (visible && !map) void start();
  });

  let starting = false;
  const start = async () => {
    if (map || starting) return;
    starting = true;
    const t = performance.now();
    const style = await packStyle(packs);
    starting = false;
    if (!style || map) return;
    const camera = savedCamera();
    const m = new Map({
      container: root.querySelector<HTMLElement>(".map")!,
      center: camera.center,
      zoom: camera.zoom,
      maxZoom: 17,
      attributionControl: false,
      style: style(effectiveFlavor()),
    });
    map = m;
    m.addControl(new AttributionControl({ compact: true }), "bottom-right"); // style.css puts it bottom left
    foldCredit(m);
    let errors = 0;
    m.on("error", (e) => {
      errors++;
      if (errors <= 5) log("MAP_ERROR", { message: String(e.error?.message ?? e.error) });
    });
    m.on("moveend", () => {
      try {
        localStorage.setItem(CAMERA_KEY, JSON.stringify({ center: m.getCenter().toArray(), zoom: m.getZoom() }));
      } catch {
        /* not critical */
      }
    });
    bindMap(m, style); // the Map tab lives as long as the app
    location = new LocationLayer(m, locateButton, banner);
    hikes.attach(m);
    card.attach(m);
    openOnYou();
    // A park needs the style and its layers before it can be highlighted.
    m.once("load", showPending);
    m.once("idle", () => {
      const counts = handle.rendered();
      log("MAP_IDLE", { msSinceStart: Math.round(performance.now()), msSinceMap: Math.round(performance.now() - t), zoom: +m.getZoom().toFixed(2), ...counts, errors });
    });
    handleReady(handle);
  };

  /** The first time the tab is in view, the map opens on you, unless a park was asked for. */
  const openOnYou = () => {
    if (opened || !visible || !location) return;
    opened = true;
    if (!pending) location.opened();
  };

  const handle: MapHandle = {
    get map() {
      return map!;
    },
    rendered() {
      if (!map) return { trails: 0, contours: 0 };
      const layerIds = (ids: string[]) => ids.filter((id) => map!.getLayer(id));
      return {
        trails: map.queryRenderedFeatures({ layers: layerIds(["trail", "trail-faint", "trail-closed"]) }).length,
        contours: map.queryRenderedFeatures({ layers: layerIds(["contour"]) }).length,
      };
    },
  };

  ctx.onShow(() => {
    visible = true;
    if (packs.state.phase === "ready" && !map) void start();
    map?.resize();
    location?.resume();
    openOnYou();
  });
  ctx.onHide(() => {
    visible = false;
    location?.pause();
  });
}

let resolveHandle: (h: MapHandle) => void;
/** Resolves once the Map tab has built its map (for the phone gate scripts). */
export const mapReady = new Promise<MapHandle>((r) => (resolveHandle = r));
const handleReady = (h: MapHandle) => resolveHandle(h);
