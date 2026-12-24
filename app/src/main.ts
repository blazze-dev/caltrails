// CalTrails app entry (job 2.8): the tab frame, the region pack loader, and the four tabs.
// The page logs with an "SB_" prefix, which Capacitor forwards to logcat.
import { Frame, type TabModule } from "./frame";
import * as explore from "./explore/explore-tab";
import { exploreData, exploreMap, setHikeOpener } from "./explore/explore-tab";
import * as mapTab from "./map/map-tab";
import { mapReady } from "./map/map-tab";
import { packs } from "./packs/loader";
import * as record from "./record/record-tab";
import { recordHooks } from "./record/record-tab";
import { getPlanned, initNav, planHike, terrainSampler } from "./live/nav";
import { Library, MAX_ACCURACY_M, computeStats, parseTrack, readTrackText, type TrackSummary } from "./shared";
import { trackStats } from "./you/data";
import { initTrailPage, openTrail, trailState } from "./trail/trail-page";
import { initParkPage, openPark } from "./park/park-page";
import { setOpeners } from "./shared/open";
import { warmPosition } from "./shared/position";
import { hikeIndex } from "./explore/search-data";
import { initListsPage, openLists } from "./lists/lists-page";
import { paintBookmarks, watchBookmarks } from "./lists/save-sheet";
import * as userLists from "./lists/user-data";
import { effectiveScheme, onSchemeChange, type Scheme } from "./shared/theme";
import { locationOnce } from "./shared/location-ask";
import { paintBigText } from "./shared/text-zoom";
import { Recorder } from "./recorder";
import { refitNames } from "./explore/card";
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";

// The status and gesture bar icons follow the scheme the page draws in. Capacitor's default
// style keeps the scheme the app started in, so light screens showed white icons on white after
// the phone left dark mode (found on the phone, 2026-11-29). The style is always set outright.
function paintSystemBars(scheme: Scheme) {
  if (!Capacitor.isNativePlatform()) return;
  void SystemBars.setStyle({ style: scheme === "dark" ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
}
paintSystemBars(effectiveScheme());

// Big text: re-read the phone's font size when the window changes or the app returns.
const readTextSize = () => {
  paintBigText();
  refitNames(document.body); // a new size, a new width, or a view drawn before the size was read
};
window.addEventListener("resize", readTextSize);
document.addEventListener("visibilitychange", readTextSize);
window.addEventListener("DOMContentLoaded", readTextSize);
onSchemeChange(paintSystemBars);

// First open: ask for location now, once, so no screen needs a "Use my location" button.
void locationOnce();
// GPS starts now if location is already allowed, so the first map opens on you.
warmPosition();

const frame = new Frame(packs);
initNav(packs);
frame.mount("explore", explore);
frame.mount("map", mapTab);
frame.mount("record", record);
initTrailPage({ root: frame.context("explore").root, packs, show: (tab) => frame.show(tab) });
setHikeOpener((h, back) => openTrail(h, back));
initParkPage({ root: frame.context("explore").root, packs, show: (tab) => frame.show(tab) });
// Both pages live on Explore. Opened from another tab, Back returns there.
const onExplore = (back?: () => void) => {
  const from = frame.current;
  frame.show("explore");
  return back ?? (from && from !== "explore" ? () => frame.show(from) : undefined);
};
setOpeners({
  hike: (h, back) => void openTrail(h, onExplore(back)),
  park: (p, back) => void openPark(p, onExplore(back)),
});
initListsPage(frame.context("explore").root);
watchBookmarks();
void userLists
  .load()
  .then(() => paintBookmarks())
  .catch(() => {});

/** Opens a hike's trail page by id, for the phone gate scripts. */
async function openHike(id: string) {
  const data = await exploreData;
  const h = data?.hikes[hikeIndex(data.hikes).get(id) ?? -1];
  if (!h) return false;
  frame.show("explore");
  void openTrail(h);
  return true;
}

// The You tab is lane Y's (app/src/you/). Until its module exists the panel shows a loading state.
const you = import.meta.glob<TabModule>("./you/index.ts");
const loadYou = you["./you/index.ts"];
if (loadYou) frame.mount("you", loadYou());
else frame.context("you").root.innerHTML =
  `<h1 class="screen-title">You</h1><div class="skeleton" aria-busy="true"><span></span><span></span><span></span></div>`;

frame.show("explore");
void packs.load();
// Opened or reloaded in the middle of a recording: the Record tab comes up.
void Recorder.status()
  .then((s) => {
    if (s.recording && frame.current === "explore") frame.show("record");
  })
  .catch(() => {});

/** Frame counter for the phone gate: counts animation frames and map redraws for `ms`. */
async function measurePan(ms = 30_000) {
  const { map } = await mapReady;
  let frames = 0;
  let renders = 0;
  let longest = 0;
  const onRender = () => renders++;
  map.on("render", onRender);
  const start = performance.now();
  let last = start;
  await new Promise<void>((done) => {
    const tick = (now: number) => {
      frames++;
      longest = Math.max(longest, now - last);
      last = now;
      if (now - start < ms) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
  map.off("render", onRender);
  const seconds = (last - start) / 1000;
  const result = {
    seconds: +seconds.toFixed(2),
    frames,
    avgFps: +(frames / seconds).toFixed(1),
    mapRenders: renders,
    renderFps: +(renders / seconds).toFixed(1),
    longestFrameMs: +longest.toFixed(1),
    zoom: +map.getZoom().toFixed(2),
  };
  console.log(`SB_FPS ${JSON.stringify(result)}`);
  return result;
}

/**
 * Hooks for the Phase 3 phone gate and app/test/gate-3.mjs, on window.__sb.live, each returning
 * plain JSON once its work is drawn:
 *   state()                  the Record tab: recording, route, junctions, next, banner, sheet, toast, stats
 *   followHike(id)           a trail page's Start this hike without taps: plans the hike with its
 *                            junctions and shows Record; { name, lengthM, junctions }
 *   plannedRoute()           the planned NavRoute (line and junctions) or null
 *   replay(opts)             Recorder.replay, with the planned route when opts.route is undefined;
 *                            the live screen comes up as for a real start
 *   stop(), wayBack(), openNearby(), openActivity(), openRouteList(), closeSheet()
 *   waypoint(), photo(debugJpegBase64?)   the buttons' flows, toast included
 *   openSettings()           the You tab settings with the Voice cues switch in view
 *   openHikePage(hikeId)     the You tab hike page, map and pins drawn
 *   openSummary(hikeId)      the hike summary for any hike, a replay too (Phase 4, lane S)
 *   terrainAt(points)        heights from the page's terrain sampler, [lon, lat] each
 *   statsFor(hikeId)         the hike page's stats for a track; liveStats() the Record tab's own;
 *                            statsPreloaded(hikeId) the same with every fix's height looked up first
 *   mapIdle()                resolves when the live map has drawn; dismissToast() hides any toast
 */
// The Record tab fills its own hooks into the same object when it mounts (after this runs).
const live = Object.assign(recordHooks, {
  async followHike(id: string) {
    const data = await exploreData;
    const h = data?.hikes.find((x) => x.id === id);
    if (!h) return null;
    frame.show("explore");
    void openTrail(h);
    const plan = await planHike(h);
    frame.show("record");
    return plan && { name: plan.route.name, lengthM: Math.round(plan.lengthM), junctions: plan.route.junctions.length };
  },
  plannedRoute: () => getPlanned()?.route ?? null,
  async openSettings() {
    frame.show("you");
    const you = (window as unknown as { __sbYou?: { settings(): void } }).__sbYou;
    you?.settings();
    await new Promise((r) => setTimeout(r, 150));
    const sw = document.querySelector<HTMLElement>('.you-switch[data-setting="voice"]');
    sw?.scrollIntoView({ block: "center" });
    return { voice: sw ? (sw as HTMLInputElement).checked : null };
  },
  async openHikePage(hikeId: string) {
    frame.show("you");
    const you = (window as unknown as { __sbYou?: { open(id: string): Promise<void>; idle(): Promise<void> } }).__sbYou;
    if (!you) return { open: false };
    for (let i = 0; i < 100 && !(window as unknown as { __sbYou: { state(): { hikes: unknown[] } } }).__sbYou.state().hikes.length; i++) await new Promise((r) => setTimeout(r, 100));
    await you.open(hikeId);
    await you.idle();
    const idle = (window as unknown as { __sbYouMapsIdle?: () => Promise<number> }).__sbYouMapsIdle;
    await idle?.();
    return { open: true, pins: Number(document.querySelector<HTMLElement>(".you-hike-map")?.dataset.marks ?? 0) };
  },
  /**
   * Phase 4 (lane S): the hike summary for any hike, a replayed test hike included, which Stop and
   * save never opens on its own. { open, hikeId, share } once its map has drawn.
   */
  async openSummary(hikeId: string) {
    frame.show("you");
    type You = { summary(id: string): Promise<void>; idle(): Promise<void>; state(): { view: string; hikes: Array<{ hikeId: string }> } };
    const you = (window as unknown as { __sbYou?: You }).__sbYou;
    if (!you) return { open: false };
    for (let i = 0; i < 100 && !you.state().hikes.some((h) => h.hikeId === hikeId); i++) await new Promise((r) => setTimeout(r, 100));
    await you.summary(hikeId);
    await you.idle();
    const idle = (window as unknown as { __sbYouMapsIdle?: () => Promise<number> }).__sbYouMapsIdle;
    await idle?.();
    const stats = document.querySelector<HTMLElement>(".you-summary:not([hidden]) .you-sum-stats");
    return { open: you.state().view === "summary" && stats?.dataset.hike === hikeId, hikeId: stats?.dataset.hike ?? null, share: Boolean(document.querySelector(".you-sum-share")) };
  },
  async terrainAt(points: Array<[number, number]>) {
    const s = await terrainSampler();
    if (!s) return { heights: points.map(() => null) };
    const heights: Array<number | null> = [];
    for (const [lon, lat] of points) heights.push(await s.sample(lat, lon));
    return { heights };
  },
  async statsFor(hikeId: string) {
    const { tracks } = await Library.listTracks();
    const summary = tracks.find((t: TrackSummary) => t.hikeId === hikeId);
    if (!summary) return null;
    const { stats } = await trackStats(summary, { readText: readTrackText } as never, await terrainSampler());
    return { distanceM: stats.distanceM, climbM: stats.climbM, movingS: stats.movingS, fixes: stats.fixes, goodFixes: stats.goodFixes, elevationSource: stats.elevationSource };
  },
  /** The reference for statsFor: every good fix's height looked up first, then computeStats in one pass. */
  async statsPreloaded(hikeId: string) {
    const { tracks } = await Library.listTracks();
    const summary = tracks.find((t: TrackSummary) => t.hikeId === hikeId);
    const sampler = await terrainSampler();
    if (!summary || !sampler) return null;
    const { fixes } = parseTrack(await readTrackText(hikeId));
    const heights = new Map<string, number | null>();
    for (const f of fixes) {
      const good = typeof f.acc === "number" ? f.acc <= MAX_ACCURACY_M : summary.source === "import" && f.acc == null;
      if (good) heights.set(`${f.lat},${f.lon}`, await sampler.sample(f.lat, f.lon));
    }
    const stats = computeStats(fixes, {
      startedAt: summary.startedAt,
      stoppedAt: summary.stoppedAt ?? null,
      trimStart: summary.trimStart,
      trimEnd: summary.trimEnd,
      acceptMissingAccuracy: summary.source === "import",
      terrainAt: (lat, lon) => heights.get(`${lat},${lon}`) ?? null,
    });
    return { distanceM: stats.distanceM, climbM: stats.climbM, movingS: stats.movingS, fixes: stats.fixes, goodFixes: stats.goodFixes, elevationSource: stats.elevationSource };
  },
});

// Hooks for the phone gate scripts (app/test/phone-gate-2.8.mjs), reached over CDP.
(window as unknown as { __sb: unknown }).__sb = { frame, packs, mapReady, measurePan, exploreData, exploreMap, openHike, trailState, openLists, live };
