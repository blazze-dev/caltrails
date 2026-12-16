// Filters on the Map tab: the same Filters chip and sheet as Explore, on the same shared filters.
// With any filter on, the hikes that match are pinned on the map in their difficulty colour;
// tapping a pin fits the map to that hike. With none on, the map stays as it was: trails only.
// "Distance from you" counts from the map's centre, as Explore does before it knows where you are.
import { nearestAt } from "./tap";
import type { GeoJSONSource, Map } from "maplibre-gl";
import { palette } from "../../style/style";
import { exploreData } from "../explore/explore-tab";
import { openFilterSheet } from "../explore/filter-sheet";
import { activeCount, matcher, metresBetween, sharedFilters, type Filters, type LonLat } from "../explore/filters";
import type { HikeSummary } from "../explore/search-data";
import { effectiveFlavor, formatNumber, getUnits } from "../shared";

const SOURCE = "filtered-hikes";

export function mountMapHikes(box: HTMLElement, map: () => Map | null) {
  const row = document.createElement("div");
  row.className = "map-chips";
  row.innerHTML = `<button type="button" class="chip map-filter-chip"><span class="chip-label">Filters</span><span class="chip-count" hidden></span></button><span class="map-filter-note" aria-live="polite" hidden></span>`;
  box.append(row);
  const chip = row.querySelector<HTMLButtonElement>(".map-filter-chip")!;
  const badge = chip.querySelector<HTMLElement>(".chip-count")!;
  const note = row.querySelector<HTMLElement>(".map-filter-note")!;

  /** Indexes of the hikes filters `f` keep, counted from the map's centre. Long trails only come
   *  up by name, so never here. Empty until the hike list and the map are both there. */
  let hikes: HikeSummary[] = [];
  void exploreData.then((d) => (hikes = d?.hikes ?? []));
  const matching = (f: Filters): number[] => {
    const m = map();
    if (!m || !hikes.length) return [];
    const centre = m.getCenter().toArray() as LonLat;
    const keep = matcher(f, getUnits(), (i) => metresBetween(centre, hikes[i].start));
    return hikes.flatMap((h, i) => (!h.longTrail && keep(h, i) ? [i] : []));
  };

  const paint = async () => {
    const f = sharedFilters.get();
    const n = activeCount(f);
    badge.hidden = n === 0;
    badge.textContent = String(n);
    chip.classList.toggle("is-on", n > 0);
    const m = map();
    if (!m) return;
    await exploreData;
    const ids = n ? matching(f) : [];
    (m.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: ids.map((i) => ({
        type: "Feature",
        properties: { i, curated: hikes[i].curated, difficulty: hikes[i].difficulty },
        geometry: { type: "Point", coordinates: hikes[i].centre },
      })),
    });
    note.hidden = n === 0;
    note.textContent = ids.length ? `${formatNumber(ids.length)} ${ids.length === 1 ? "hike matches" : "hikes match"}` : "No hikes match";
  };

  // The layers go in again after every style load: a theme change restyles the map.
  const addLayers = () => {
    const m = map();
    if (!m) return;
    const p = palette(effectiveFlavor());
    const outline = getComputedStyle(document.documentElement).getPropertyValue("--map-route-casing").trim() || p.halo;
    const color = ["match", ["get", "difficulty"], "easy", p.trail.easy, "moderate", p.trail.moderate, "hard", p.trail.hard, p.trail.unrated];
    if (!m.getSource(SOURCE)) m.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    if (!m.getLayer(SOURCE))
      m.addLayer({
        id: SOURCE,
        type: "circle",
        source: SOURCE,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["get", "curated"], 7, 5.5], 14, ["case", ["get", "curated"], 10, 9]],
          "circle-color": color as never,
          "circle-stroke-color": outline,
          "circle-stroke-width": 2,
        },
      });
    void paint();
  };

  /** Call once the map exists. */
  const attach = (m: Map) => {
    m.on("style.load", addLayers);
    if (m.isStyleLoaded()) addLayers();
    m.on("click", (e) => {
      const i = Number(nearestAt(m, e.point, SOURCE)?.properties?.i);
      const h = hikes[i];
      if (h) m.fitBounds([h.bbox[0], h.bbox[1], h.bbox[2], h.bbox[3]], { padding: 64, maxZoom: 15 });
    });
    m.on("mouseenter", SOURCE, () => (m.getCanvas().style.cursor = "pointer"));
    m.on("mouseleave", SOURCE, () => (m.getCanvas().style.cursor = ""));
    // "Distance from you" counts from the centre, so a move can change what matches.
    m.on("moveend", () => sharedFilters.get().within && void paint());
  };

  chip.addEventListener("click", () => openFilterSheet(sharedFilters.get(), (f) => matching(f).length, (f) => sharedFilters.set(f)));
  sharedFilters.subscribe(() => void paint());
  return { attach };
}
