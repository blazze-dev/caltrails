// Explore tab (job 2.9). The app opens here. Hikes from the region's search file, closest first
// (to you, or to the map's centre when location is off), curated hikes in their own section
// ahead of the rest. Long trails (FORMAT.md kind "long-trail") are not listed with hikes: a
// search by name finds them, last, under "Multi-day hikes", and any filter leaves them out. Search by hike, park or place; sort and filter in bottom sheets; a map view
// of the same results with "Search this area". Until the pack is copied it shows the copy.
import { nearestAt } from "../map/tap";
import { Map as MapLibre, type GeoJSONSource, type LngLatBounds } from "maplibre-gl";
import { locationAgain, locationOnce } from "../shared/location-ask";
import { positionState, watchPosition } from "../shared/position";
import type { TabContext } from "../frame";
import { bindMap, packStyle, savedCamera } from "../map/map-style";
import { renderPackState } from "../packs/pack-view";
import { effectiveFlavor, formatNumber, getSettings, getUnits, onSettingsChange, onUnitsChange } from "../shared";
import { palette } from "../../style/style";
import { Sheet } from "../sheet";
import { openLists } from "../lists/lists-page";
import { openSaveSheet } from "../lists/save-sheet";
import * as userLists from "../lists/user-data";
import { cardHtml, fitNames, refitNames } from "./card";
import { distanceDigits } from "../shared/units";
import { openFilterSheet } from "./filter-sheet";
import {
  SORTS,
  activeCount,
  emptyFilters,
  matcher,
  sharedFilters,
  metresBetween,
  type Filters,
  type SortId,
} from "./filters";
import { loadCoverIndex } from "../park/covers";
import { ICONS } from "../icons";
import { openParkPage } from "../shared/open";
import { FormatError, hikeIndex, readPlaces, readSearch, type HikeSummary, type LonLat, type Park, type Place } from "./search-data";
import { SearchIndex, norm } from "./search-index";
import { moveCamera } from "../shared/motion";
import { foldCredit } from "../shared/credit";

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const PAGE = 40;
const RECENT_KEY = "sb.explore.recent";

export const ICON = {
  search: `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>`,
  clear: `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>`,
  down: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`,
  lists: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z"/></svg>`,
  // Ask CalTrails: a four point spark.
  ask: `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3c.8 4.6 2.4 6.2 7 7-4.6.8-6.2 2.4-7 7-.8-4.6-2.4-6.2-7-7 4.6-.8 6.2-2.4 7-7z"/></svg>`,
  pin: `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>`,
};

type Origin = { kind: "you" | "centre" | "place" | "area"; point: LonLat; label?: string };
type Scope = { kind: "place"; place: Place } | null;

export interface ExploreData {
  hikes: HikeSummary[];
  parks: Park[];
  places: Place[];
  index: SearchIndex;
  timing: { bytes: number; readMs: number; parseMs: number; adaptMs: number; indexMs: number; placesBytes: number };
}

let opener: ((h: HikeSummary, back?: () => void) => void) | null = null;
let liveMap: MapLibre | null = null;
/** Explore's map view, once built (for the gate scripts). */
export const exploreMap = () => liveMap;
/** Job 2.10 hands in the trail page here; until then a tapped hike opens on Explore's map. */
export function setHikeOpener(fn: (h: HikeSummary, back?: () => void) => void) {
  opener = fn;
}

let resolveData: (d: ExploreData | null) => void;
/** Resolves with the parsed search file (for the phone gate and later jobs). */
export const exploreData = new Promise<ExploreData | null>((r) => (resolveData = r));

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function pushRecent(id: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 10)));
  } catch {
    /* a convenience only */
  }
}

async function loadData(ctx: TabContext): Promise<ExploreData | null> {
  const file = ctx.packs.file("search");
  if (!file) return null;
  const t0 = performance.now();
  const text = await file.text();
  const t1 = performance.now();
  const json = JSON.parse(text);
  const t2 = performance.now();
  const { hikes, parks } = readSearch(json);
  const t3 = performance.now();
  const placesFile = ctx.packs.file("places");
  const places = placesFile ? readPlaces(JSON.parse(await placesFile.text())) : [];
  const t4 = performance.now();
  const index = new SearchIndex(hikes, places, parks);
  const t5 = performance.now();
  const timing = {
    bytes: file.size,
    readMs: Math.round(t1 - t0),
    parseMs: Math.round(t2 - t1),
    adaptMs: Math.round(t3 - t2),
    indexMs: Math.round(t5 - t4),
    placesBytes: placesFile?.size ?? 0,
  };
  log("SEARCH_LOAD", { hikes: hikes.length, parks: parks.length, places: places.length, ...timing });
  return { hikes, parks, places, index, timing };
}

export function mount(ctx: TabContext) {
  const { root, packs } = ctx;
  root.classList.add("panel-explore");
  root.innerHTML = `
    <header class="explore-head">
      <div class="explore-title-row">
        <h1 class="screen-title">Explore</h1>
        <div class="seg" role="group" aria-label="View" hidden>
          <button type="button" class="seg-button" data-view="list" aria-pressed="true">List</button>
          <button type="button" class="seg-button" data-view="map" aria-pressed="false">Map</button>
        </div>
      </div>
      <div class="explore-tools" hidden>
        <label class="search">${ICON.search}<input type="search" class="search-input" placeholder="Search hikes, parks or places" enterkeyhint="search" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-label="Search hikes, parks or places"><button type="button" class="search-clear" aria-label="Clear search" hidden>${ICON.clear}</button></label>
        <div class="chips">
          <button type="button" class="chip" data-act="sort"><span class="chip-label"></span>${ICON.down}</button>
          <button type="button" class="filter-button" data-act="filters" aria-label="Filters">${ICONS.filter}<span class="chip-count" hidden></span></button>
          <button type="button" class="chip" data-act="lists">${ICON.lists}<span class="chip-label">Lists</span></button>
        </div>
      </div>
    </header>
    <div class="pack-update" hidden></div>
    <div class="explore-body">
      <div class="pack-state"></div>
      <div class="explore-list" hidden></div>
      <div class="explore-map" hidden><div class="map"></div>
        <div class="map-top">
          <button type="button" class="area-button area-search" hidden>Search this area</button>
          <p class="map-note" role="status" hidden></p>
          <button type="button" class="area-button area-filters" data-act="clear-filters" hidden>Clear filters</button>
          <button type="button" class="area-button area-clear" data-act="clear-area" hidden>Clear area</button>
        </div>
        <div class="map-card" hidden></div>
      </div>
    </div>`;
  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const tools = $(".explore-tools");
  const seg = $(".seg");
  const input = $<HTMLInputElement>(".search-input");
  const clearButton = $<HTMLButtonElement>(".search-clear");
  const sortChip = $<HTMLButtonElement>('[data-act="sort"]');
  const filterChip = $<HTMLButtonElement>('[data-act="filters"]');
  const stateEl = $(".pack-state");
  const updateEl = $(".pack-update");
  const listEl = $(".explore-list");
  const mapEl = $(".explore-map");
  const areaButton = $<HTMLButtonElement>(".area-search");
  const mapNote = $(".map-note");
  const clearArea = $<HTMLButtonElement>(".area-clear");
  const clearFilters = $<HTMLButtonElement>(".area-filters");
  const mapCard = $(".map-card");

  let data: ExploreData | null = null;
  let loading = false;
  let query = "";
  let sort: SortId = "closest";
  let filters = sharedFilters.get();
  // The Map tab sets the same filters; follow them here too.
  sharedFilters.subscribe(() => {
    filters = sharedFilters.get();
    if (data) update();
  });
  let view: "list" | "map" = "list";
  let you: LonLat | null = null;
  let locationProblem: "denied" | "unavailable" | null = null;
  let scope: Scope = null;
  let area: LngLatBounds | null = null;
  let results: number[] = [];
  let away: Float64Array = new Float64Array(0);
  let shown = 0;
  let map: MapLibre | null = null;
  let focus: number | null = null;
  let cardHike: number | null = null;
  // What the list was last drawn for: a new search, sort, filter or scope starts at the top.
  let listKey = "";
  let listTop = 0;
  // Ask CalTrails loads only while its setting is on (a dynamic import, so off costs nothing).
  let askMod: typeof import("../ask/ask-sheet") | null = null;
  let askLoading = false;
  let askLine: { label: string; count: number } | null = null;
  const askOn = () => getSettings().ai.ask;
  const placeholder = () => (askOn() ? "Search or ask for a hike" : "Search hikes, parks or places");
  const paintPlaceholder = () => {
    input.placeholder = placeholder();
    input.setAttribute("aria-label", placeholder());
  };
  const askEnv = (): import("../ask/ask-sheet").AskEnv => ({
    hikes: data!.hikes,
    index: data!.index,
    origin: () => origin(),
    openHike: (i, back) => openHike(i, back),
    showFilters: (f) => {
      input.value = "";
      query = "";
      sort = "closest";
      scope = null;
      area = null;
      sharedFilters.set(f);
    },
  });
  /** The Ask row's line for the typed query, once the ask code is in; starts loading it when it is not. */
  const refreshAsk = () => {
    askLine = null;
    if (!askOn() || !query || !data) return;
    if (!askMod) {
      if (!askLoading) {
        askLoading = true;
        void import("../ask/ask-sheet").then((m) => {
          askMod = m;
          askLoading = false;
          if (view === "list") update();
        });
      }
      return;
    }
    askLine = askMod.askRow(query, askEnv());
  };

  const origin = (): Origin => {
    if (area) return { kind: "area", point: area.getCenter().toArray() as LonLat };
    if (scope?.kind === "place") return { kind: "place", point: scope.place.point, label: scope.place.name };
    if (you) return { kind: "you", point: you };
    return { kind: "centre", point: savedCamera().center };
  };

  // --- results -------------------------------------------------------------------------------
  const overlaps = (b: HikeSummary["bbox"], a: LngLatBounds) => b[0] <= a.getEast() && b[2] >= a.getWest() && b[1] <= a.getNorth() && b[3] >= a.getSouth();

  /** Hikes for the current search, scope and area under filters `f`. Long trails only come up by name. */
  const select = (f: Filters) => {
    const keep = matcher(f, getUnits(), (i) => away[i]);
    // The search ranks its own results (search-index.ts), nearer starts first among equals.
    const found = query ? data!.index.search(query, { near: origin().point }) : null;
    const pool = found ? found.hikes : data!.hikes.map((_, i) => i);
    const filtering = activeCount(f) > 0;
    const ids = pool.filter((i) => {
      const h = data!.hikes[i];
      if (h.longTrail && (!found || filtering)) return false;
      if (area && !overlaps(h.bbox, area)) return false;
      return keep(h, i);
    });
    return { ids, found };
  };

  const compute = () => {
    if (!data) return;
    const o = origin().point;
    away = new Float64Array(data.hikes.length);
    data.hikes.forEach((h, i) => (away[i] = metresBetween(o, h.start)));
    const { ids, found } = select(filters);
    results = ids;
    const hikes = data.hikes;
    const group = (i: number) => (hikes[i].longTrail ? 2 : hikes[i].curated ? 0 : 1);
    if (found && sort === "match") {
      // Already in the search's own order (filtering keeps it).
    } else {
      const key =
        sort === "shortest" ? (i: number) => hikes[i].distanceM : sort === "climb" ? (i: number) => hikes[i].climbM ?? Infinity : (i: number) => away[i];
      results.sort((a, b) => group(a) - group(b) || key(a) - key(b));
    }
  };

  /** Hikes the draft filters would show, for the sheet's button. */
  const countFor = (f: Filters) => (data ? select(f).ids.length : 0);

  // --- list ----------------------------------------------------------------------------------
  const headline = () => {
    const n = results.length;
    const count = `${formatNumber(n)} ${n === 1 ? "hike" : "hikes"}`;
    const o = origin();
    if (o.kind === "area") return `${count} in this area`;
    if (o.kind === "place") return `${count} near ${o.label}`;
    if (query && sort === "match") return `${count} for this search`;
    const by = sort === "shortest" ? "shortest first" : sort === "climb" ? "least climb first" : o.kind === "you" ? "closest to you" : "closest to the map centre";
    return `${count}, ${by}`;
  };

  const renderList = () => {
    if (!data) return;
    const key = JSON.stringify([query, sort, filters, scope?.place.name ?? null, area?.toArray() ?? null]);
    const same = key === listKey;
    listKey = key;
    // A list hidden behind the map view or another tab reads 0, so its place was noted before.
    const top = same ? (listEl.scrollTop || listTop) : 0;
    const keep = same ? shown : 0;
    if (!same) listTop = 0;
    const recent = !query && !activeCount(filters) && !area && !scope ? readRecent() : [];
    const byId = recent.length ? hikeIndex(data.hikes) : null;
    const recentIdx = recent.map((id) => byId!.get(id)).filter((i): i is number => i !== undefined).slice(0, 3);
    const found = query ? data.index.search(query) : null;
    const o = origin();
    const parts: string[] = [];
    // Parks first, then the hikes, then places: a park's name typed is most often what is wanted.
    if (found?.parks.length)
      parts.push(
        `<div class="places">${found.parks
          .map(
            (p, k) =>
              `<button type="button" class="place-row" data-park="${k}">${ICONS.park}<span class="park-row-text"><span class="fit-line" data-min="10.5">${esc(p.name)}</span><span class="park-row-type fit-line" data-min="12">${esc(
                `${p.type ?? "Park"} · ${formatNumber(p.hikes)} ${p.hikes === 1 ? "hike" : "hikes"}`,
              )}</span></span></button>`,
          )
          .join("")}</div>`,
      );
    // A place whose name begins with what was typed is likely the one meant: it sits above the
    // hikes. Other place matches come after them.
    const typed = norm(query).trim();
    const placeRows = (starting: boolean) => {
      const rows = (found?.places ?? [])
        .map((p, k) => ({ p, k }))
        .filter(({ p }) => norm(p.name).startsWith(typed) === starting)
        .map(({ p, k }) => `<button type="button" class="place-row" data-place="${k}">${ICON.pin}<span class="fit-line" data-min="13">Hikes near ${esc(p.name)}</span></button>`);
      if (rows.length) parts.push(`<div class="places">${rows.join("")}</div>`);
    };
    placeRows(true);
    if (askLine)
      parts.push(`<div class="places"><button type="button" class="place-row ask-row" data-ask>${ICON.ask}<span class="fit-line" data-min="13">${esc(askLine.label)}</span></button></div>`);
    // An Ask answer with no name matches stands alone: no "0 hikes" and no empty block under it.
    const askOnly = Boolean(askLine) && !results.length && !activeCount(filters) && !area && !scope;
    if (!askOnly) parts.push(`<div class="list-head"><p class="list-count fit-line" data-min="12" aria-live="polite">${esc(headline())}</p>${
      o.kind === "area"
        ? `<button type="button" class="text-button" data-act="clear-area">Clear area</button>`
        : o.kind === "place"
          ? `<button type="button" class="text-button" data-act="clear-place">Show all</button>`
          : ""
    }</div>`);
    if (locationProblem && o.kind === "centre")
      parts.push(
        `<p class="list-note">${
          locationProblem === "denied"
            ? "Location is off for CalTrails, so hikes are sorted from the map centre. Allow it in Android settings to sort them from where you are."
            : "Your location is not available yet. Hikes are sorted from the map centre for now."
        }</p>`,
      );
    if (!results.length && !askOnly) {
      parts.push(`<div class="empty"><h2 class="empty-title">${activeCount(filters) || area ? "No hikes match these filters" : "No hikes match this search"}</h2>
        <p class="empty-body">${
          activeCount(filters) || area
            ? "Clear a filter or two, or search a wider area, to see more hikes."
            : "Check the spelling, or search for a park or a nearby town instead."
        }</p>${activeCount(filters) ? `<button type="button" class="button button-primary" data-act="clear-filters">Clear filters</button>` : ""}</div>`);
    } else if (results.length) {
      if (recentIdx.length) parts.push(`<h2 class="list-section">Last viewed</h2>${recentIdx.map((i) => cardHtml(data!.hikes[i], i, awayFor(i), { saved: userLists.isSaved(data!.hikes[i].id), ...digitsFor(recentIdx) })).join("")}`);
      parts.push(`<div class="list-results"></div>`);
    }
    placeRows(false);
    listEl.innerHTML = parts.join("");
    shown = 0;
    more();
    while (shown < Math.min(keep, results.length)) more();
    fitNames(listEl);
    listEl.scrollTop = top;
  };

  /** One decimal count for the distances, and one for the "away" figures, across the whole list. */
  const digitsFor = (idx: number[]) => ({
    digits: distanceDigits(idx.map((i) => data!.hikes[i].distanceM)),
    awayDigits: distanceDigits(idx.map((i) => awayFor(i)).filter((m): m is number => m !== null)),
  });

  // "Away" is from you or a named place, never from the map centre.
  const awayFor = (i: number) => (origin().kind === "you" || origin().kind === "place" ? away[i] : null);

  const more = () => {
    const box = listEl.querySelector<HTMLElement>(".list-results");
    if (!box || !data) return;
    const sectioned = !(query && sort === "match");
    const html: string[] = [];
    const end = Math.min(results.length, shown + PAGE);
    const dg = digitsFor(results);
    for (let k = shown; k < end; k++) {
      const i = results[k];
      const prev = k > 0 ? results[k - 1] : null;
      const section = (j: number) => (data!.hikes[j].longTrail ? "long" : data!.hikes[j].curated ? "curated" : "other");
      // Long trails are found by name but are not hikes: they come last, under their own heading.
      if ((sectioned || section(i) === "long") && (k === 0 || section(prev!) !== section(i))) {
        const title = { curated: "Curated hikes", other: k === 0 ? "Hikes" : "More hikes", long: "Multi-day hikes" }[section(i)];
        html.push(`<h2 class="list-section">${title}</h2>`);
      }
      html.push(cardHtml(data.hikes[i], i, awayFor(i), { saved: userLists.isSaved(data.hikes[i].id), ...dg }));
    }
    box.insertAdjacentHTML("beforeend", html.join(""));
    shown = end;
    fitNames(box);
  };

  // The map view hides the list, so the hike card over the map refits on its own width too.
  let lastWidth = 0;
  let lastCardWidth = 0;
  const refit = new ResizeObserver(() => {
    // Hidden reads 0: refitting on the way back to the same width would shift the list's place.
    if (listEl.clientWidth && listEl.clientWidth !== lastWidth) {
      lastWidth = listEl.clientWidth;
      refitNames(listEl);
      refitNames(mapCard);
    } else if (listEl.clientWidth) fitNames(listEl);
    if (mapCard.clientWidth !== lastCardWidth) {
      lastCardWidth = mapCard.clientWidth;
      refitNames(mapCard);
    }
  });
  refit.observe(listEl);
  refit.observe(mapCard);
  // More cards as the list nears its end.
  listEl.addEventListener("scroll", () => {
    if (listEl.clientHeight) listTop = listEl.scrollTop;
    if (listEl.scrollTop + listEl.clientHeight > listEl.scrollHeight - 800 && shown < results.length) more();
  });

  // --- map view ------------------------------------------------------------------------------
  const resultsGeoJSON = () => ({
    type: "FeatureCollection" as const,
    features: results.map((i) => ({
      type: "Feature" as const,
      properties: { i, name: data!.hikes[i].name, curated: data!.hikes[i].curated, difficulty: data!.hikes[i].difficulty, focus: i === focus },
      geometry: { type: "Point" as const, coordinates: data!.hikes[i].centre },
    })),
  });

  // Trail colours, label and halo from the look's map palette. A theme change restyles the map
  // (bindMap), and the style load that follows adds these layers again in the new colours.
  const addResultLayers = () => {
    if (!map) return;
    const flavor = effectiveFlavor();
    const p = palette(flavor);
    // Light and dark keep the outline and label halo they had before job T; a named theme takes
    // its route casing and its map halo.
    const outline = getComputedStyle(document.documentElement).getPropertyValue("--map-route-casing").trim() || p.halo;
    const halo = flavor === "light" ? "rgba(255,255,255,0.9)" : flavor === "dark" ? "rgba(0,0,0,0.85)" : p.halo;
    const color = ["match", ["get", "difficulty"], "easy", p.trail.easy, "moderate", p.trail.moderate, "hard", p.trail.hard, p.trail.unrated];
    if (!map.getSource("results")) map.addSource("results", { type: "geojson", data: resultsGeoJSON() });
    if (!map.getLayer("results"))
      map.addLayer({
        id: "results",
        type: "circle",
        source: "results",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["get", "focus"], 9, ["get", "curated"], 6.5, 4.5], 14, ["case", ["get", "focus"], 12, ["get", "curated"], 10, 9]],
          "circle-color": color as never,
          "circle-stroke-color": outline,
          "circle-stroke-width": ["case", ["get", "focus"], 3, 1.5],
        },
      });
    if (!map.getLayer("results-label"))
      map.addLayer({
        id: "results-label",
        type: "symbol",
        source: "results",
        filter: ["any", ["get", "curated"], ["get", "focus"]],
        minzoom: 9,
        layout: { "text-field": ["get", "name"], "text-font": ["IBM Plex Mono Medium"], "text-size": 12, "text-anchor": "top", "text-offset": [0, 0.8], "text-max-width": 10 },
        paint: { "text-color": p.label, "text-halo-color": halo, "text-halo-width": 1.4 },
      });
  };

  const showMapCard = (i: number | null) => {
    cardHike = i;
    mapCard.hidden = i === null;
    mapCard.innerHTML = i === null ? "" : cardHtml(data!.hikes[i], i, awayFor(i), { saved: userLists.isSaved(data!.hikes[i].id) });
    if (i !== null) fitNames(mapCard);
  };

  const startMap = async () => {
    if (map) return;
    const style = await packStyle(packs);
    if (!style || map) return;
    const camera = savedCamera();
    const o = origin();
    map = new MapLibre({
      container: mapEl.querySelector<HTMLElement>(".map")!,
      center: o.kind === "centre" ? camera.center : o.point,
      zoom: o.kind === "centre" ? Math.min(camera.zoom, 11) : 11,
      maxZoom: 17,
      attributionControl: { compact: true },
      style: style(effectiveFlavor()),
    });
    liveMap = map;
    foldCredit(map);
    map.on("style.load", addResultLayers);
    bindMap(map, style); // Explore's map lives as long as the app
    map.on("click", (e) => {
      const i = Number(nearestAt(map!, e.point, "results")?.properties?.i);
      showMapCard(Number.isFinite(i) ? i : null);
    });
    map.on("moveend", (e) => {
      if ((e as { originalEvent?: Event }).originalEvent) areaButton.hidden = false;
    });
  };

  /** Over the map: say when nothing matches, offer to clear the area, drop a filtered-out card. */
  const paintMapNotes = () => {
    if (!data) return;
    const none = !results.length;
    mapNote.hidden = !none;
    mapNote.textContent = activeCount(filters) ? "No hikes match these filters" : area ? "No hikes in this area" : "No hikes match this search";
    clearArea.hidden = !area;
    clearFilters.hidden = !(none && activeCount(filters));
    if (cardHike !== null && !results.includes(cardHike)) showMapCard(null);
  };

  const refreshMap = () => {
    (map?.getSource("results") as GeoJSONSource | undefined)?.setData(resultsGeoJSON());
  };

  // --- state ---------------------------------------------------------------------------------
  const update = () => {
    compute();
    refreshAsk();
    if (view === "list") renderList();
    else refreshMap();
    paintMapNotes();
    const sortLabel = SORTS.find((s) => s.id === sort)!.label;
    sortChip.querySelector(".chip-label")!.textContent = sortLabel;
    sortChip.setAttribute("aria-label", `Sort: ${sortLabel}`);
    const n = activeCount(filters);
    const badge = filterChip.querySelector<HTMLElement>(".chip-count")!;
    badge.hidden = !n;
    badge.textContent = String(n);
    filterChip.setAttribute("aria-label", n ? `Filters, ${n} on` : "Filters");
    clearButton.hidden = !query;
  };

  const setView = (v: "list" | "map") => {
    view = v;
    for (const b of root.querySelectorAll<HTMLButtonElement>(".seg-button")) b.setAttribute("aria-pressed", String(b.dataset.view === v));
    listEl.hidden = v !== "list";
    mapEl.hidden = v !== "map";
    if (v === "map") {
      paintMapNotes();
      void startMap().then(() => {
        map?.resize();
        refreshMap();
      });
    } else renderList();
  };

  const openHike = (i: number, back?: () => void) => {
    const h = data!.hikes[i];
    pushRecent(h.id);
    if (opener) {
      opener(h, back);
      return;
    }
    focus = i;
    setView("map");
    void startMap().then(() => {
      refreshMap();
      if (map) moveCamera(map, { center: h.centre, zoom: Math.max(map.getZoom(), 13), duration: 500 });
      showMapCard(i);
    });
  };

  // --- sheets --------------------------------------------------------------------------------
  const openSort = () => {
    const sheet = new Sheet("Sort hikes");
    sheet.body.innerHTML = `<div class="options" role="radiogroup" aria-label="Sort hikes">${SORTS.map(
      (s) =>
        `<button type="button" class="option" role="radio" aria-checked="${s.id === sort}" data-sort="${s.id}"${
          s.id === "match" && !query ? " disabled" : ""
        }><span class="option-mark" aria-hidden="true"></span>${s.label}</button>`,
    ).join("")}</div>`;
    sheet.body.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-sort]");
      if (!b || b.disabled) return;
      sort = b.dataset.sort as SortId;
      sheet.close();
      update();
    });
  };

  const openFilters = () => openFilterSheet(filters, countFor, (f) => sharedFilters.set(f), () => update());

  // --- events --------------------------------------------------------------------------------
  let typing = 0;
  input.addEventListener("input", () => {
    clearTimeout(typing);
    typing = window.setTimeout(() => {
      const before = query;
      query = input.value.trim();
      if (query && !before && sort === "closest") sort = "match";
      if (!query && sort === "match") sort = "closest";
      update();
    }, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    // A request that parsed into something to ask for opens the answer; anything else is a name search.
    if (askLine && data && askMod) askMod.openAskSheet(query, askEnv());
    input.blur();
  });
  clearButton.addEventListener("click", () => {
    input.value = "";
    query = "";
    if (sort === "match") sort = "closest";
    update();
    input.focus();
  });
  sortChip.addEventListener("click", openSort);
  filterChip.addEventListener("click", openFilters);
  root.querySelector(".seg")!.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-view]")?.dataset.view as "list" | "map" | undefined;
    if (v && v !== view) setView(v);
  });
  areaButton.addEventListener("click", () => {
    if (!map) return;
    area = map.getBounds();
    scope = null;
    areaButton.hidden = true;
    update();
  });
  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    // The park page answers its own taps; a hike page's nearby cards are answered here.
    if (t.closest(".trail-layer.page-park")) return;
    const save = t.closest<HTMLElement>(".card-save");
    if (save && data) {
      const i = Number(save.closest<HTMLElement>(".card")?.dataset.i);
      if (Number.isFinite(i)) void openSaveSheet(data.hikes[i], () => {});
      return;
    }
    const card = t.closest<HTMLElement>(".card");
    if (card) return openHike(Number(card.dataset.i));
    if (t.closest("[data-ask]") && data && askMod) return askMod.openAskSheet(query, askEnv());
    const row = t.closest<HTMLElement>("[data-place], [data-park]");
    if (row && data) {
      const found = data.index.search(query);
      if (row.dataset.park !== undefined) return openParkPage(found.parks[Number(row.dataset.park)]);
      scope = { kind: "place", place: found.places[Number(row.dataset.place)] };
      input.value = "";
      query = "";
      sort = "closest";
      area = null;
      update();
      return;
    }
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "clear-area") {
      area = null;
      update();
    } else if (act === "clear-place") {
      scope = null;
      update();
    } else if (act === "lists") void openLists();
    else if (act === "clear-filters") sharedFilters.set(emptyFilters());
  });
  paintPlaceholder();
  onSettingsChange(() => {
    paintPlaceholder();
    if (data) update();
  });
  onUnitsChange(() => {
    sharedFilters.set({ ...filters, within: null, length: [], climb: [] });
  });

  // Each time Explore comes into view, the first live fix brings "distance from you" up to date,
  // unless you have hardly moved: a list that reorders under a finger is worse than a near one.
  let stopWatch: (() => void) | null = null;
  const unwatch = () => {
    stopWatch?.();
    stopWatch = null;
  };
  ctx.onShow(() => {
    let done = false;
    const stop = watchPosition((p, state) => {
      if (done || state !== "live" || !p) return;
      done = true;
      queueMicrotask(unwatch);
      if (you && metresBetween(you, [p.lon, p.lat]) < 200) return;
      you = [p.lon, p.lat];
      locationProblem = null;
      if (data) update();
    });
    stopWatch = stop;
    if (done) unwatch();
  });
  ctx.onHide(unwatch);

  // Filters can change on the Map tab while this list is hidden and cannot scroll.
  ctx.onShow(() => {
    if (view === "list") listEl.scrollTop = listTop;
  });
  // Location allowed in the phone's settings while the app was away: pick it up on return.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || you || !data) return;
    void locationAgain().then((pos) => {
      if (!pos) return;
      you = [pos.coords.longitude, pos.coords.latitude];
      locationProblem = null;
      update();
    });
  });

  // --- loading -------------------------------------------------------------------------------
  const showLoading = () => {
    tools.hidden = false;
    seg.hidden = false;
    listEl.hidden = false;
    stateEl.hidden = true;
    listEl.innerHTML = `<div class="skeleton" aria-busy="true" aria-label="Loading hikes"><span></span><span></span><span></span><span></span></div>`;
  };
  const showProblem = (title: string, body: string) => {
    tools.hidden = true;
    seg.hidden = true;
    stateEl.hidden = true;
    listEl.hidden = false;
    listEl.innerHTML = `<div class="empty"><h2 class="empty-title">${esc(title)}</h2><p class="empty-body">${esc(body)}</p></div>`;
    resolveData(null);
  };
  const showEmpty = () => showProblem("No hikes in this region yet", "The maps are on the phone, but this region was built without its hike list.");

  packs.subscribe((state) => {
    // A map update that did not go through says so above the hikes; the old map stays in use.
    const problem = state.phase === "ready" ? state.problem : undefined;
    updateEl.hidden = !problem;
    if (problem) renderPackState(updateEl, problem, packs, { update: true });
    if (state.phase !== "ready") {
      tools.hidden = true;
    seg.hidden = true;
      listEl.hidden = true;
      mapEl.hidden = true;
      stateEl.hidden = false;
      renderPackState(stateEl, state, packs, { openMap: () => ctx.show("map") });
      return;
    }
    if (data || loading) return;
    if (!packs.file("search")) return showEmpty();
    loading = true;
    showLoading();
    void locationOnce().then(async (pos) => {
      if (!pos) {
        if (positionState() === "denied") {
          locationProblem = "denied";
          update();
        }
        return;
      }
      you = [pos.coords.longitude, pos.coords.latitude];
      locationProblem = null;
      update();
    });
    // Which hikes have a photo is known before the first card, so no card moves later.
    void loadCoverIndex()
      .then(() => loadData(ctx))
      .then((d) => {
        loading = false;
        data = d;
        resolveData(d);
        if (!d) return showEmpty();
        setView("list");
        update();
      })
      .catch((err) => {
        loading = false;
        log("SEARCH_ERROR", { error: String(err) });
        showProblem(
          err instanceof FormatError ? "This hike list needs a newer app" : "The hike list could not be read",
          err instanceof FormatError
            ? "The region was built in a newer format than this app reads. Update the app to see its hikes."
            : "Copy the region onto the phone again, then open Explore to see its hikes.",
        );
      });
  });
}
