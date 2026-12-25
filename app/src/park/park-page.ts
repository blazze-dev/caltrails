// The park page: what the park is, all its hikes on one map and in a list, a photo, the way there
// and the agency's page. It shares the hike page's frame, so Back and scroll places work alike.
import { Map as MapLibre, type GeoJSONSource } from "maplibre-gl";
import { cardHtml, fitNames, refitNames } from "../explore/card";
import { exploreData, type ExploreData } from "../explore/explore-tab";
import { readDetail, type Bbox, type HikeSummary, type LonLat, type Park } from "../explore/search-data";
import { ICONS } from "../icons";
import { openSaveSheet } from "../lists/save-sheet";
import * as lists from "../lists/user-data";
import { bindMap, packStyle } from "../map/map-style";
import type { Packs } from "../packs/loader";
import { effectiveFlavor, formatNumber, onUnitsChange } from "../shared";
import { openHikePage, openParkOnMap } from "../shared/open";
import { foldCredit } from "../shared/credit";
import { dropBrokenPhotos, photosBelow, photosSection, type Photo } from "../shared/photos";
import { distanceDigits } from "../shared/units";
import { directionsUrl, UNNAMED_LOT } from "../trail/getting-there";
import "../trail/getting-there.css";
import { onPageClose, openPage, type PageHost } from "../trail/page";
import { coverOf, showPageCover } from "./covers";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const BACK = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>`;
const PAGE = 40;

type Host = PageHost & { packs: Packs };
let host: Host | null = null;

export function initParkPage(h: Host) {
  host = h;
}

/** The park's outline as rings, from the pack's parks file. Parsed once, when a park first opens. */
let outlines: { file: Blob; rings: Promise<Map<string, LonLat[][]>> } | null = null;
function outlineOf(packs: Packs, id: string): Promise<LonLat[][]> {
  const file = packs.file("parks");
  if (!file) return Promise.resolve([]);
  if (outlines?.file !== file)
    outlines = {
      file,
      rings: file
        .text()
        .then((t) => new Map<string, LonLat[][]>((JSON.parse(t).parks ?? []).map((p: { id: string; polys: LonLat[][][] }) => [p.id, p.polys.flat()])))
        .catch(() => new Map()),
    };
  return outlines.rings.then((all) => all.get(id) ?? []);
}

const around = (boxes: Bbox[]): Bbox | null =>
  boxes.length
    ? boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] as Bbox)
    : null;

export async function openPark(park: Park, back?: () => void) {
  if (!host) return;
  const { packs } = host;
  const page = openPage(host, {
    key: `park:${park.id}`,
    kind: "park",
    label: park.name,
    back,
    html: `<div class="trail-scroll">
      <div class="page-top"><button type="button" class="map-button trail-back" data-park-act="back" aria-label="Back">${BACK}</button>
        <div class="trail-cover"></div>
        <div class="trail-map"><div class="map"></div></div></div>
      <div class="trail-body"></div>
    </div>`,
  });
  if (!page) return;
  const { layer, body, scroll, say } = page;
  layer.querySelector<HTMLElement>(".trail-back")!.focus({ preventScroll: true });

  let data: ExploreData | null = null;
  let ids: number[] = [];
  let shown = 0;
  let lines: LonLat[][] = [];
  let rings: LonLat[][] = [];
  let map: MapLibre | null = null;
  let unbind: (() => void) | null = null;
  let photos: Photo[] = [];

  /** The park's own parking: that of its first hike with any, curated hikes first. */
  const lot = () => ids.map((i) => data!.hikes[i]).find((h) => h.parking) ?? null;

  const head = () => {
    const served = lot();
    const p = served?.parking ?? null;
    const target = p?.point ?? park.label ?? park.centre;
    const count = ids.length || park.hikes;
    return `<h1 class="trail-name fit-line" data-min="15">${esc(park.name)}</h1>
      ${park.type ? `<p class="park-type">${esc(park.type)}</p>` : ""}
      ${park.agency ? `<p class="trail-agency fit-line" data-min="12">${esc(park.agency)}</p>` : ""}
      <div class="park-buttons">
        <a class="button button-primary" data-park-act="directions" href="${directionsUrl(target)}" target="_blank" rel="noopener">${ICONS.directions}<span>${p ? "Directions to parking" : "Directions to the park"}</span></a>
        ${p ? `<p class="park-note fit-line" data-min="11">${esc(p.name ?? UNNAMED_LOT)}</p><p class="park-note fit-line" data-min="11">This lot serves ${esc(served!.name)}</p>` : data ? `<p class="park-note">No parking is mapped, so Directions points inside the park.</p>` : ""}
        <button type="button" class="button button-quiet" data-park-act="map">${ICONS.map}<span>Show on the map</span></button>
      </div>
      ${park.url ? `<a class="text-button trail-link" href="${esc(park.url)}" target="_blank" rel="noopener">${esc(park.agency ? `${park.agency} page` : "Agency page")}</a>` : ""}
      ${photosSection(photos, "Photos", "in this park")}
      <section class="trail-section"><h2 class="trail-h2">${formatNumber(count)} ${count === 1 ? "hike" : "hikes"}</h2><div class="park-hikes"></div></section>`;
  };

  const more = () => {
    const box = body.querySelector<HTMLElement>(".park-hikes");
    if (!box || !data || shown >= ids.length) return;
    const digits = distanceDigits(ids.map((i) => data!.hikes[i].distanceM));
    const next = ids.slice(shown, shown + PAGE);
    box.insertAdjacentHTML("beforeend", next.map((i) => cardHtml(data!.hikes[i], i, null, { saved: lists.isSaved(data!.hikes[i].id), digits, hidePark: park.name })).join(""));
    shown += next.length;
    fitNames(box);
  };

  const render = () => {
    const top = scroll.scrollTop;
    const keep = shown;
    body.innerHTML = head();
    dropBrokenPhotos(body, () => body.querySelector(".photo-strip")?.closest("section")?.remove());
    shown = 0;
    more();
    while (shown < keep && shown < ids.length) more();
    fitNames(body);
    scroll.scrollTop = top;
  };

  const collection = (coords: LonLat[][]) => ({ type: "Feature" as const, properties: {}, geometry: { type: "MultiLineString" as const, coordinates: coords } });
  const paintMap = () => {
    (map?.getSource("park-hikes") as GeoJSONSource | undefined)?.setData(collection(lines));
    (map?.getSource("park-edge") as GeoJSONSource | undefined)?.setData(collection(rings));
  };

  layer.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const act = t.closest<HTMLElement>("[data-park-act]")?.dataset.parkAct;
    if (act === "back") return page.close();
    if (act === "map") return openParkOnMap(park);
    const card = t.closest<HTMLElement>(".card");
    if (!card || !data) return;
    const hike: HikeSummary = data.hikes[Number(card.dataset.i)];
    if (t.closest(".card-save")) void openSaveSheet(hike, say);
    else openHikePage(hike);
  });
  scroll.addEventListener("scroll", () => {
    if (scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - 800) more();
  });

  let width = 0;
  const resize = new ResizeObserver(() => {
    if (body.clientWidth === width) return;
    width = body.clientWidth;
    refitNames(body);
  });
  resize.observe(body);
  const stopUnits = onUnitsChange(() => render());
  onPageClose(page, () => {
    resize.disconnect();
    stopUnits();
    unbind?.();
    map?.remove();
    map = null;
  });

  render();
  void lists.load().catch(() => {});
  data = await exploreData;
  if (page.closed || !data) return;
  const hikes = data.hikes;
  ids = hikes.map((_, i) => i).filter((i) => hikes[i].parkId === park.id && !hikes[i].longTrail);
  ids.sort((a, b) => Number(hikes[b].curated) - Number(hikes[a].curated) || hikes[a].name.localeCompare(hikes[b].name));
  render();

  const whole = { id: "", parkId: park.id, park: park.name };
  void coverOf(whole).then(async (c) => {
    if (page.closed) return;
    showPageCover(layer.querySelector<HTMLElement>(".trail-cover")!, c, whole, false);
    photos = (await photosBelow(packs.file("photos"), null, park.id, c?.photo.file)).list;
    if (!page.closed && photos.length) render();
  });

  const style = await packStyle(packs);
  const bounds = park.bbox ?? around(ids.map((i) => hikes[i].bbox));
  if (page.closed) return;
  if (style) {
    map = new MapLibre({
      container: layer.querySelector<HTMLElement>(".map")!,
      ...(bounds ? { bounds, fitBoundsOptions: { padding: { top: 64, bottom: 36, left: 28, right: 28 }, maxZoom: 15 } } : { center: park.centre, zoom: 13 }),
      interactive: false,
      attributionControl: { compact: true },
      style: style(effectiveFlavor()),
    });
    foldCredit(map);
    map.on("style.load", () => {
      if (!map) return;
      const line = css("--map-route");
      const edge = css("--ink-2");
      const casing = css("--map-route-casing");
      if (!map.getSource("park-edge")) map.addSource("park-edge", { type: "geojson", data: collection(rings) });
      if (!map.getSource("park-hikes")) map.addSource("park-hikes", { type: "geojson", data: collection(lines) });
      map.addLayer({ id: "park-edge", type: "line", source: "park-edge", paint: { "line-color": edge, "line-width": 1, "line-opacity": 0.55 } });
      map.addLayer({ id: "park-hikes-casing", type: "line", source: "park-hikes", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": casing, "line-width": 5 } });
      map.addLayer({ id: "park-hikes", type: "line", source: "park-hikes", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": line, "line-width": 2.5 } });
    });
    unbind = bindMap(map, style);
  }

  rings = await outlineOf(packs, park.id);
  paintMap();
  // Each hike's line is one slice of the geometry file; a big park fills in as they arrive.
  const geometry = packs.file("geometry");
  if (!geometry) return;
  for (let at = 0; at < ids.length && !page.closed; at += 25) {
    const slices = await Promise.all(
      ids.slice(at, at + 25).map(async (i) => {
        const [offset, length] = hikes[i].detail;
        try {
          return readDetail(JSON.parse(await geometry.slice(offset, offset + length).text())).lines;
        } catch {
          return [];
        }
      }),
    );
    lines.push(...slices.flat());
    paintMap();
  }
}
