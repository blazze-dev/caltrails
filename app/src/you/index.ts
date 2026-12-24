// You tab (job 2.13, lane Y): totals for this week, month, year and all time; every hike with
// its route drawn small; a map of every track together; and a page per hike with its map,
// numbers, elevation profile, splits, notes, trim, export and delete with undo. Phase 4 adds
// milestones and park stamps (sections.ts) and the hike summary after Stop and save (summary.ts).
//
// The frame mounts this module by itself (app/src/main.ts) through `mount(ctx)`. `mountYou`
// takes its dependencies explicitly, so the headless harness can run the tab in a browser.
import "./you.css";
import "./share-image.css";
import { CARD_BUTTON, cardOf } from "./card-of";
import { shareCard } from "./share-image";
import { forgetOwnPhotos } from "./own-photo";
import { currentId } from "../explore/search-data";
import { FileSource, PMTiles } from "pmtiles";
import type { TabContext } from "../frame";
import {
  Library,
  TerrainSampler,
  computeStats,
  distanceDigits,
  distanceParts,
  type Split,
  type Units,
  elevationParts,
  formatDuration,
  getUnits,
  joinParts,
  libraryAvailable,
  markCompletedFromTrack,
  onUnitsChange,
  updateUserData,
  paceParts,
  readTrackText,
  splitsFor,
  type CompletedHike,
  type Parts,
  type TrackFix,
  type TrackStats,
  type TrackSummary,
} from "../shared";
import {
  PERIODS,
  clockTime,
  factsFrom,
  forgetCache,
  hikeFacts,
  longWhen,
  monthOf,
  rememberMatch,
  shortWhen,
  titleOf,
  totals,
  trackStats,
  type Archives,
  type Hike,
  type Period,
  type YouDeps,
} from "./data";
import { mountProfile, sketchSvg, type Profile } from "./draw";
import { paceBar } from "./pace-bar";
import { weeklyBarsHtml, weeklyDistance } from "./weekly";
import { YOU_ICONS } from "./icons";
import { SHORT_HIKE_M } from "../shared/stats";
import { leave } from "../shared/motion";
import { createYouMap, type YouMap } from "./map";
import { photosForHike } from "../shared/photos";
import { hikesNear, matchTrack, type Match } from "./match";
import { renderSettings } from "./settings";
import { milestones, type HikeInput, type Milestones } from "./milestones";
import { ParkIndex, collectStamps, type Stamp } from "./stamps";
import { keepFitted, milestonesHtml, stampStripHtml, stampsPageHtml, type HikeLookup } from "./sections";
import { fitAll, fitText } from "./html";
import { SummaryView, setShareAction, type ShareAction } from "./summary";
import { flushPendingDeletes, openShareSheet, unshareHike, type RecapMatch } from "./share-sheet";
import { ACTIVITY_LABEL } from "../live/live-screen";
import { Sheet } from "../sheet";
import { Capacitor } from "@capacitor/core";
import type { Mark } from "../recorder";

export type { YouDeps } from "./data";
export { setShareAction, type ShareAction } from "./summary";

const log = (tag: string, data: unknown) => console.log(`SB_YOU_${tag} ${JSON.stringify(data)}`);
const PERIOD_KEY = "sb.you.period";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** A number, then a no-break space and its unit set small; no space before a slash ("19:12/mi"). */
const num = (p: Parts) => `${esc(p.value)}${p.unit.startsWith("/") ? "" : "\u00a0"}<span class="you-unit">${esc(p.unit)}</span>`;
/** "1 h 56 min" with the units set small. */
function dur(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}\u00a0<span class="you-unit">min</span>`;
  return `${h}\u00a0<span class="you-unit">h</span> ${m}\u00a0<span class="you-unit">min</span>`;
}

/** The frame's entry point. */
export function mount(ctx: TabContext) {
  let archives: Archives | null = null;
  const deps: YouDeps = {
    library: Library,
    available: libraryAvailable(),
    readText: readTrackText,
    async archives() {
      if (archives) return archives;
      const [base, trails, terrain] = ["base", "trails", "terrain"].map((k) => ctx.packs.file(k));
      if (!base || !trails || !terrain) return null;
      archives = { base: new PMTiles(new FileSource(base)), trails: new PMTiles(new FileSource(trails)), terrain: new PMTiles(new FileSource(terrain)) };
      return archives;
    },
    whenArchives(fn) {
      void ctx.packs.ready().then(fn);
    },
    async file(kind) {
      return ctx.packs.file(kind);
    },
    showTab(tab) {
      ctx.show(tab);
    },
  };
  // The app shares hikes (lane S, share-sheet.ts); the You harness leaves Share out.
  const you = mountYou(ctx.root, deps, { share: true });
  ctx.onShow(() => you.show());
  ctx.onHide(() => you.hide());
  // Stop and save on the Record tab (record-tab.ts stop()) asks for the hike summary.
  window.addEventListener("sb-hike-saved", (e) => {
    const hikeId = (e as CustomEvent<{ hikeId?: string }>).detail?.hikeId;
    if (hikeId) void you.saved(hikeId, () => ctx.show("you"));
  });
}

export interface YouHandle {
  show(): void;
  hide(): void;
  /** A recording was just saved: shows the tab (through `show`) with its summary, unless the track is a replay or an import. */
  saved(hikeId: string, show: () => void): Promise<void>;
  /** Opens the share sheet for a hike (only with `share` on). */
  share(hikeId: string): void;
}

type Phase = "loading" | "ready" | "empty" | "error" | "unavailable";

export function mountYou(root: HTMLElement, deps: YouDeps, opts: { share?: boolean } = {}): YouHandle {
  root.innerHTML = `
    <div class="you">
      <div class="you-view you-list"></div>
      <div class="you-view you-hike" hidden></div>
      <div class="you-view you-settings" hidden></div>
      <div class="you-view you-summary" hidden></div>
      <div class="you-view you-stamps" hidden></div>
    </div>
    <div class="you-full" hidden>
      <div class="you-full-bar">
        <button type="button" class="you-text-button you-full-back">${YOU_ICONS.back}You</button>
        <h2>Every hike</h2>
      </div>
      <div class="you-full-map"></div>
    </div>
    <div class="you-snack" role="status" hidden><span class="you-snack-text"></span><button type="button" hidden></button></div>`;
  const listEl = root.querySelector<HTMLElement>(".you-list")!;
  const hikeEl = root.querySelector<HTMLElement>(".you-hike")!;
  const settingsEl = root.querySelector<HTMLElement>(".you-settings")!;
  const fullEl = root.querySelector<HTMLElement>(".you-full")!;
  const snackEl = root.querySelector<HTMLElement>(".you-snack")!;
  const summaryEl = root.querySelector<HTMLElement>(".you-summary")!;
  const stampsEl = root.querySelector<HTMLElement>(".you-stamps")!;

  let phase: Phase = deps.available ? "loading" : "unavailable";
  let errorText = "";
  let hikes: Hike[] = [];
  let period: Period = "all";
  try {
    const saved = localStorage.getItem(PERIOD_KEY) as Period | null;
    if (saved && PERIODS.some((p) => p.id === saved)) period = saved;
  } catch {
    /* default period */
  }
  let sampler: TerrainSampler | null = null;
  let visible = false;
  let started = false;
  let computing: Promise<void> = Promise.resolve();
  let previewMap: YouMap | null = null;
  let fullMap: YouMap | null = null;
  let page: HikePage | null = null;
  let snackTimer = 0;
  let loaded: Promise<void> | null = null;
  // Phase 4: the pack's park outlines, what every hike has reached, and your stamps.
  let parks: ParkIndex | null = null;
  let parksRead: Promise<ParkIndex | null> | null = null;
  let ms: Milestones | null = null;
  let stamps: Stamp[] = [];
  let summary: SummaryView | null = null;
  let unfitList: (() => void) | null = null;
  let unfitStamps: (() => void) | null = null;

  // ---- loading ---------------------------------------------------------------------------

  const archivesNow = () => deps.archives();

  const makeSampler = async () => {
    const a = await archivesNow();
    if (a && !sampler) sampler = new TerrainSampler(a.terrain, 12, 24);
    return sampler;
  };

  /** The park file, read once it is in the pack; asked again while it is not. */
  const parkIndex = async (): Promise<ParkIndex | null> => {
    if (parks) return parks;
    parksRead ??= (async () => {
      try {
        const blob = await deps.file("parks");
        if (!blob) return null;
        const t0 = performance.now();
        const index = ParkIndex.parse(await blob.text());
        log("PARKS", { parks: index.size, ms: Math.round(performance.now() - t0), sig: index.sig });
        return index;
      } catch (err) {
        log("PARKS_ERROR", { error: String(err) });
        return null;
      }
    })();
    parks = await parksRead;
    if (!parks) parksRead = null;
    return parks;
  };

  async function load(): Promise<void> {
    if (!deps.available) {
      phase = "unavailable";
      renderList();
      return;
    }
    try {
      const { tracks } = await deps.library.listTracks();
      const known = new Map(hikes.map((h) => [h.hikeId, h]));
      hikes = tracks.map((t) => ({ ...t, facts: known.get(t.hikeId)?.facts ?? null }));
      phase = hikes.length ? "ready" : "empty";
    } catch (err) {
      phase = "error";
      errorText = (err as Error)?.message ?? String(err);
      log("LIST_ERROR", { error: errorText });
    }
    // Redrawing the list measures it half built, which would pull the scroll place up.
    const top = root.scrollTop;
    renderList();
    if (!listEl.hidden) root.scrollTop = top;
    computing = computeAll();
    await computing;
  }

  /**
   * The list was read once, on the tab's first showing, so a hike recorded on the Record tab or a
   * track changed elsewhere stayed out of it until a restart (found on the phone, 2026-11-29).
   * Each later showing reads the track list again and reloads only when something changed.
   */
  async function reloadIfChanged(): Promise<void> {
    if (!deps.available || phase === "loading") return;
    const sig = (list: TrackSummary[]) =>
      list.map((t) => [t.hikeId, t.title, t.notes, t.trimStart, t.trimEnd, t.fixes, t.bytes, t.recording].join(":")).join("|");
    try {
      const { tracks } = await deps.library.listTracks();
      if (sig(tracks) !== sig(hikes)) await load();
    } catch {
      /* the list stays as it was; load() reports a real read error the next time it runs */
    }
  }

  /** Facts for every hike, newest first, one at a time; the list fills in as they come. */
  async function computeAll(): Promise<void> {
    const s = await makeSampler();
    const p = await parkIndex();
    for (const h of hikes) {
      try {
        const t0 = performance.now();
        h.facts = await hikeFacts(h, deps, s, p);
        // Without a typed title the recording is called after the hike it did.
        if (!h.title?.trim()) await rememberMatch(h, async () => (await trackStats(h, deps, null)).stats.series, (k) => deps.file(k)).catch((err) => log("MATCH_ERROR", { error: String(err) }));
        log("FACTS", { hikeId: h.hikeId, ms: Math.round(performance.now() - t0), distanceM: Math.round(h.facts.distanceM), fixes: h.facts.fixes, terrain: !!s });
      } catch (err) {
        log("FACTS_ERROR", { hikeId: h.hikeId, error: String(err) });
      }
      renderRows();
      renderTotals();
      renderAchieve();
    }
    renderAchieve();
    renderStampsPage();
    if (summary && summary.hikeId && hikes.some((h) => h.hikeId === summary!.hikeId && h.facts)) refreshSummary();
    updatePreview();
    root.dataset.ready = "true";
  }

  // ---- the list --------------------------------------------------------------------------

  function renderList() {
    root.dataset.ready = "false";
    root.dataset.phase = phase;
    if (phase === "loading") {
      listEl.innerHTML = `<div class="you-head"><h1 class="screen-title">You</h1></div>
        <div class="skeleton" aria-busy="true" aria-label="Loading your hikes"><span></span><span></span><span></span></div>`;
      return;
    }
    if (phase === "unavailable") {
      listEl.innerHTML = `<div class="you-head"><h1 class="screen-title">You</h1></div>
        <div class="you-state"><h2>Your hikes are on the phone</h2>
        <p>Open CalTrails on the phone to see the hikes you recorded and imported.</p></div>`;
      root.dataset.ready = "true";
      return;
    }
    const head = `<div class="you-head"><h1 class="screen-title">You</h1><span class="you-head-actions">
      <button type="button" class="you-icon-button you-tonal you-open-settings" aria-label="Settings">${YOU_ICONS.settings}</button></span></div>`;
    if (phase === "error") {
      listEl.innerHTML = `${head}<div class="you-state"><h2>Hikes could not be read</h2>
        <p>The files on the phone did not open. Try again, and restart the app if it keeps happening.</p>
        <div class="you-state-actions"><button type="button" class="button button-primary you-retry">Try again</button></div></div>`;
      listEl.querySelector(".you-retry")!.addEventListener("click", () => {
        phase = "loading";
        renderList();
        void load();
      });
      bindImport();
      root.dataset.ready = "true";
      return;
    }
    if (phase === "empty") {
      listEl.innerHTML = `${head}<div class="you-state"><h2>No hikes yet</h2>
        <p>Record a hike, and it shows up here with its map, numbers and elevation.</p>
        <div class="you-state-actions"><button type="button" class="button button-primary you-go-record">Record a hike</button></div></div>
        <div class="you-achieve"></div>`;
      listEl.querySelector(".you-go-record")!.addEventListener("click", () => deps.showTab("record"));
      bindImport();
      renderAchieve();
      root.dataset.ready = "true";
      return;
    }
    listEl.innerHTML = `${head}
      <div class="you-periods" role="group" aria-label="Totals for">${PERIODS.map(
        (p) => `<button type="button" data-period="${p.id}" aria-pressed="${p.id === period}">${p.label}</button>`,
      ).join("")}</div>
      <dl class="you-totals"></dl>
      <div class="you-weeks-slot"></div>
      <div class="you-achieve"></div>
      <section class="you-section">
        <div class="you-section-head"><h2>Every hike</h2>
          <button type="button" class="you-text-button you-open-map">${YOU_ICONS.map}Open map</button></div>
        <button type="button" class="you-preview" aria-label="Open the map of every hike"><div class="you-preview-map"></div></button>
      </section>
      <div class="you-months"></div>`;
    bindImport();
    for (const b of listEl.querySelectorAll<HTMLButtonElement>(".you-periods button"))
      b.addEventListener("click", () => {
        period = b.dataset.period as Period;
        try {
          localStorage.setItem(PERIOD_KEY, period);
        } catch {
          /* not critical */
        }
        for (const o of listEl.querySelectorAll<HTMLButtonElement>(".you-periods button")) o.setAttribute("aria-pressed", String(o === b));
        renderTotals();
      });
    listEl.querySelector(".you-open-map")!.addEventListener("click", openFull);
    listEl.querySelector(".you-preview")!.addEventListener("click", openFull);
    previewMap?.remove();
    previewMap = null;
    renderTotals();
    renderAchieve();
    renderRows();
    updatePreview();
  }

  function bindImport() {
    listEl.querySelector(".you-open-settings")?.addEventListener("click", openSettings);
  }

  // ---- settings --------------------------------------------------------------------------

  function openSettings() {
    closeHike();
    closeSummary(false);
    closeStamps(false);
    if (!listEl.hidden) listScroll = root.scrollTop;
    listEl.hidden = true;
    settingsEl.hidden = false;
    root.scrollTop = 0;
    renderSettings(settingsEl, deps.library, { back: closeSettings, snack });
  }

  function closeSettings() {
    settingsEl.hidden = true;
    settingsEl.innerHTML = "";
    listEl.hidden = false;
    root.scrollTop = listScroll;
    void updatePreview();
  }

  function renderTotals() {
    const el = listEl.querySelector(".you-totals");
    if (!el) return;
    const t = totals(hikes, period);
    el.innerHTML = `
      <div><dt>Hikes</dt><dd data-v="hikes">${t.hikes}</dd></div>
      <div><dt>Distance</dt><dd data-v="distance">${num(distanceParts(t.distanceM))}</dd></div>
      <div><dt>Moving time</dt><dd data-v="moving">${dur(t.movingS)}</dd></div>
      <div><dt>Climb</dt><dd data-v="climb">${num(elevationParts(t.climbM))}</dd></div>`;
    const slot = listEl.querySelector(".you-weeks-slot");
    if (slot) slot.innerHTML = weeklyBarsHtml(weeklyDistance(hikes), getUnits());
  }

  // ---- milestones and park stamps (Phase 4) ------------------------------------------------

  const lookup: HikeLookup = (id) => {
    const h = hikes.find((x) => x.hikeId === id);
    return h ? { title: titleOf(h), startedAt: h.facts?.startedAt ?? h.startedAt } : null;
  };

  /** Every hike in the library as the milestones count it; one still recording waits until saved. */
  const achieveInput = (): HikeInput[] =>
    hikes
      .filter((h) => !h.recording)
      .map((h) => ({
        hikeId: h.hikeId,
        startedAt: h.facts?.startedAt ?? h.startedAt,
        // A hike whose facts are not read yet counts as a hike, never as a record (milestones.ts
        // skips a value that is not a number), so no record reads "up from 0".
        distanceM: h.facts?.distanceM ?? Number.NaN,
        climbM: h.facts?.climbM ?? Number.NaN,
        highPointM: h.facts?.highPointM ?? null,
        parks: h.facts?.parks?.hits.map((x) => x.id) ?? [],
      }));

  function computeAchieve(): Milestones {
    ms = milestones(achieveInput(), getUnits());
    stamps = collectStamps(
      hikes.filter((h) => !h.recording && h.facts).map((h) => ({ hikeId: h.hikeId, startedAt: h.facts!.startedAt, parks: h.facts!.parks?.hits ?? [] })),
    );
    return ms;
  }

  function renderAchieve() {
    const el = listEl.querySelector<HTMLElement>(".you-achieve");
    if (!el) return;
    const now = computeAchieve();
    el.innerHTML = milestonesHtml(now, lookup) + (phase === "ready" ? stampStripHtml(stamps, parks) : "");
    for (const b of el.querySelectorAll<HTMLButtonElement>(".you-record")) b.addEventListener("click", () => void openHike(b.dataset.hike!));
    for (const b of el.querySelectorAll<HTMLButtonElement>(".you-open-stamps, .you-open-stamps-2")) b.addEventListener("click", openStamps);
    unfitList?.();
    unfitList = keepFitted(el);
  }

  function openStamps() {
    closeHike(false);
    closeSummary(false);
    if (!listEl.hidden) listScroll = root.scrollTop;
    listEl.hidden = true;
    stampsEl.hidden = false;
    root.scrollTop = 0;
    renderStampsPage();
  }

  function renderStampsPage() {
    if (stampsEl.hidden) return;
    const open = new Set([...stampsEl.querySelectorAll<HTMLElement>('.you-stamp-row[aria-expanded="true"]')].map((b) => b.closest<HTMLElement>(".you-stamp-item")!.dataset.park));
    stampsEl.innerHTML = stampsPageHtml(stamps, parks, lookup, YOU_ICONS.back);
    stampsEl.querySelector(".you-back")!.addEventListener("click", () => closeStamps());
    for (const row of stampsEl.querySelectorAll<HTMLButtonElement>(".you-stamp-row")) {
      const list = row.nextElementSibling as HTMLElement;
      const toggle = (on: boolean) => {
        row.setAttribute("aria-expanded", String(on));
        list.hidden = !on;
        if (on) fitAll(list);
      };
      row.addEventListener("click", () => toggle(row.getAttribute("aria-expanded") !== "true"));
      if (open.has(row.closest<HTMLElement>(".you-stamp-item")!.dataset.park)) toggle(true);
    }
    for (const b of stampsEl.querySelectorAll<HTMLButtonElement>(".you-stamp-hike")) b.addEventListener("click", () => void openHike(b.dataset.hike!));
    unfitStamps?.();
    unfitStamps = keepFitted(stampsEl);
  }

  function closeStamps(showList = true) {
    unfitStamps?.();
    unfitStamps = null;
    stampsEl.hidden = true;
    stampsEl.innerHTML = "";
    if (showList) {
      listEl.hidden = false;
      root.scrollTop = listScroll;
      void updatePreview();
    }
  }

  // ---- the hike summary (Phase 4) ----------------------------------------------------------

  let summaryDone: Promise<void> = Promise.resolve();

  function openSummary(hikeId: string): Promise<void> {
    summaryDone = (async () => {
      closeHike(false);
      closeStamps(false);
      settingsEl.hidden = true;
      settingsEl.innerHTML = "";
      summary?.close();
      summary = null;
      listEl.hidden = true;
      summaryEl.hidden = false;
      summaryEl.dataset.ready = "false";
      summaryEl.innerHTML = `<div class="skeleton" aria-busy="true" aria-label="Loading the hike"><span></span><span></span><span></span></div>`;
      root.scrollTop = 0;
      if (!started) {
        started = true;
        loaded = load();
      }
      await loaded;
      if (!hikes.some((h) => h.hikeId === hikeId)) {
        loaded = load();
        await loaded;
      }
      await computing;
      const h = hikes.find((x) => x.hikeId === hikeId);
      if (summaryEl.hidden) return;
      if (!h) {
        closeSummary();
        return;
      }
      summary = new SummaryView(summaryEl, h, archivesNow, {
        details: (id) => {
          closeSummary(false);
          void openHike(id);
        },
        done: () => closeSummary(),
        failed: (text) => snack(text),
      });
      refreshSummary();
      log("SUMMARY", { hikeId, earned: summarize(ms?.earned.get(hikeId)) });
    })();
    return summaryDone;
  }

  function refreshSummary() {
    if (!summary) return;
    const h = hikes.find((x) => x.hikeId === summary!.hikeId);
    if (h) summary.render(h, computeAchieve(), parks);
  }

  function closeSummary(showList = true) {
    summary?.close();
    summary = null;
    summaryEl.hidden = true;
    summaryEl.innerHTML = "";
    if (showList) {
      listEl.hidden = false;
      root.scrollTop = 0;
      void updatePreview();
    }
  }

  function renderRows() {
    const el = listEl.querySelector(".you-months");
    if (!el) return;
    const groups = new Map<string, Hike[]>();
    const rowDigits = distanceDigits(hikes.flatMap((x) => (x.facts ? [x.facts.distanceM] : [])));
    // A hike that never left the spot (under the stop sheet's 50 m) stays saved but out of the list.
    for (const h of hikes.filter((x) => x.recording || !x.facts || x.facts.distanceM >= SHORT_HIKE_M)) {
      const key = monthOf(h.startedAt);
      groups.set(key, [...(groups.get(key) ?? []), h]);
    }
    el.innerHTML = [...groups.entries()]
      .map(
        ([month, list]) => `<section class="you-section"><h2>${esc(month)}</h2><ul class="you-rows">${list
          .map((h) => {
            const f = h.facts;
            const stats = h.recording
              ? `<span class="you-live">Recording now</span>`
              : f
                ? `<span>${esc(joinParts(distanceParts(f.distanceM, undefined, { digits: rowDigits })))}</span><span>${esc(formatDuration(f.movingS))}</span><span>${esc(joinParts(elevationParts(f.climbM)))}</span>`
                : `<span>&nbsp;</span>`;
            return `<li><button type="button" class="you-row" data-hike="${esc(h.hikeId)}">
              <span class="you-tile">${sketchSvg(f ? [f.line] : [], 64, 7, `Route of ${titleOf(h)}`)}</span>
              <span class="you-row-text"><span class="you-row-title">${esc(titleOf(h))}</span>
              <span class="you-row-when">${esc(h.activity ? `${ACTIVITY_LABEL[h.activity]} on ${shortWhen(h.startedAt)}` : shortWhen(h.startedAt))}</span>
              <span class="you-row-stats">${stats}</span></span></button></li>`;
          })
          .join("")}</ul></section>`,
      )
      .join("");
    for (const b of el.querySelectorAll<HTMLButtonElement>(".you-row"))
      b.addEventListener("click", () => {
        const h = hikes.find((x) => x.hikeId === b.dataset.hike);
        if (h?.recording) deps.showTab("record");
        else if (h) void openHike(h.hikeId);
      });
  }

  const linesOf = () => hikes.filter((h) => h.facts && h.facts.line.length > 1).map((h) => ({ id: h.hikeId, coords: h.facts!.line }));

  async function updatePreview() {
    const box = listEl.querySelector<HTMLElement>(".you-preview-map");
    if (!box) return;
    const lines = linesOf();
    // No GL map behind a hidden list: it would hold a context and never draw.
    const a = visible && !listEl.hidden ? await archivesNow() : null;
    if (!a) {
      box.innerHTML = sketchSvg(lines.map((l) => l.coords), 320, 24, "Every hike drawn together");
      return;
    }
    if (!previewMap) {
      box.innerHTML = "";
      previewMap = createYouMap(box, a, { interactive: false });
    }
    previewMap.setLines(lines, { padding: 24 });
  }

  function openFull() {
    fullEl.hidden = false;
    void (async () => {
      const a = await archivesNow();
      const box = fullEl.querySelector<HTMLElement>(".you-full-map")!;
      if (!a) {
        box.innerHTML = sketchSvg(linesOf().map((l) => l.coords), 360, 24, "Every hike drawn together");
        return;
      }
      box.innerHTML = "<div></div>";
      fullMap = createYouMap(box.firstElementChild as HTMLElement, a, {
        interactive: true,
        onPick: (id) => {
          closeFull();
          void openHike(id);
        },
      });
      fullMap.setLines(linesOf(), { padding: 48 });
    })();
  }

  function closeFull() {
    fullEl.hidden = true;
    fullMap?.remove();
    fullMap = null;
  }
  fullEl.querySelector(".you-full-back")!.addEventListener("click", closeFull);

  // ---- hardware back (design plan B1) ------------------------------------------------------
  // Any view other than the list (a hike, stamps, settings, the summary, the full map) holds one
  // history entry, so Android's back steps out of it like its own back button instead of leaving
  // the app. Views switch among themselves without touching history; the entry goes when the
  // list shows again. Entries pushed above it (a sheet, a trail page, Lists) are left alone.
  const backToken = Math.random().toString(36).slice(2, 10);
  let backHeld = false;
  let backPending = false;
  const onSub = () => visible && (listEl.hidden || !fullEl.hidden);
  // Seen from You, a trail or Lists entry underneath means You's own entry was the one popped.
  const foreign = (s: Record<string, unknown> | null) => !!(s && (s.sheet || (!visible && (s.trail || s.lists))));
  function syncBack() {
    if (backPending) return;
    if (onSub() && !backHeld) {
      history.pushState({ you: backToken }, "");
      backHeld = true;
    } else if (!onSub() && backHeld) {
      backHeld = false;
      if (history.state?.you === backToken) {
        backPending = true;
        history.back();
      }
    }
  }
  /** What the page's own back button does for the view on screen. */
  function stepBack() {
    if (!fullEl.hidden) return closeFull();
    if (!hikeEl.hidden) return closeHike();
    if (!stampsEl.hidden) return closeStamps();
    if (!summaryEl.hidden) return closeSummary();
    if (!settingsEl.hidden) return closeSettings();
  }
  window.addEventListener("popstate", () => {
    const s = history.state as Record<string, unknown> | null;
    if (backPending) {
      backPending = false;
      syncBack();
      return;
    }
    if (!backHeld || s?.you === backToken || foreign(s)) return;
    backHeld = false;
    stepBack();
    syncBack();
  });
  const backWatch = new MutationObserver(() => queueMicrotask(syncBack));
  for (const el of [listEl, fullEl]) backWatch.observe(el, { attributes: true, attributeFilter: ["hidden"] });

  // ---- snack -----------------------------------------------------------------------------

  function snack(text: string, action?: { label: string; run: () => void }) {
    clearTimeout(snackTimer);
    snackEl.querySelector(".you-snack-text")!.textContent = text;
    const b = snackEl.querySelector("button")!;
    b.hidden = !action;
    b.textContent = action?.label ?? "";
    b.onclick = action
      ? () => {
          snackEl.hidden = true;
          action.run();
        }
      : null;
    snackEl.hidden = false;
    snackTimer = window.setTimeout(() => (snackEl.hidden = true), action ? 10_000 : 5_000);
  }

  // ---- a hike ----------------------------------------------------------------------------

  /** Where a hike page goes back to: the stamps page it was opened from, or the list. */
  let hikeFrom: "list" | "stamps" = "list";

  async function openHike(hikeId: string) {
    // The same page drawn again (after Save or Trim) keeps its place and where Back goes.
    const reopen = !hikeEl.hidden && page?.hikeId === hikeId;
    page?.close();
    const h = hikes.find((x) => x.hikeId === hikeId);
    if (!h) return;
    const scrolled = root.scrollTop;
    if (!reopen) {
      hikeFrom = stampsEl.hidden ? "list" : "stamps";
      if (hikeFrom === "stamps") stampsScroll = scrolled;
      else listScroll = listEl.hidden ? 0 : scrolled;
    }
    closeSummary(false);
    stampsEl.hidden = true;
    // Held at its old height while it loads, so the scroll place is not clamped away.
    hikeEl.style.minHeight = reopen ? `${hikeEl.offsetHeight}px` : "";
    listEl.hidden = true;
    hikeEl.hidden = false;
    root.scrollTop = reopen ? scrolled : 0;
    const next = (page = new HikePage(hikeEl, h, deps, await makeSampler(), {
      back: () => closeHike(),
      changed: async (next) => {
        forgetCache(hikeId);
        const i = hikes.findIndex((x) => x.hikeId === hikeId);
        if (i >= 0) hikes[i] = { ...hikes[i], ...next, facts: null };
        await load();
        if (page?.hikeId === hikeId) void openHike(hikeId);
      },
      deleted: async () => {
        closeHike();
        forgetCache(hikeId);
        forgetOwnPhotos();
        // A deleted track no longer counts as done; Undo puts its Completed entries back as they were.
        let removed: CompletedHike[] = [];
        try {
          await updateUserData(deps.library, (data) => {
            const all = data.completed ?? [];
            removed = all.filter((c) => c.trackId === hikeId);
            data.completed = all.filter((c) => c.trackId !== hikeId);
            return removed.length > 0;
          });
        } catch (err) {
          log("COMPLETED_ERROR", { error: String(err) });
        }
        // The snack's Undo stays 10 s; the public link comes down when it has gone.
        const relink = await unshareHike(deps.library, hikeId, 10_500);
        await load();
        snack(relink ? "Hike and link deleted" : "Hike deleted", {
          label: "Undo",
          run: async () => {
            try {
              await deps.library.restoreTrack({ hikeId });
              await relink?.();
              if (removed.length)
                await updateUserData(deps.library, (data) => {
                  const all = data.completed ?? [];
                  const back = removed.filter((r) => !all.some((c) => c.trackId === r.trackId && currentId(c.hikeId) === currentId(r.hikeId)));
                  data.completed = [...all, ...back];
                  return back.length > 0;
                });
              forgetOwnPhotos();
              await load();
              snack("Hike restored");
            } catch (err) {
              snack("The hike could not be restored");
              log("RESTORE_ERROR", { error: String(err) });
            }
          },
        });
      },
      snack,
      share: opts.share ? () => void openShare(hikeId) : undefined,
    }));
    await next.ready;
    if (!reopen) return;
    await next.settled();
    if (page === next) hikeEl.style.minHeight = "";
  }

  let stampsScroll = 0;
  let listScroll = 0;

  function closeHike(showBehind = true) {
    page?.close();
    page = null;
    hikeEl.hidden = true;
    hikeEl.innerHTML = "";
    hikeEl.style.minHeight = "";
    if (!showBehind) return;
    if (hikeFrom === "stamps" && stampsEl.innerHTML) {
      hikeFrom = "list";
      stampsEl.hidden = false;
      root.scrollTop = stampsScroll;
      return;
    }
    listEl.hidden = false;
    root.scrollTop = listScroll;
    void updatePreview();
  }

  // ---- share (Phase 4, lane S) -------------------------------------------------------------

  /** The "You did" match for a track, as the hike page finds it. */
  const matchFor = async (s: TrackStats): Promise<RecapMatch | null> => {
    if (!s.bounds) return null;
    const [search, geometry] = await Promise.all([deps.file("search"), deps.file("geometry")]);
    if (!search || !geometry) return null;
    const m = matchTrack(s.series, await hikesNear(search, geometry, s.bounds));
    return m && { id: m.id, name: m.name, park: m.park };
  };

  /** The share sheet for a hike, over its page when that is open, else over the summary or list. */
  function openShare(hikeId: string) {
    const h = hikes.find((x) => x.hikeId === hikeId);
    if (!h || h.recording) return null;
    const onPage = page?.hikeId === hikeId ? page : null;
    return openShareSheet({
      hike: h,
      title: titleOf(h),
      store: deps.library,
      units: getUnits,
      async load() {
        const drawn = onPage ? await onPage.shareData() : null;
        const stats = drawn?.stats ?? (await trackStats(h, deps, await makeSampler())).stats;
        let marks: Mark[] = [];
        try {
          marks = (await deps.library.readMarks({ hikeId })).marks;
        } catch {
          /* a track without marks */
        }
        const match = drawn ? drawn.match : await matchFor(stats).catch(() => null);
        return { stats, marks, match };
      },
      async archives() {
        const a = await archivesNow();
        return a && { base: a.base, terrain: a.terrain };
      },
      trim() {
        if (onPage && page === onPage) return onPage.trimSheet();
        void openHike(hikeId).then(() => page?.hikeId === hikeId && page.trimSheet());
      },
    });
  }
  if (opts.share) {
    setShareAction((id) => void openShare(id));
    // A hike deleted offline, or just before the app closed, still has its link up.
    void flushPendingDeletes(deps.library);
    window.addEventListener("online", () => void flushPendingDeletes(deps.library));
  }

  // ---- lifecycle -------------------------------------------------------------------------

  onUnitsChange(() => {
    renderTotals();
    renderRows();
    renderAchieve();
    renderStampsPage();
    refreshSummary();
    page?.render();
  });
  deps.whenArchives(() => {
    if (!started) return;
    // Terrain is here now: climb and high point can be corrected, and maps drawn.
    void (async () => {
      await computing;
      computing = computeAll();
    })();
  });

  renderList();

  // Hooks for the phone gate (native/phone-gate-2.13.mjs), reached over CDP.
  (window as unknown as { __sbYou: unknown }).__sbYou = {
    state: () => ({
      phase,
      view: page ? "hike" : !summaryEl.hidden ? "summary" : !stampsEl.hidden ? "stamps" : settingsEl.hidden ? "list" : "settings",
      hikes: hikes.map((h) => ({ hikeId: h.hikeId, title: titleOf(h), source: h.source, facts: h.facts && { ...h.facts, line: h.facts.line.length } })),
    }),
    open: (hikeId: string) => openHike(hikeId),
    settings: () => openSettings(),
    back: () => closeHike(),
    // Phase 4 (app/test/gate-4-you.mjs): the summary as after Stop and save, the stamps page,
    // the list again, and the parks the page read.
    summary: (hikeId: string) => openSummary(hikeId),
    saved: (hikeId: string) => handle.saved(hikeId, () => deps.showTab("you")),
    stamps: () => openStamps(),
    list: () => {
      closeHike(false);
      closeSummary(false);
      closeStamps();
    },
    parks: () => (parks ? { sig: parks.sig, size: parks.size } : null),
    share: (fn: ShareAction | null) => setShareAction(fn),
    // Lane S (app/test/gate-4-share.mjs, phone-gate-4.mjs): the share sheet for a hike.
    openShare: (hikeId: string) => Boolean(openShare(hikeId)),
    idle: async () => {
      await computing;
      await page?.ready;
      await summaryDone;
    },
  };

  const handle: YouHandle = {
    show() {
      visible = true;
      syncBack();
      if (!started) {
        started = true;
        loaded = load();
      } else {
        previewMap?.map.resize();
        void updatePreview();
        void reloadIfChanged();
      }
    },
    hide() {
      visible = false;
      closeFull();
      syncBack();
    },
    async saved(hikeId, show) {
      if (!deps.available) return;
      let track: TrackSummary | undefined;
      try {
        track = (await deps.library.listTracks()).tracks.find((t) => t.hikeId === hikeId);
      } catch (err) {
        log("SUMMARY_ERROR", { hikeId, error: String(err) });
        return;
      }
      // Only a hike just recorded opens its summary: never an import or a debug replay.
      if (!track || track.recording || track.source === "import" || track.replay) {
        log("SUMMARY_SKIP", { hikeId, found: !!track, source: track?.source ?? null, replay: !!track?.replay });
        return;
      }
      show();
      await openSummary(hikeId);
    },
    share(hikeId) {
      if (opts.share) openShare(hikeId);
    },
  };
  return handle;
}

/** A hike's earnings for the log, as plain counts. */
function summarize(e: { milestones: unknown[]; records: unknown[]; stamps: unknown[] } | undefined) {
  return e ? { milestones: e.milestones.length, records: e.records.length, stamps: e.stamps.length } : null;
}

/** The activity and the route followed, under a hike's date; nothing for a hike without either. */
function hikeMeta(h: TrackSummary): string {
  const act = h.activity ? ACTIVITY_LABEL[h.activity] : null;
  const route = h.route ? (h.route.kind === "wayback" ? "back along your own track" : `following ${h.route.name}`) : null;
  if (!act && !route) return "";
  const text = act && route ? `${act}, ${route}` : act ?? `${route![0].toUpperCase()}${route!.slice(1)}`;
  return `<p class="you-meta fit-line" data-min="12">${esc(text)}</p>`;
}

// ---- the hike page -------------------------------------------------------------------------

type PageEvents = {
  back(): void;
  changed(next: Partial<TrackSummary>): Promise<void>;
  deleted(): Promise<void>;
  snack(text: string, action?: { label: string; run: () => void }): void;
  /** Share (lane S): a full-width button above the others, only when the app shares. */
  share?: () => void;
};

class HikePage {
  readonly ready: Promise<void>;
  private matched: Promise<void> = Promise.resolve();
  private fixes: TrackFix[] = [];
  private stats: TrackStats | null = null;
  private map: YouMap | null = null;
  private profile: Profile | null = null;
  private match: Match | null = null;
  private closed = false;
  private closeSheet: (() => void) | null = null;
  private deleting = false;
  private unfitPhotos: (() => void) | null = null;

  constructor(
    private el: HTMLElement,
    private hike: Hike,
    private deps: YouDeps,
    private sampler: TerrainSampler | null,
    private on: PageEvents,
  ) {
    this.el.innerHTML = `<div class="you-bar"><button type="button" class="you-text-button you-back">${YOU_ICONS.back}You</button></div>
      <h1 class="you-title">${esc(titleOf(hike))}</h1><p class="you-when">${esc(longWhen(hike.startedAt))}</p>
      <div class="skeleton" aria-busy="true" aria-label="Loading the hike"><span></span><span></span></div>`;
    this.el.querySelector(".you-back")!.addEventListener("click", () => this.on.back());
    this.ready = this.load();
  }

  private async load() {
    try {
      const { fixes, stats } = await trackStats(this.hike, this.deps, this.sampler);
      if (this.closed) return;
      this.fixes = fixes;
      this.stats = stats;
      this.render();
      this.matched = this.findMatch();
    } catch (err) {
      this.el.querySelector(".skeleton")?.remove();
      this.el.insertAdjacentHTML("beforeend", `<div class="you-state"><p>This hike could not be read from the phone.</p></div>`);
      log("HIKE_ERROR", { hikeId: this.hike.hikeId, error: String(err) });
    }
  }

  render() {
    const s = this.stats;
    if (!s || this.closed) return;
    this.profile?.destroy();
    this.map?.remove();
    this.map = null;
    const h = this.hike;
    const units = getUnits();
    const pace = paceParts(s.paceSPerM);
    const splits = splitsFor(s, units);
    const unknown = `<span class="you-unknown">Unknown</span>`;
    this.el.innerHTML = `
      <div class="you-bar"><button type="button" class="you-text-button you-back">${YOU_ICONS.back}You</button>${s.series.length > 1 ? CARD_BUTTON : ""}</div>
      <h1 class="you-title">${esc(titleOf(h))}</h1>
      <p class="you-when">${esc(longWhen(s.firstT ?? h.startedAt))}</p>
      ${hikeMeta(h)}
      <div class="you-hike-map"></div>
      <dl class="you-stats" data-hike="${esc(h.hikeId)}" data-distance-m="${s.distanceM.toFixed(1)}" data-distance-all-m="${s.distanceAllM.toFixed(1)}"
        data-fixes="${s.fixes}" data-moving-s="${Math.round(s.movingS)}" data-climb-m="${s.climbM.toFixed(1)}" data-source="${s.elevationSource}">
        <div><dt>Distance</dt><dd data-key-figure>${num(distanceParts(s.distanceM))}</dd></div>
        <div><dt>Moving time</dt><dd>${dur(s.movingS)}</dd></div>
        <div><dt>Total time</dt><dd>${dur(s.totalS)}</dd></div>
        <div><dt>Pace</dt><dd>${pace ? num(pace) : unknown}</dd></div>
        <div><dt>Climb</dt><dd>${num(elevationParts(s.climbM))}</dd></div>
        <div><dt>High point</dt><dd>${s.highPointM == null ? unknown : num(elevationParts(s.highPointM))}</dd></div>
      </dl>
      <div class="you-did-slot"></div>
      <section class="you-section you-profile-section"><h2>Elevation</h2><div class="you-profile"></div><div class="you-recap-photos"></div></section>
      ${
        splits.length
          ? `<section class="you-section"><h2>Splits</h2><table class="you-splits"><thead><tr><th scope="col">${units === "imperial" ? "Mile" : "Km"}</th><th scope="col">Pace</th><th scope="col">Time</th><th scope="col">Climb</th></tr></thead><tbody>${splits
              .map(
                (sp) =>
                  `<tr><td>${sp.partial ? esc(distanceParts(sp.distanceM, units).value) : sp.index}</td>${paceBar(sp, splits, units)}<td>${esc(formatDuration(sp.movingS, "clock"))}</td><td>${esc(joinParts(elevationParts(sp.climbM, units)))}</td></tr>`,
              )
              .join("")}</tbody></table></section>`
          : ""
      }
      ${h.notes ? `<section class="you-section you-notes"><h2>Notes</h2><p>${esc(h.notes)}</p></section>` : ""}
      <div class="you-actions">
        ${this.on.share ? `<button type="button" class="you-button you-tonal you-share">${YOU_ICONS.shareLink}Share link</button>` : ""}
        <button type="button" class="you-button you-tonal you-edit">${YOU_ICONS.edit}Edit details</button>
        <button type="button" class="you-button you-tonal you-trim">${YOU_ICONS.trim}Trim</button>
        <button type="button" class="you-button you-tonal you-danger you-delete">${YOU_ICONS.delete}Delete</button>
      </div>`;
    this.el.querySelector(".you-back")!.addEventListener("click", () => this.on.back());
    this.el.querySelector(".you-edit")!.addEventListener("click", () => this.editSheet());
    this.el.querySelector(".you-trim")!.addEventListener("click", () => this.trimSheet());
    this.el.querySelector(".you-delete")!.addEventListener("click", () => void this.remove());
    this.el.querySelector(".you-share")?.addEventListener("click", () => this.on.share?.());
    this.el.querySelector(".you-card-share")?.addEventListener("click", () => void this.shareImage());
    this.renderMatch();
    void this.renderPhotos();
    void this.drawMap();
    const host = this.el.querySelector<HTMLElement>(".you-profile")!;
    this.profile = mountProfile(host, s.series, (p) => this.map?.setDot(p ? [p.lon, p.lat] : null));
    this.el.querySelector<HTMLElement>(".you-profile-section")!.hidden = host.hidden;
  }

  /** The picture card: the track inside its trim, and the numbers on this page. */
  private async shareImage() {
    const s = this.stats;
    if (!s) return;
    await this.matched;
    try {
      const facts = { ...factsFrom(this.hike, s), parks: this.hike.facts?.parks };
      await shareCard(cardOf(this.hike, [s.series.map((p) => [p.lon, p.lat] as [number, number])], facts));
    } catch (err) {
      log("CARD_ERROR", { error: String(err) });
      this.on.snack("The picture was not shared. Try again.");
    }
  }

  private async drawMap() {
    const box = this.el.querySelector<HTMLElement>(".you-hike-map");
    const s = this.stats;
    if (!box || !s) return;
    const coords = s.series.map((p) => [p.lon, p.lat] as [number, number]);
    const a = await this.deps.archives();
    if (this.closed) return;
    if (!a) {
      box.innerHTML = sketchSvg([coords], 260, 28, `Route of ${titleOf(this.hike)}`);
      return;
    }
    box.innerHTML = "<div></div>";
    this.map = createYouMap(box.firstElementChild as HTMLElement, a, { interactive: true, onMark: (i) => this.showMark(i) });
    this.map.setLines([{ id: this.hike.hikeId, coords }], { ends: true, padding: 36 });
    // Waypoints and photos saved while recording (Phase 3), as pins; a tap shows one.
    try {
      this.marks = (await this.deps.library.readMarks({ hikeId: this.hike.hikeId })).marks;
    } catch {
      this.marks = [];
    }
    if (this.closed || !this.map) return;
    this.map.setMarks(this.marks);
    box.dataset.marks = String(this.marks.length);
  }

  private marks: Array<{ kind: "waypoint" | "photo"; t: number; lat: number; lon: number; name: string; file?: string }> = [];

  /** A pin's sheet: its name, when it was saved, and the photo itself. */
  private showMark(i: number) {
    const m = this.marks[i];
    if (!m) return;
    const sheet = new Sheet(m.name);
    const src = m.file ? Capacitor.convertFileSrc(`file://${m.file}`) : null;
    sheet.body.innerHTML = `${src ? `<img class="you-photo" alt="${esc(m.name)}" src="${esc(src)}">` : ""}
      <p class="you-mark-when">${m.kind === "photo" ? "Taken" : "Saved"} at ${esc(clockTime(m.t))}</p>`;
    // A waypoint dropped by a mistap comes off here once the live Undo has gone (B4).
    if (m.kind !== "waypoint") return;
    sheet.footer.innerHTML = `<button type="button" class="button button-stop you-mark-remove">Remove waypoint</button>`;
    let removing = false;
    sheet.footer.querySelector(".you-mark-remove")!.addEventListener("click", async () => {
      if (removing) return;
      removing = true;
      try {
        const r = await this.deps.library.removeWaypoint({ hikeId: this.hike.hikeId, t: m.t });
        sheet.close();
        if (!r.removed) return this.on.snack("The waypoint was not found");
        this.marks = this.marks.filter((x) => x !== m);
        this.map?.setMarks(this.marks);
        this.on.snack(`${m.name} removed`);
      } catch (err) {
        removing = false;
        this.on.snack("The waypoint was not removed. Try again.");
        log("WAYPOINT_ERROR", { error: String(err) });
      }
    });
  }

  private async findMatch() {
    const s = this.stats;
    if (!s?.bounds) return;
    try {
      const [search, geometry] = await Promise.all([this.deps.file("search"), this.deps.file("geometry")]);
      // Until the region pack carries hike lines (job 2.7), there is nothing to match against.
      if (!search || !geometry) return;
      const candidates = await hikesNear(search, geometry, s.bounds);
      this.match = matchTrack(s.series, candidates);
      if (await rememberMatch(this.hike, s.series, (k) => this.deps.file(k))) {
        const h1 = this.el.querySelector<HTMLElement>(".you-title");
        if (h1) h1.textContent = titleOf(this.hike);
      }
      log("MATCH", { hikeId: this.hike.hikeId, candidates: candidates.length, match: this.match });
      this.renderMatch();
      void this.renderPhotos();
      // A matched track fills Completed (job 2.11), once per track.
      if (this.match && !this.closed) {
        const added = await markCompletedFromTrack(this.deps.library, { hikeId: this.match.id, name: this.match.name, trackId: this.hike.hikeId, startedAt: s.firstT ?? this.hike.startedAt });
        if (added) log("COMPLETED", { hikeId: this.match.id, trackId: this.hike.hikeId });
      }
    } catch (err) {
      log("MATCH_ERROR", { error: String(err) });
    }
  }

  // Photos Commons holds near the matched hike, under the elevation profile (D.6.6): a thumbnail
  // and one credit line per picture, each row a link to its Commons page. A picture that does not
  // load removes its row.
  private async renderPhotos() {
    const slot = this.el.querySelector<HTMLElement>(".you-recap-photos");
    if (!slot || !this.match) return;
    const list = await photosForHike(await this.deps.file("photos"), this.match.id);
    if (this.closed || !list.length || !this.el.contains(slot)) return;
    slot.innerHTML = `<ul class="you-photo-rows">${list
      .map(
        (p) => `<li><a class="you-photo-row" href="${esc(p.page)}" target="_blank" rel="noopener"><img class="you-thumb" src="${esc(p.thumb)}" alt="" loading="lazy" decoding="async">${fitText("span", "you-credit", `${p.author}, ${p.license}`, 12)}</a></li>`,
      )
      .join("")}</ul>`;
    slot.dataset.count = String(list.length);
    slot.closest<HTMLElement>(".you-profile-section")!.hidden = false;
    this.unfitPhotos?.();
    this.unfitPhotos = keepFitted(slot);
    for (const img of slot.querySelectorAll<HTMLImageElement>(".you-thumb"))
      img.addEventListener("error", () => {
        img.closest("li")?.remove();
        const n = slot.querySelectorAll("li").length;
        if (n) slot.dataset.count = String(n);
        else {
          slot.replaceChildren();
          delete slot.dataset.count;
        }
      });
  }

  private renderMatch() {
    const slot = this.el.querySelector<HTMLElement>(".you-did-slot");
    if (!slot) return;
    const m = this.match;
    slot.innerHTML = m
      ? `<p class="you-did" data-match="${esc(m.id)}"><span class="you-did-text"><span class="you-did-name">You did: ${esc(m.name)}</span>${
          m.park ? `<span class="you-did-park">${esc(m.park)}</span>` : ""
        }</span></p>`
      : "";
  }

  /**
   * The edit and trim sheets, behaving as sheet.ts does: while `guard` returns true (unsaved
   * work, a save under way) the backdrop, Back and Escape leave it open, and closing puts focus
   * back on the button that opened it.
   */
  private sheet(title: string, body: string, actions: string): { el: HTMLElement; close(): void; guard: (() => boolean) | null } {
    const opener = document.activeElement as HTMLElement | null;
    const scrim = document.createElement("div");
    scrim.className = "you-scrim";
    scrim.innerHTML = `<div class="you-sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${body}<div class="you-sheet-actions">${actions}</div></div>`;
    this.el.append(scrim);
    // Android's back closes the sheet, not the hike page under it (design plan B1).
    const id = `you-${Math.random().toString(36).slice(2, 8)}`;
    let closed = false;
    const close = (fromHistory = false) => {
      if (closed) return;
      closed = true;
      leave(scrim);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
      if (!fromHistory && history.state?.sheet === id) history.back();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    const sheet = { el: scrim, close: () => close(), guard: null as (() => boolean) | null };
    this.closeSheet = sheet.close;
    // A sheet no longer on screen (the page redrew or the tab changed) guards nothing.
    const guarded = () => scrim.getClientRects().length > 0 && !!sheet.guard?.();
    const dismiss = () => {
      if (!guarded()) close();
    };
    const onPop = () => {
      if (history.state?.sheet === id) return;
      if (guarded()) history.pushState({ sheet: id }, "");
      else close(true);
    };
    history.pushState({ sheet: id }, "");
    window.addEventListener("popstate", onPop);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", (e) => e.target === scrim && dismiss());
    scrim.querySelector(".you-cancel")?.addEventListener("click", () => close());
    scrim.querySelector<HTMLElement>(".you-cancel")?.focus({ preventScroll: true });
    return sheet;
  }

  private editSheet() {
    const h = this.hike;
    const sheet = this.sheet(
      "Edit details",
      `<label class="you-field"><span>Title (optional)</span><input type="text" class="you-in-title" maxlength="200" autocapitalize="sentences" autocorrect="on" autocomplete="off" enterkeyhint="done" value="${esc(h.title ?? "")}" placeholder="${esc(titleOf({ ...h, title: null }))}"></label>
       <label class="you-field"><span>Notes (optional)</span><textarea class="you-in-notes" maxlength="10000" autocapitalize="sentences" autocorrect="on" spellcheck="true">${esc(h.notes ?? "")}</textarea></label>`,
      `<button type="button" class="you-button you-tonal you-cancel">Cancel</button><button type="button" class="button button-primary you-save">Save</button>`,
    );
    const { el, close } = sheet;
    const titleIn = el.querySelector<HTMLInputElement>(".you-in-title")!;
    const notesIn = el.querySelector<HTMLTextAreaElement>(".you-in-notes")!;
    let saving = false;
    sheet.guard = () => saving || titleIn.value !== titleIn.defaultValue || notesIn.value !== notesIn.defaultValue;
    titleIn.focus();
    const save = async () => {
      if (saving) return;
      saving = true;
      try {
        const next = await this.deps.library.setTrackInfo({ hikeId: h.hikeId, title: titleIn.value.trim() || null, notes: notesIn.value.trim() || null });
        close();
        await this.on.changed(next);
      } catch (err) {
        saving = false;
        this.on.snack(errorMessage(err, "The details could not be saved"));
      }
    };
    titleIn.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      void save();
    });
    el.querySelector(".you-save")!.addEventListener("click", () => void save());
  }

  get hikeId(): string {
    return this.hike.hikeId;
  }

  /** The page's own numbers for a share: stats inside the trim with terrain, and its match. */
  async shareData(): Promise<{ stats: TrackStats; match: RecapMatch | null } | null> {
    await this.ready;
    await this.matched;
    // Only what hike.json's `hike` holds; the matcher's shares stay on the phone.
    const m = this.match;
    return this.stats ? { stats: this.stats, match: m && { id: m.id, name: m.name, park: m.park } } : null;
  }

  /** Public for the share sheet's Trim (lane S). */
  trimSheet() {
    const h = this.hike;
    const fixes = this.fixes;
    if (fixes.length < 3) return;
    const last = fixes.length - 1;
    const indexAt = (t: number | null, fallback: number) => {
      if (t == null) return fallback;
      const i = fixes.findIndex((f) => f.t >= t);
      return i < 0 ? last : i;
    };
    let a = indexAt(h.trimStart, 0);
    let b = last;
    if (h.trimEnd != null) while (b > 0 && fixes[b].t > h.trimEnd) b--;
    const trimmed = h.trimStart != null || h.trimEnd != null;
    const sheet = this.sheet(
      "Trim",
      `<dl class="you-trim-stats" aria-live="polite"><div><dt>Distance</dt><dd class="you-t-dist"></dd></div>
         <div><dt>Moving time</dt><dd class="you-t-time"></dd></div></dl>
       ${["start", "end"].map((w) => {
         const name = w === "start" ? "Start" : "End";
         return `<div class="you-field"><span class="you-trim-row" id="you-tl-${w}">${name} <output class="you-t-${w}"></output></span>
         <div class="you-range-row">
           <button type="button" class="you-nudge" data-which="${w}" data-step="-1" aria-label="${name} one point earlier">${YOU_ICONS.minus}</button>
           <input type="range" class="you-range you-r-${w}" aria-labelledby="you-tl-${w}" min="0" max="${last}" step="1" value="${w === "start" ? a : b}">
           <button type="button" class="you-nudge" data-which="${w}" data-step="1" aria-label="${name} one point later">${YOU_ICONS.plus}</button>
         </div></div>`;
       }).join("")}`,
      `${trimmed ? `<button type="button" class="you-button you-tonal you-reset">Reset</button><span class="you-spacer"></span>` : ""}<button type="button" class="you-button you-tonal you-cancel">Cancel</button><button type="button" class="button button-primary you-save">Save</button>`,
    );
    const { el, close } = sheet;
    const [a0, b0] = [a, b];
    let saving = false;
    sheet.guard = () => saving || a !== a0 || b !== b0;
    const start = el.querySelector<HTMLInputElement>(".you-r-start")!;
    const end = el.querySelector<HTMLInputElement>(".you-r-end")!;
    let frame = 0;
    const update = () => {
      frame = 0;
      const s = computeStats(fixes, {
        startedAt: h.startedAt,
        stoppedAt: h.stoppedAt ?? null,
        trimStart: fixes[a].t,
        trimEnd: fixes[b].t,
        terrainAt: this.sampler ? (lat, lon) => this.sampler!.at(lat, lon) : null,
        acceptMissingAccuracy: h.source === "import",
      });
      el.querySelector(".you-t-dist")!.innerHTML = num(distanceParts(s.distanceM));
      el.querySelector(".you-t-time")!.innerHTML = dur(s.movingS);
      el.querySelector(".you-t-start")!.textContent = clockTime(fixes[a].t);
      el.querySelector(".you-t-end")!.textContent = clockTime(fixes[b].t);
      el.dataset.distanceM = s.distanceM.toFixed(1);
    };
    const onInput = (which: "start" | "end") => {
      a = Number(start.value);
      b = Number(end.value);
      // The two ends never cross: the one being dragged stops a fix short of the other.
      if (a >= b) {
        if (which === "start") a = Math.max(0, b - 1);
        else b = Math.min(last, a + 1);
        start.value = String(a);
        end.value = String(b);
      }
      if (!frame) frame = requestAnimationFrame(update);
    };
    start.addEventListener("input", () => onInput("start"));
    end.addEventListener("input", () => onInput("end"));
    for (const btn of el.querySelectorAll<HTMLButtonElement>(".you-nudge")) {
      btn.addEventListener("click", () => {
        const which = btn.dataset.which as "start" | "end";
        const input = which === "start" ? start : end;
        input.value = String(Math.min(last, Math.max(0, Number(input.value) + Number(btn.dataset.step))));
        onInput(which);
      });
    }
    update();
    const save = async (trimStart: number | null, trimEnd: number | null) => {
      if (saving) return;
      saving = true;
      try {
        const next = await this.deps.library.setTrackInfo({ hikeId: h.hikeId, trimStart, trimEnd });
        close();
        await this.on.changed(next);
      } catch (err) {
        saving = false;
        this.on.snack(errorMessage(err, "The trim could not be saved"));
      }
    };
    el.querySelector(".you-save")!.addEventListener("click", () => void save(a === 0 ? null : fixes[a].t, b === last ? null : fixes[b].t));
    el.querySelector(".you-reset")?.addEventListener("click", () => void save(null, null));
  }

  private async remove() {
    if (this.deleting) return;
    this.deleting = true;
    try {
      await this.deps.library.deleteTrack({ hikeId: this.hike.hikeId });
      await this.on.deleted();
    } catch (err) {
      this.deleting = false;
      this.on.snack(errorMessage(err, "The hike could not be deleted"));
    }
  }

  /** Resolves once the match that adds lines above the fold has been looked for. */
  async settled(): Promise<void> {
    await this.matched;
  }

  close() {
    this.closed = true;
    this.closeSheet?.();
    this.unfitPhotos?.();
    this.profile?.destroy();
    this.map?.remove();
    this.map = null;
  }
}

function errorMessage(err: unknown, fallback: string): string {
  const code = (err as { code?: string })?.code;
  if (code === "BUSY") return "This hike is still recording";
  return fallback;
}

// Re-exported for tests.
export { factsFrom };
