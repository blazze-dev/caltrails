// Bottom sheets of the Record tab (Phase 3): the activity, nearby hikes to switch to on the move,
// imported routes to follow, and the confirm before a recording stops. Each resolves with the
// choice, or null when closed.
import { refitNames } from "../explore/card";
import { ACTIVITIES, type Activity } from "../recorder";
import { distanceDigits, formatDistance, formatElevation, type RouteSummary } from "../shared";
import { Sheet } from "../sheet";
import { LIVE_ICONS } from "./icons";
import { ACTIVITY_ICON, ACTIVITY_LABEL } from "./live-screen";
import type { NearbyHike } from "./nav";
import { fitLine } from "./fit";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The sheet open now, for the phone gate: "activity", "nearby", "routes" or "stop". */
let openId: string | null = null;
let openSheet: Sheet | null = null;
export const sheetOpen = () => openId;
export function closeSheet() {
  openSheet?.close();
}

/** Names fitted to the sheet's width now, and again after a rotation or a resized window. */
function fitAll(body: HTMLElement) {
  for (const el of body.querySelectorAll<HTMLElement>("[data-fit-text]")) fitLine(el, el.dataset.fitText!);
}

function track(id: string, sheet: Sheet) {
  openId = id;
  openSheet = sheet;
  let width = 0;
  const watch = new ResizeObserver(() => {
    if (!sheet.body.isConnected) return watch.disconnect();
    if (sheet.body.clientWidth === width) return;
    width = sheet.body.clientWidth;
    refitNames(sheet.body);
    fitAll(sheet.body);
  });
  watch.observe(sheet.body);
}
function untrack(sheet: Sheet) {
  if (openSheet === sheet) {
    openId = null;
    openSheet = null;
  }
}

export function chooseActivity(current: Activity): Promise<Activity | null> {
  return new Promise((resolve) => {
    let picked: Activity | null = null;
    const sheet = new Sheet("Activity", () => {
      untrack(sheet);
      resolve(picked);
    });
    track("activity", sheet);
    sheet.body.innerHTML = `<div class="options" role="radiogroup" aria-label="Activity">${ACTIVITIES.map(
      (a) => `<button type="button" class="option" role="radio" aria-checked="${a === current}" data-activity="${a}"><span class="option-mark"></span><span class="option-icon">${ACTIVITY_ICON[a]}</span>${ACTIVITY_LABEL[a]}</button>`,
    ).join("")}</div>`;
    sheet.body.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-activity]");
      if (!b) return;
      picked = b.dataset.activity as Activity;
      sheet.close();
    });
  });
}

/**
 * Nearby hikes, nearest first by the distance to each hike's own line. The head says what is
 * followed now, so a switch is never made blind. Numbers sit in fixed columns, right-aligned.
 */
export function chooseNearby(list: readonly NearbyHike[], following: string | null): Promise<NearbyHike | null> {
  return new Promise((resolve) => {
    let picked: NearbyHike | null = null;
    const sheet = new Sheet("Nearby hikes", () => {
      untrack(sheet);
      resolve(picked);
    });
    track("nearby", sheet);
    const head = following ? `<p class="live-sheet-head" data-fit-text="${esc(`Now following ${following}`)}"></p>` : "";
    const hikeDigits = distanceDigits(list.map(({ h }) => h.distanceM));
    const awayDigits = distanceDigits(list.map(({ awayM }) => awayM));
    sheet.body.innerHTML = list.length
      ? `${head}<ul class="live-rows">${list
          .map(
            ({ h, awayM }, i) => `<li><button type="button" class="live-row" data-i="${i}">
            <span class="live-row-name" data-fit-text="${esc(h.name)}"></span>
            <span class="live-row-meta"><span>${formatDistance(h.distanceM, undefined, { digits: hikeDigits })}</span><span>${h.climbM === null ? "" : formatElevation(h.climbM)}</span><span${i === 0 ? " data-key-figure" : ""}>${formatDistance(awayM, undefined, { small: true, digits: awayDigits })} away</span></span>
          </button></li>`,
          )
          .join("")}</ul>`
      : `${head}<div class="empty"><p class="empty-title">No hikes close by</p><p class="empty-body">Hikes within ${formatDistance(20_000)} of you show here, nearest first.</p></div>`;
    requestAnimationFrame(() => fitAll(sheet.body));
    sheet.body.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
      if (!b) return;
      picked = list[Number(b.dataset.i)];
      sheet.close();
    });
  });
}

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

export type RoutePick = { routeId: string } | { importNew: true } | null;

export function chooseRoute(routes: readonly RouteSummary[], error: string | null): Promise<RoutePick> {
  return new Promise((resolve) => {
    let picked: RoutePick = null;
    const sheet = new Sheet("Follow a route", () => {
      untrack(sheet);
      resolve(picked);
    });
    track("routes", sheet);
    if (error) sheet.body.innerHTML = `<div class="empty"><p class="empty-title">Routes could not be read</p><p class="empty-body">The route files on the phone did not open. Close this and try again.</p></div>`;
    else if (!routes.length)
      sheet.body.innerHTML = `<div class="empty"><p class="empty-title">No routes yet</p><p class="empty-body">Import a GPX or KML file from the phone, and follow it from here.</p></div>`;
    else
      sheet.body.innerHTML = `<ul class="live-rows">${routes
        .map(
          (r) => `<li><button type="button" class="live-row" data-route="${esc(r.routeId)}">
          <span class="live-row-name" data-fit-text="${esc(r.name || r.importFile)}"></span>
          <span class="live-row-meta live-row-meta-route"><span>${formatDistance(r.lengthM)}</span><span>Imported ${DAY.format(r.importedAt)}</span></span>
        </button></li>`,
        )
        .join("")}</ul>`;
    sheet.footer.innerHTML = `<button type="button" class="button button-quiet live-import">${LIVE_ICONS.import}Import a route</button>`;
    requestAnimationFrame(() => fitAll(sheet.body));
    sheet.body.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-route]");
      if (!b) return;
      picked = { routeId: b.dataset.route! };
      sheet.close();
    });
    sheet.footer.querySelector(".live-import")!.addEventListener("click", () => {
      picked = { importNew: true };
      sheet.close();
    });
  });
}

/**
 * Before a recording stops. The large button at the bottom, under the thumb, keeps recording;
 * Stop and save sits above it, so a slip never ends a hike.
 */
/** Footer taps this soon after the confirm opens are the second tap on Stop, not a choice. */
const CONFIRM_SETTLE_MS = 500;

/** Under this distance a recording is offered as a discard instead of a save (design plan B3). */
import { SHORT_HIKE_M } from "../shared/stats";
export { SHORT_HIKE_M };

/**
 * Stop opens a confirm first. "save" ends the recording and keeps it, "discard" ends it and
 * throws it away (offered only under SHORT_HIKE_M), and null keeps recording.
 */
export function confirmStop(distanceM = Infinity): { done: Promise<"save" | "discard" | null>; stop(): void } {
  const short = distanceM < SHORT_HIKE_M;
  let answer: "save" | "discard" | null = null;
  let resolve!: (v: "save" | "discard" | null) => void;
  const done = new Promise<"save" | "discard" | null>((r) => (resolve = r));
  const sheet = new Sheet(short ? "Discard this recording?" : "Stop recording?", () => {
    untrack(sheet);
    resolve(answer);
  });
  track("stop", sheet);
  sheet.body.innerHTML = short
    ? `<p class="live-confirm-text">It is under ${formatDistance(SHORT_HIKE_M)}, too short to keep as a hike.</p>`
    : `<p class="live-confirm-text">The hike is saved to the You tab.</p>`;
  sheet.footer.classList.add("live-confirm");
  sheet.footer.innerHTML = short
    ? `<button type="button" class="button button-primary live-confirm-keep">Keep recording</button>
    <button type="button" class="button button-quiet live-confirm-stop">Save anyway</button>
    <button type="button" class="button button-stop live-confirm-discard">Discard it</button>`
    : `<button type="button" class="button button-stop live-confirm-stop">Stop and save</button>
    <button type="button" class="button button-primary live-confirm-keep">Keep recording</button>`;
  const openedAt = performance.now();
  // A keyboard press (no detail count) is never held back.
  sheet.footer.addEventListener("click", (e) => e.detail > 0 && performance.now() - openedAt < CONFIRM_SETTLE_MS && e.stopPropagation(), true);
  const press = (a: "save" | "discard" | null) => {
    answer = a;
    sheet.close();
  };
  sheet.footer.querySelector(".live-confirm-stop")!.addEventListener("click", () => press("save"));
  sheet.footer.querySelector(".live-confirm-discard")?.addEventListener("click", () => press("discard"));
  sheet.footer.querySelector(".live-confirm-keep")!.addEventListener("click", () => press(null));
  return { done, stop: () => press("save") };
}
