// Trail page (job 2.10): one hike. The route on a map, its numbers (exactly the search record's),
// an elevation profile that moves a dot along the route, what is along the way, how to get to
// the start, today's sunrise and sunset, the forecast, and nearby hikes. Save, Share, Mark done,
// Directions and Start this hike. Unknown stays unknown: a field the pack does not
// have yet (park, description, attractions until jobs 2.4 and 2.5) is left out, never guessed.
import { Map as MapLibre, type GeoJSONSource } from "maplibre-gl";
import { FileSource, PMTiles } from "pmtiles";
import { cardHtml, fitNames, refitNames } from "../explore/card";
import { exploreData, type ExploreData } from "../explore/explore-tab";
import { metresBetween } from "../explore/filters";
import { currentId, readDetail, type HikeDetail, type HikeSummary, type LonLat } from "../explore/search-data";
import { openSaveSheet } from "../lists/save-sheet";
import * as lists from "../lists/user-data";
import { bindMap, packStyle } from "../map/map-style";
import { addMarkImages, markLayer } from "../map/marks";
import { ICONS } from "../icons";
import type { Packs } from "../packs/loader";
import { coverOf, showPageCover } from "../park/covers";
import { openParkPage } from "../shared/open";
import { shareCard } from "../you/share-image";
import { coordinates, directionsUrl, gettingThere } from "./getting-there";
import "./getting-there.css";
import { onPageClose, openPage, type PageHost } from "./page";
import { foldCredit } from "../shared/credit";
import { dropBrokenPhotos, photosBelow, photosSection } from "../shared/photos";
import { planHike } from "../live/nav";
import { distanceDigits, TerrainSampler, effectiveFlavor, formatClock, formatDistance, formatDuration, formatElevation, formatTemperature, fahrenheitToCelsius, onUnitsChange } from "../shared";
import { Sheet } from "../sheet";
import { mountProfile, type ProfileData } from "./profile";
import { sunTimes } from "./sun";
import { backByHtml } from "./back-by";
import { pastHikesHtml, pastHikesOn } from "./past-hikes";
import { ageText, forecastFor, recentPeriods, type ForecastResult } from "./weather";

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICON = {
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  save: svg('<path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z"/>'),
  saved: `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  done: svg('<circle cx="12" cy="12" r="9"/><path d="m8 12.5 3 3 5-6"/>'),
};

const SHAPE_LABEL: Record<HikeSummary["shape"], string> = {
  loop: "Loop",
  lollipop: "Loop with a stem",
  "out-and-back": "Out and back",
  "point-to-point": "Point to point",
  unknown: "Unknown",
};
const DIFFICULTY_LABEL: Record<HikeSummary["difficulty"], string> = { easy: "Easy", moderate: "Moderate", hard: "Hard", unknown: "Unknown" };
const ATTRACTION_LABEL: Record<string, string> = {
  waterfall: "Waterfall",
  viewpoint: "Viewpoint",
  peak: "Peak",
  lake: "Lake",
  river: "River",
  beach: "Beach",
  cave: "Cave",
  hot_spring: "Hot spring",
};
// The route's colours are the shared map tokens (style.css --map-route), 7:1 on every map fill.
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

type Host = PageHost & { packs: Packs };
let host: Host | null = null;
let probe: (() => Record<string, unknown>) | null = null;

/** What the open trail page holds, for the gate scripts: route drawn, profile points, lines. */
export function trailState(): Record<string, unknown> | null {
  return probe ? probe() : null;
}

export function initTrailPage(h: Host) {
  host = h;
}

/** Metres along a set of lines, and the point at a given distance. */
function measure(lines: LonLat[][]) {
  const flat: LonLat[] = [];
  const cum: number[] = [];
  let total = 0;
  for (const line of lines) {
    line.forEach((p, i) => {
      if (i > 0) total += metresBetween(line[i - 1], p);
      flat.push(p);
      cum.push(total);
    });
  }
  const at = (d: number): LonLat => {
    if (!flat.length) return [0, 0];
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return flat[0];
    const f = (d - cum[lo - 1]) / Math.max(1e-9, cum[lo] - cum[lo - 1]);
    const a = flat[lo - 1];
    const b = flat[lo];
    return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
  };
  return { total, at };
}

/** The profile to chart: the pack's own (every stepM metres), or sampled here from the terrain pack. */
async function profileFor(h: HikeSummary, detail: HikeDetail, packs: Packs): Promise<ProfileData | null> {
  let d: number[] = [];
  let e: number[] = [];
  if (detail.profile) {
    e = detail.profile.elevM;
    d = e.map((_, i) => i * detail.profile!.stepM);
  } else {
    const terrain = packs.file("terrain");
    if (!terrain || !detail.lines.length) return null;
    const sampler = new TerrainSampler(new PMTiles(new FileSource(terrain)), 12, 24);
    const pts = await sampler.sampleLine(detail.lines.flat(), 10);
    const good = pts.filter((p) => p.e !== null);
    if (good.length < 2) return null;
    d = good.map((p) => p.d);
    e = good.map((p) => p.e!);
  }
  // An out-and-back is walked there and back: the chart shows both ways, as the distance does.
  if (h.shape === "out-and-back" && d.length > 1) {
    const out = d[d.length - 1];
    for (let i = d.length - 2; i >= 0; i--) {
      d.push(2 * out - d[i]);
      e.push(e[i]);
    }
  }
  return { d, e };
}

function forecastHtml(r: ForecastResult): string {
  if (r.state === "offline")
    return `<p class="trail-msg">The forecast loads when the phone is online, and stays here for later.</p>`;
  if (r.state === "failed")
    return `<p class="trail-msg">The weather service did not answer. Try again in a few minutes.</p><button type="button" class="button button-quiet" data-trail="weather">Try again</button>`;
  const f = r.forecast;
  const rows = f.periods
    .slice(0, 1)
    .map(
      (p) => `<li class="wx-row"><span class="wx-name">${esc(p.name)}</span><span class="wx-rain">${p.rainChance ? `${p.rainChance}% rain` : ""}</span><span class="wx-temp">${
        p.tempF === null ? "" : formatTemperature(fahrenheitToCelsius(p.tempF))
      }</span><span class="wx-short fit-line" data-min="11">${esc(p.short)}</span></li>`,
    )
    .join("");
  return `<ul class="wx-list">${rows}</ul><p class="trail-meta trail-meta-lines"><span data-age="${f.fetchedAt}">${ageText(f.fetchedAt)}</span><span>From the National Weather Service</span></p>`;
}

// A few steps read in feet: "0.01 mi" says nothing.
const reachText = (m: number) => (m < 160 ? formatElevation(m) : formatDistance(m));

export async function openTrail(h: HikeSummary, back?: () => void) {
  if (!host) return;
  const { packs } = host;
  const page = openPage(host, {
    key: `hike:${h.id}`,
    kind: "hike",
    label: h.name,
    back,
    html: `<div class="trail-scroll">
      <div class="page-top"><button type="button" class="map-button trail-back" data-trail="back" aria-label="Back">${ICON.back}</button>
        <div class="trail-cover"></div>
        <div class="trail-map"><div class="map"></div></div></div>
      <div class="trail-body"></div>
    </div>`,
  });
  if (!page) return;
  const { layer, body, say } = page;
  layer.querySelector<HTMLElement>(".trail-back")!.focus({ preventScroll: true });
  let map: MapLibre | null = null;
  let detail: HikeDetail | null = null;
  let profile: ProfileData | null = null;
  let measured: ReturnType<typeof measure> | null = null;
  let weather: ForecastResult | null = null;
  let photos: Awaited<ReturnType<typeof photosBelow>> = { list: [], park: false };
  let data: ExploreData | null = null;
  let resize: ResizeObserver | null = null;
  let unbind: (() => void) | null = null;

  // A forecast that could not be fetched, or an old one, is asked for again once back online.
  const onOnline = () => {
    if (!weather || weather.state === "fresh") return;
    void forecastFor(h.start[1], h.start[0]).then((r) => {
      if (page.closed) return;
      weather = r;
      updateWeather();
    });
  };
  window.addEventListener("online", onOnline);
  void lists.markViewed(h).catch(() => {}); // Recently viewed in Lists; a failed write is not worth a message

  const stats = () => `
    <dl class="trail-stats">
      <div><dt>Distance</dt><dd data-key-figure>${formatDistance(h.distanceM)}</dd></div>
      <div><dt>Climb</dt><dd>${h.climbM === null ? "Unknown" : formatElevation(h.climbM)}</dd></div>
      <div><dt>Time</dt><dd>${h.hours === null ? "Unknown" : formatDuration(h.hours * 3600)}</dd></div>
      <div><dt>Difficulty</dt><dd>${DIFFICULTY_LABEL[h.difficulty]}</dd></div>
      <div class="stat-shape"><dt>Route type</dt><dd>${SHAPE_LABEL[h.shape]}</dd></div>
    </dl>`;

  /** The first forecast period's chance of rain, when a recent forecast is on the phone. */
  const rainNow = () => recentPeriods(weather)[0]?.rainChance ?? null;
  const backBy = () => backByHtml({ hours: h.hours, lat: h.start[1], lon: h.start[0], rainChance: rainNow() }, esc);

  // Said before Start: part of the way may not be open to walkers.
  const closed = () =>
    h.closedKm === null
      ? ""
      : `<div class="trail-closed-note">${ICONS.alert}<div><p>Part of this route, about ${reachText(h.closedKm * 1000)}, is mapped closed.</p><p class="fit-line" data-min="12">Check with the park before you go.</p></div></div>`;

  const actions = () => {
    const saved = safe(() => lists.isSaved(h.id), false);
    const done = safe(() => lists.completedFor(h.id), []);
    return `${closed()}<button type="button" class="button button-primary trail-start" data-trail="start">Start this hike</button>
    <div class="trail-actions">
      <button type="button" class="action" data-trail="save" aria-pressed="${saved}">${saved ? ICON.saved : ICON.save}<span>${saved ? "Saved" : "Save"}</span></button>
      <button type="button" class="action" data-trail="share">${ICONS.share}<span>Share</span></button>
      <button type="button" class="action" data-trail="done" aria-pressed="${done.length > 0}">${ICON.done}<span>${done.length ? "Done" : "Mark done"}</span></button>
    </div>`;
  };

  const along = () => {
    if (!detail?.attractions.length) return "";
    return `<section class="trail-section"><h2 class="trail-h2">Along the way</h2><ul class="poi-list">${detail.attractions
      .map(
        (a) =>
          `<li><span class="poi-name">${esc(a.name ?? ATTRACTION_LABEL[a.kind])}</span><span class="poi-at">${
            a.atKm === null ? "" : `${formatDistance(a.atKm * 1000)} in`
          }</span></li>`,
      )
      .join("")}</ul></section>`;
  };

  const about = () => {
    if (!detail?.description && !detail?.agencyUrl) return "";
    return `<section class="trail-section"><h2 class="trail-h2">About</h2>${detail.description ? `<p class="trail-text">${esc(detail.description)}</p>` : ""}${
      detail.descriptionSource ? `<p class="trail-meta">Text from the ${esc(detail.descriptionSource)}</p>` : ""
    }${detail.agencyUrl ? `<a class="text-button trail-link" href="${esc(detail.agencyUrl)}">${esc(h.agency ? `${h.agency} page` : "Agency page")}</a>` : ""}</section>`;
  };

  const way = () => gettingThere(h, reachText, metresBetween);
  const reach = () => {
    const w = way();
    return `<section class="getting"><h2 class="trail-h2">${ICONS.parking}<span>Getting there</span></h2>
      ${w.missing ? `<p class="getting-missing">${w.missing}</p>` : ""}
      ${w.name ? `<p class="getting-name fit-line" data-min="13">${esc(w.name)}</p>` : ""}
      <p class="getting-detail">${esc(w.detail)}</p>
      ${h.trailhead?.name ? `<p class="getting-trailhead">Trailhead: ${esc(h.trailhead.name)}</p>` : ""}
      <div class="getting-buttons">
        <a class="button button-quiet getting-directions" href="${directionsUrl(w.target)}" data-trail="directions" target="_blank" rel="noopener">${ICONS.directions}<span>${w.directions}</span></a>
        <button type="button" class="button button-quiet" data-trail="copy" aria-label="Copy coordinates ${coordinates(w.target)}">${ICONS.copy}<span class="coords">${coordinates(w.target).split(" ").map((c) => `<span>${c}</span>`).join(" ")}</span></button>
      </div></section>`;
  };

  const parkLine = () => {
    if (!h.park) return "";
    const park = data?.parks.find((p) => p.id === h.parkId);
    return park
      ? `<button type="button" class="trail-park-link fit-line" data-min="13" data-trail="park">${esc(h.park)}</button>`
      : `<p class="trail-park-link fit-line" data-min="13">${esc(h.park)}</p>`;
  };

  const sun = () => {
    const t = sunTimes(new Date(), h.start[1], h.start[0]);
    const time = (d: Date | null) => (d ? formatClock(d) : "None");
    return `<dl class="sun"><div><dt>Sunrise</dt><dd>${time(t.sunrise)}</dd></div><div><dt>Sunset</dt><dd>${time(t.sunset)}</dd></div></dl>`;
  };

  const nearby = () => {
    if (!data) return "";
    const idx = data.hikes
      .map((x, i) => ({ i, m: x.id === currentId(h.id) || x.name === h.name || x.longTrail ? Infinity : metresBetween(h.start, x.start) }))
      .sort((a, b) => a.m - b.m)
      .slice(0, 4)
      .filter((x) => Number.isFinite(x.m));
    if (!idx.length) return "";
    const dg = { digits: distanceDigits(idx.map((x) => data!.hikes[x.i].distanceM)), awayDigits: distanceDigits(idx.map((x) => x.m)) };
    return `<section class="trail-section"><h2 class="trail-h2">Nearby hikes</h2>${idx
      .map((x) => cardHtml(data!.hikes[x.i], x.i, x.m, { saved: safe(() => lists.isSaved(data!.hikes[x.i].id), false), hidePark: h.park ?? h.agency, ...dg }))
      .join("")}</section>`;
  };

  const render = () => {
    body.innerHTML = `
      <h1 class="trail-name fit-line" data-min="17">${esc(h.name)}</h1>
      ${parkLine()}
      ${h.agency && h.agency !== h.park ? `<p class="trail-agency fit-line" data-min="13">${esc(h.agency)}</p>` : ""}
      ${stats()}
      <p class="trail-backby">${backBy()}</p>
      <div class="trail-actions-wrap">${actions()}</div>
      ${reach()}
      ${safe(() => pastHikesHtml(pastHikesOn(h.id)), "")}
      ${photos.park ? photosSection(photos.list, "Photos of the park", "in this park") : photosSection(photos.list, "Photos", "near this hike")}
      <section class="trail-section"><h2 class="trail-h2">Elevation</h2><div class="profile" aria-busy="${!profile}">${
        profile || detail ? "" : `<div class="skeleton skeleton-short"><span></span></div>`
      }</div></section>
      ${about()}
      ${along()}
      <section class="trail-section"><h2 class="trail-h2">Today</h2><div class="wx">${
        weather ? forecastHtml(weather) : `<div class="skeleton skeleton-short" aria-busy="true"><span></span></div>`
      }</div>${sun()}</section>
      ${nearby()}`;
    const box = body.querySelector<HTMLElement>(".profile")!;
    if (profile) {
      const places = (detail?.attractions ?? []).flatMap((a) => (a.name && a.atKm !== null ? [{ atM: a.atKm * 1000, name: a.name }] : []));
      mountProfile(box, { ...profile, places }, (d) => moveDot(d));
    }
    else if (detail) box.innerHTML = `<p class="trail-msg">No terrain covers this hike, so there is no elevation profile for it.</p>`;
    dropBrokenPhotos(body, () => body.querySelector(".photo-strip")?.closest("section")?.remove());
    fitNames(body);
  };

  const updateActions = () => {
    const box = body.querySelector<HTMLElement>(".trail-actions-wrap");
    if (box) box.innerHTML = actions();
  };
  const updateWeather = () => {
    const box = body.querySelector<HTMLElement>(".wx");
    if (box) box.innerHTML = weather ? forecastHtml(weather) : `<div class="skeleton skeleton-short" aria-busy="true"><span></span></div>`;
    if (box) fitNames(box);
    const line = body.querySelector<HTMLElement>(".trail-backby");
    if (line) line.innerHTML = backBy();
  };

  const moveDot = (d: number) => {
    if (!measured || !map) return;
    // On an out-and-back the second half walks the line back.
    const dd = h.shape === "out-and-back" && d > measured.total ? 2 * measured.total - d : d;
    const p = measured.at(Math.min(dd, measured.total));
    (map.getSource("dot") as GeoJSONSource | undefined)?.setData({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: p } });
  };

  const stopUnits = onUnitsChange(() => render());
  const stopLists = lists.onChange(() => !page.closed && updateActions());
  let width = 0;
  resize = new ResizeObserver(() => {
    if (body.clientWidth === width) return;
    width = body.clientWidth;
    refitNames(body);
  });
  resize.observe(body);
  onPageClose(page, () => {
    window.removeEventListener("online", onOnline);
    unbind?.();
    map?.remove();
    map = null;
    resize?.disconnect();
    stopLists();
    stopUnits();
  });

  layer.addEventListener("click", async (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-trail]");
    if (!t) return;
    const act = t.dataset.trail;
    if (act === "back") return page.close();
    if (act === "directions") return; // the link hands the point to the phone's maps app
    e.preventDefault();
    try {
      if (act === "save") await openSaveSheet(h, say);
      else if (act === "share") await share();
      else if (act === "copy") await copy(coordinates(way().target));
      else if (act === "park") {
        const park = data?.parks.find((p) => p.id === h.parkId);
        if (park) openParkPage(park);
      }
      else if (act === "done") openDone();
      else if (act === "start") {
        if (!detail?.lines.length) return say("This hike's route is not loaded yet");
        // The route shows on Record at once; its junctions follow from the trail graph.
        void planHike(h, detail);
        host!.show("record");
      } else if (act === "weather") {
        weather = null;
        updateWeather();
        weather = await forecastFor(h.start[1], h.start[0]);
        updateWeather();
      }
    } catch (err) {
      log("TRAIL_ACTION_ERROR", { act, error: String(err) });
      say("That did not save. Try again.");
    }
  });

  const share = async () => {
    if (!detail?.lines.length) return say("This hike's route is not loaded yet");
    try {
      await shareCard({ title: h.name, place: h.park ?? h.agency, lines: detail.lines, km: h.distanceM / 1000, climbM: h.climbM, timeS: h.hours === null ? null : h.hours * 3600, dateMs: null });
    } catch (err) {
      // Closing Android's share sheet is not a failure.
      if (!/cancel|abort/i.test(String(err))) say("Sharing did not work. Try again.");
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say("Coordinates copied");
    } catch {
      say("The phone did not allow copying");
    }
  };

  const openDone = () => {
    const sheet = new Sheet("Mark as done");
    const today = new Date();
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const done = safe(() => lists.completedFor(h.id), []);
    sheet.body.innerHTML = `<label class="field"><span class="field-label">Date you did it</span><input type="date" class="field-input" value="${iso(today)}" max="${iso(today)}"></label>${
      done.length ? `<p class="trail-meta">Done before on ${done.map((c) => esc(c.date)).join(", ")}</p>` : ""
    }`;
    sheet.footer.innerHTML = `<button type="button" class="button button-primary" data-act="mark">Mark done</button>`;
    sheet.footer.querySelector("button")!.addEventListener("click", async () => {
      const date = sheet.body.querySelector<HTMLInputElement>(".field-input")!.value || iso(today);
      try {
        await lists.markDone(h, date);
        sheet.close();
        say("Marked as done");
        updateActions();
      } catch (err) {
        log("TRAIL_ACTION_ERROR", { act: "mark", error: String(err) });
        say("That did not save. Try again.");
      }
    });
  };

  probe = () => ({
    id: h.id,
    closed: page.closed,
    lines: detail?.lines.map((l) => l.length) ?? null,
    profilePoints: profile?.d.length ?? 0,
    routeRendered: map && map.getLayer("route") ? map.queryRenderedFeatures({ layers: ["route"] }).length : 0,
    mapLoaded: map ? map.loaded() && map.areTilesLoaded() : false,
    weather: weather?.state ?? null,
  });
  render();
  void lists
    .load()
    .then(() => !page.closed && updateActions())
    .catch(() => {});

  // The photo, the map, the detail record, the profile and the forecast arrive on their own.
  const cover = coverOf(h, true).catch(() => null);
  void cover.then((c) => {
    if (!page.closed) showPageCover(layer.querySelector<HTMLElement>(".trail-cover")!, c, h);
  });
  // The park's name is a way to its page once the hike list is in.
  void exploreData.then((d) => {
    if (page.closed || !d) return;
    data = d;
    render();
  });
  const style = await packStyle(packs);
  if (page.closed) return;
  if (style) {
    map = new MapLibre({
      container: layer.querySelector<HTMLElement>(".map")!,
      bounds: h.bbox,
      // Clear of the back button above and the attribution line below.
      fitBoundsOptions: { padding: { top: 76, bottom: 44, left: 32, right: 32 } },
      interactive: false,
      attributionControl: { compact: true },
      style: style(effectiveFlavor()),
    });
    foldCredit(map);
    // Route colours come from the look's tokens, read on every style load (a theme change restyles).
    const addLayers = () => {
      if (!map) return;
      const c = { line: css("--map-route"), casing: css("--map-route-casing") };
      addMarkImages(map);
      const route = { type: "Feature" as const, properties: {}, geometry: { type: "MultiLineString" as const, coordinates: detail?.lines ?? [] } };
      if (!map.getSource("route")) map.addSource("route", { type: "geojson", data: route });
      if (!map.getSource("dot")) map.addSource("dot", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      if (!map.getSource("start")) map.addSource("start", { type: "geojson", data: { type: "Feature", properties: { kind: "start" }, geometry: { type: "Point", coordinates: h.start } } });
      map.addLayer({ id: "route-casing", type: "line", source: "route", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": c.casing, "line-width": 8 } });
      map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": c.line, "line-width": 4.5 } });
      map.addLayer(markLayer("start", "start"));
      map.addLayer({ id: "dot", type: "circle", source: "dot", paint: { "circle-radius": 7, "circle-color": c.casing, "circle-stroke-color": c.line, "circle-stroke-width": 4 } });
    };
    map.on("style.load", addLayers);
    // Unbound in close(): a settings listener left behind would keep this whole page alive.
    unbind = bindMap(map, style);
  }

  const geometry = packs.file("geometry");
  if (geometry) {
    try {
      const t0 = performance.now();
      const [offset, length] = h.detail;
      detail = readDetail(JSON.parse(await geometry.slice(offset, offset + length).text()));
      measured = measure(detail.lines);
      profile = await profileFor(h, detail, packs);
      log("TRAIL_DETAIL", { id: h.id, ms: Math.round(performance.now() - t0), lines: detail.lines.length, profile: profile?.d.length ?? 0 });
      if (page.closed) return;
      (map?.getSource("route") as GeoJSONSource | undefined)?.setData({ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: detail.lines } });
    } catch (err) {
      log("TRAIL_DETAIL_ERROR", { id: h.id, error: String(err) });
    }
  }
  // The one at the top of the page is not shown again in the strip.
  photos = await photosBelow(packs.file("photos"), h.id, h.parkId, (await cover)?.photo.file);
  if (page.closed) return;
  render();
  weather = await forecastFor(h.start[1], h.start[0]);
  if (!page.closed) updateWeather();
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
