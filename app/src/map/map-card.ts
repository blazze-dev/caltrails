// What a tap on the Map tab shows: Explore's hike card for the trail, pin or hike name under the
// finger (up to three where trails cross), each with Directions, and tapping a card opens the
// hike's page. A chosen park is fitted, outlined, its hikes highlighted, with a bar offering its
// page. Everything reads the pack, so it all works with the network off.
import type { Map } from "maplibre-gl";
import { exploreData } from "../explore/explore-tab";
import { cardHtml, fitNames } from "../explore/card";
import type { HikeSummary, Park } from "../explore/search-data";
import { ICONS } from "../icons";
import { openSaveSheet } from "../lists/save-sheet";
import * as userLists from "../lists/user-data";
import { formatNumber } from "../shared";
import { openHikePage, openParkPage } from "../shared/open";
import { TAP_REACH, hikesForLines, linesAt, nearestAt } from "./tap";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** "State park · 58 hikes": a park's line under its name, here and in search. */
export const parkLine = (p: Park) => `${p.type ?? "Park"} · ${formatNumber(p.hikes)} ${p.hikes === 1 ? "hike" : "hikes"}`;

const directions = (h: HikeSummary) => {
  const [lon, lat] = h.parking?.point ?? h.trailhead?.point ?? h.start;
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;
};

/** The filter pins' source and layer (map-hikes.ts). */
export const PINS = "filtered-hikes";

export function mountMapCard(wrap: HTMLElement, show: () => void) {
  const card = document.createElement("div");
  card.className = "map-tap";
  card.hidden = true;
  const bar = document.createElement("div");
  bar.className = "map-park-bar";
  bar.hidden = true;
  wrap.append(card, bar);

  let map: Map | null = null;
  let hikes: HikeSummary[] = [];
  let park: Park | null = null;
  void exploreData.then((d) => (hikes = d?.hikes ?? []));

  const showHikes = (ids: number[]) => {
    card.hidden = !ids.length;
    bar.hidden = Boolean(ids.length) || !park;
    card.innerHTML = ids
      .map(
        (i) =>
          `<div class="map-tap-item">${cardHtml(hikes[i], i, null, { saved: userLists.isSaved(hikes[i].id) })}<a class="action map-tap-go" href="${esc(directions(hikes[i]))}" target="_blank" rel="noopener" aria-label="Directions to ${esc(hikes[i].name)}">${ICONS.directions}<span>Directions</span></a></div>`,
      )
      .join("");
    // No pictures on the map, so two cards fit with the map still in view.
    for (const cover of card.querySelectorAll(".card-cover")) cover.remove();
    card.scrollTop = 0;
    if (ids.length) fitNames(card);
  };

  /** Fits a box into the map left clear by the search field above and the card or bar below. */
  const fit = (bbox: HikeSummary["bbox"]) => {
    const run = () => {
      const m = map;
      if (!m) return;
      m.resize();
      const frame = wrap.getBoundingClientRect();
      const search = wrap.querySelector(".map-search .search")?.getBoundingClientRect();
      const open = [card, bar].find((el) => !el.hidden)?.getBoundingClientRect();
      const top = search ? search.bottom - frame.top + 16 : 32;
      const bottom = open ? frame.bottom - open.top + 16 : 32;
      // A jump: the map resizing under an animated move would stop it short.
      m.fitBounds(bbox, { padding: { top, bottom, left: 32, right: 32 }, maxZoom: 15, animate: false });
    };
    // While the keyboard is leaving, the tab bar is still away and the map is about to shrink.
    if (document.querySelector(".app.is-typing")) setTimeout(run, 350);
    else run();
  };

  // --- the chosen park -----------------------------------------------------------------------
  const paintPark = () => {
    const m = map;
    if (!m || !m.getSource("trails")) return;
    for (const id of ["park-focus-line", "park-focus-trail"]) if (m.getLayer(id)) m.removeLayer(id);
    if (!park) return;
    const own = hikes.filter((h) => h.parkId === park!.id);
    const colour = getComputedStyle(document.documentElement).getPropertyValue("--map-route").trim() || "#4f1078";
    m.addLayer(
      {
        id: "park-focus-trail",
        type: "line",
        source: "trails",
        "source-layer": "trail",
        // Older packs carry no hike_id: their ways match by name.
        filter: ["any", ["in", ["get", "hike_id"], ["literal", own.map((h) => h.id)]], ["in", ["get", "name"], ["literal", own.map((h) => h.name)]]],
        layout: { "line-join": "round", "line-cap": "round" },
        // Thin while the whole park is in view, so close trails stay apart.
        paint: { "line-color": colour, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3, 15, 11], "line-opacity": 0.35 },
      },
      m.getLayer("trail-casing") ? "trail-casing" : undefined,
    );
    m.addLayer({
      id: "park-focus-line",
      type: "line",
      source: "trails",
      "source-layer": "park",
      filter: ["==", ["get", "park_id"], park.id],
      layout: { "line-join": "round" },
      paint: { "line-color": colour, "line-width": 2.5 },
    });
  };

  const focusPark = (p: Park | null) => {
    park = p;
    showHikes([]);
    bar.innerHTML = p
      ? `<div class="map-park-head"><div class="map-park-text"><h2 class="map-park-name fit-line" data-min="13">${esc(p.name)}</h2><p class="map-park-line">${esc(parkLine(p))}</p></div>
          <button type="button" class="map-park-close" aria-label="Close ${esc(p.name)}"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg></button></div>
          <button type="button" class="button button-primary map-park-open">Open park page</button>`
      : "";
    if (p) fitNames(bar);
    paintPark();
  };

  /** Fits the map to a park's outline, or its centre for an older pack, and highlights it. */
  const showPark = (p: Park) => {
    const m = map;
    if (!m) return;
    focusPark(p);
    if (p.bbox) fit(p.bbox);
    else m.flyTo({ center: p.centre, zoom: 13 });
  };

  /** Shows one hike's card (a hike chosen in search). */
  const showHike = (h: HikeSummary) => {
    focusPark(null);
    const i = hikes.findIndex((x) => x.id === h.id);
    if (i >= 0) showHikes([i]);
    fit(h.bbox);
  };

  /** What is under a tap: the name right under the finger, then trail lines, then a name close by. */
  const under = (m: Map, point: { x: number; y: number }, at: { lng: number; lat: number }): number[] => {
    const layers = ["hike-name", "hike-name-far"].filter((id) => m.getLayer(id)); // far out, then close in
    const named = (reach: number): number[] => {
      if (!layers.length) return [];
      const label = m.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers })[0];
      const i = label ? hikes.findIndex((h) => h.id === label.properties.id) : -1;
      return i >= 0 ? [i] : [];
    };
    const direct = named(1);
    const near = linesAt(m, point);
    // A name can be printed over another hike's line: then the finger is on both, so show both.
    if (direct.length) return [...new Set([...direct, ...hikesForLines(near.filter((l) => l.distance <= 6), hikes, at)])].slice(0, 3);
    const lines = hikesForLines(near, hikes, at);
    if (lines.length) return lines;
    // Grow the reach, so the closest name wins.
    for (const reach of [8, 16, TAP_REACH]) {
      const close = named(reach);
      if (close.length) return close;
    }
    return [];
  };

  /** Call once the map exists. */
  const attach = (m: Map) => {
    map = m;
    m.on("click", (e) => {
      // A pin stands for a hike that may be far from it, so its card comes with the whole hike.
      const pin = Number(nearestAt(m, e.point, PINS)?.properties?.i);
      if (hikes[pin]) {
        showHikes([pin]);
        return fit(hikes[pin].bbox);
      }
      const ids = under(m, e.point, e.lngLat);
      if (ids.length) return showHikes(ids);
      // Empty map: an open card closes first, then the park's highlight.
      if (!card.hidden) showHikes([]);
      else if (park) focusPark(null);
    });
    m.on("style.load", () => void exploreData.then(paintPark));
  };

  card.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const el = t.closest<HTMLElement>(".card");
    const h = el && hikes[Number(el.dataset.i)];
    if (!h) return;
    const save = t.closest<HTMLButtonElement>(".card-save");
    if (save) void openSaveSheet(h, () => {}); // main.ts keeps every bookmark painted
    else openHikePage(h, show);
  });
  bar.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest(".map-park-close")) focusPark(null);
    else if (t.closest(".map-park-open") && park) openParkPage(park, show);
  });

  return { attach, showPark, showHike, clear: () => focusPark(null) };
}
export type MapCard = ReturnType<typeof mountMapCard>;
