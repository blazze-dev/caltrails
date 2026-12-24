// Search on the Map tab (designers review, job 6): Explore's search pill over the map, on the same
// search index. Matching parks come first, then hikes, then places. Choosing a park fits and
// highlights it; a hike is fitted and its card shown; a place is flown to.
import type { Map } from "maplibre-gl";
import { exploreData, ICON } from "../explore/explore-tab";
import type { HikeSummary } from "../explore/search-data";
import { distanceParts, joinParts } from "../shared/units";
import { parkLine, type MapCard } from "./map-card";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const MAX = 8;

type Hit = { label: string; sub: string; go: (m: Map) => void };

// A hike's line: its length and shape, then its park. A through route says it takes days.
const SHAPE: Record<HikeSummary["shape"], string> = { loop: "loop", lollipop: "loop", "out-and-back": "out and back", "point-to-point": "one way", unknown: "" };
function hikeSub(h: HikeSummary): string {
  const size = [joinParts(distanceParts(h.distanceM)), h.source === "trail" ? "" : SHAPE[h.shape]].filter(Boolean).join(" ");
  return [h.longTrail ? "Multi-day hike" : "", size, h.park].filter(Boolean).join(" · ");
}

export function mountMapSearch(wrap: HTMLElement, map: () => Map | null, card: () => MapCard): HTMLElement {
  const box = document.createElement("div");
  box.className = "map-search";
  box.innerHTML = `<label class="search">${ICON.search}<input type="search" class="search-input" placeholder="Search hikes, parks or places" enterkeyhint="search" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-label="Search the map" role="combobox" aria-expanded="false" aria-controls="map-search-list"><button type="button" class="search-clear" aria-label="Clear search" hidden>${ICON.clear}</button></label>
    <ul class="map-search-list" id="map-search-list" role="listbox" aria-label="Search results" hidden></ul>`;
  wrap.append(box);
  const input = box.querySelector<HTMLInputElement>(".search-input")!;
  const clear = box.querySelector<HTMLButtonElement>(".search-clear")!;
  const list = box.querySelector<HTMLUListElement>(".map-search-list")!;
  let hits: Hit[] = [];

  const close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
  };

  const render = async () => {
    const q = input.value.trim();
    clear.hidden = !input.value;
    const data = await exploreData;
    if (!q || !data) return close();
    const found = data.index.search(q);
    hits = [
      ...found.parks.map((p): Hit => ({ label: p.name, sub: parkLine(p), go: () => card().showPark(p) })),
      ...found.hikes.slice(0, MAX).map((i): Hit => {
        const h = data.hikes[i];
        const go = () => card().showHike(h); // fits the hike above its card
        return { label: h.name, sub: hikeSub(h), go };
      }),
      ...found.places.slice(0, 3).map((p): Hit => ({ label: p.name, sub: "Place", go: (m) => (card().clear(), void m.flyTo({ center: p.point, zoom: 13 })) })),
    ];
    list.innerHTML = hits.length
      ? hits.map((h, i) => `<li><button type="button" class="map-search-hit" role="option" data-i="${i}"><span class="map-search-name">${esc(h.label)}</span><span class="map-search-sub">${esc(h.sub)}</span></button></li>`).join("")
      : `<li class="map-search-none">Nothing on the map matches that</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  };

  const choose = (i: number) => {
    const m = map();
    const hit = hits[i];
    if (!m || !hit) return;
    input.value = hit.label;
    clear.hidden = false;
    close();
    input.blur();
    hit.go(m);
  };

  input.addEventListener("input", () => void render());
  input.addEventListener("focus", () => input.value.trim() && void render());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && hits.length) choose(0);
    if (e.key === "Escape") close();
  });
  clear.addEventListener("click", () => {
    input.value = "";
    clear.hidden = true;
    close();
    input.focus();
  });
  list.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".map-search-hit");
    if (b) choose(Number(b.dataset.i));
  });
  wrap.addEventListener("pointerdown", (e) => {
    if (!box.contains(e.target as Node)) close();
  });
  return box;
}
