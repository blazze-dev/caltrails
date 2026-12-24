// The hike summary (Phase 4): what the You tab shows right after Stop and save on the Record tab.
// The hike's title and date, its track on the map, distance, moving time, climb and pace, then
// what this hike earned (new park stamps, records it set), then the lifetime milestones it
// reached under "All your hikes"; neither block when there is nothing for it. See details opens the hike page; Done goes back to the You list.
//
// The record tab says a hike was saved with a window event, "sb-hike-saved" (record-tab.ts
// stop()); the You tab's mount (index.ts) answers it. A debug replay never sends it, and an
// imported or replayed track never opens a summary on its own (index.ts checks the meta too).
//
// Share is lane S's: setShareAction(fn) puts a Share button on the summary, and null takes it
// away. The button calls fn with the hike's id.
import { distanceParts, elevationParts, paceParts, type Units } from "../shared";
import { longWhen, titleOf, type Archives, type Hike } from "./data";
import { cardOf, CARD_BUTTON } from "./card-of";
import { sketchSvg } from "./draw";
import { crossingDetail, crossingTitle, dur, esc, fitText, num, RECORD_NAME, recordValue, recordValueText } from "./html";
import { YOU_ICONS } from "./icons";
import { createYouMap, type YouMap } from "./map";
import type { Milestones } from "./milestones";
import { keepFitted } from "./sections";
import { stampSvg, type ParkIndex } from "./stamps";
import { shareCard } from "./share-image";

export type ShareAction = (hikeId: string) => void | Promise<void>;

let shareAction: ShareAction | null = null;
const shareWatchers = new Set<() => void>();

/** Lane S's hook: a Share button on the summary that calls `fn` with the hike's id, or none with null. */
export function setShareAction(fn: ShareAction | null): void {
  shareAction = fn;
  for (const w of shareWatchers) w();
}

export type SummaryEvents = { details(hikeId: string): void; done(): void; failed(text: string): void };

export class SummaryView {
  readonly hikeId: string;
  private map: YouMap | null = null;
  private unfit: (() => void) | null = null;
  private closed = false;
  private last: { hike: Hike; ms: Milestones; parks: ParkIndex | null } | null = null;
  private watch = () => this.last && this.render(this.last.hike, this.last.ms, this.last.parks);

  constructor(
    private el: HTMLElement,
    hike: Hike,
    private archives: () => Promise<Archives | null>,
    private on: SummaryEvents,
  ) {
    this.hikeId = hike.hikeId;
    el.dataset.ready = "false";
    el.innerHTML = `${this.top()}${fitText("h1", "you-title you-sum-title", titleOf(hike), 18)}<p class="you-when">${esc(longWhen(hike.facts?.startedAt ?? hike.startedAt))}</p>
      <div class="skeleton" aria-busy="true" aria-label="Loading the hike"><span></span><span></span></div>`;
    this.bind();
    this.unfit = keepFitted(el);
    shareWatchers.add(this.watch);
  }

  /** Draws the summary from the hike's facts and every hike's milestones. */
  render(hike: Hike, ms: Milestones, parks: ParkIndex | null): void {
    if (this.closed) return;
    this.last = { hike, ms, parks };
    const f = hike.facts;
    const u: Units = ms.units;
    this.map?.remove();
    this.map = null;
    this.unfit?.();
    if (!f) {
      this.el.innerHTML = `${this.top()}${fitText("h1", "you-title you-sum-title", titleOf(hike), 18)}<div class="you-state"><p>This hike could not be read from the phone.</p></div>${this.actions()}`;
      this.bind();
      this.el.dataset.ready = "true";
      return;
    }
    const pace = f.distanceM > 0 && f.movingS > 0 ? paceParts(f.movingS / f.distanceM, u) : null;
    const e = ms.earned.get(hike.hikeId);
    const items: string[] = [];
    for (const id of e?.stamps ?? []) {
      const hit = f.parks?.hits.find((p) => p.id === id);
      if (!hit) continue;
      items.push(`<li class="you-earned-item" data-kind="stamp" data-park="${esc(id)}">
        <span class="you-earned-mark is-stamp">${stampSvg({ id, park: parks?.get(id), size: 56 })}</span>
        <span class="you-earned-text"><span class="you-earned-title">New park stamp</span>${fitText("span", "you-earned-detail you-earned-park", hit.name, 12, true)}</span></li>`);
    }
    for (const r of e?.records ?? [])
      items.push(`<li class="you-earned-item" data-kind="record" data-record="${r.kind}">
        <span class="you-earned-mark">${YOU_ICONS.record}</span>
        <span class="you-earned-text"><span class="you-earned-title">${RECORD_NAME[r.kind]} yet</span><span class="you-earned-detail">Up from ${esc(recordValueText(r.kind, r.before.valueM, u))}</span></span>
        <span class="you-earned-value">${recordValue(r.kind, r.valueM, u)}</span></li>`);
    const totals: string[] = [];
    for (const c of e?.milestones ?? []) {
      const detail = crossingDetail(c, u);
      totals.push(`<li class="you-earned-item" data-kind="milestone" data-series="${c.series}" data-n="${c.n}">
        <span class="you-earned-mark">${YOU_ICONS.milestone}</span>
        <span class="you-earned-text"><span class="you-earned-title">${esc(crossingTitle(c, u))}</span>${detail ? `<span class="you-earned-detail">${esc(detail)}</span>` : ""}</span></li>`);
    }
    const unknown = `<span class="you-unknown">Unknown</span>`;
    this.el.innerHTML = `
      ${this.top(f.line.length > 1)}
      ${fitText("h1", "you-title you-sum-title", titleOf(hike), 18)}
      <p class="you-when">${esc(longWhen(f.startedAt))}</p>
      <div class="you-sum-map"></div>
      <dl class="you-stats you-sum-stats" data-hike="${esc(hike.hikeId)}" data-distance-m="${f.distanceM.toFixed(1)}" data-moving-s="${Math.round(f.movingS)}" data-climb-m="${f.climbM.toFixed(1)}">
        <div><dt>Distance</dt><dd>${num(distanceParts(f.distanceM, u))}</dd></div>
        <div><dt>Moving time</dt><dd>${dur(f.movingS)}</dd></div>
        <div><dt>Climb</dt><dd>${num(elevationParts(f.climbM, u))}</dd></div>
        <div><dt>Pace</dt><dd>${pace ? num(pace) : unknown}</dd></div>
      </dl>
      ${items.length ? `<section class="you-section you-earned"><h2>Earned on this hike</h2><ul class="you-earned-list">${items.join("")}</ul></section>` : ""}
      ${totals.length ? `<section class="you-section you-earned you-lifetime"><h2>All your hikes</h2><ul class="you-earned-list">${totals.join("")}</ul></section>` : ""}
      ${this.actions()}`;
    this.bind();
    this.unfit = keepFitted(this.el);
    void this.drawMap(hike);
  }

  /** A way out above the fold, and the share card; Done is below the map and the numbers. */
  private top(card = false): string {
    return `<div class="you-bar"><button type="button" class="you-text-button you-sum-back">${YOU_ICONS.back}You</button>${card ? CARD_BUTTON : ""}</div>`;
  }

  private actions(): string {
    const share = shareAction ? `<button type="button" class="you-button you-tonal you-sum-share">${YOU_ICONS.shareLink}Share link</button>` : "";
    return `<div class="you-sum-actions${share ? " has-share" : ""}">${share}
      <button type="button" class="you-button you-tonal you-sum-details">See details</button>
      <button type="button" class="button button-primary you-sum-done">Done</button></div>`;
  }

  private bind() {
    this.el.querySelector(".you-sum-back")?.addEventListener("click", () => this.on.done());
    this.el.querySelector(".you-sum-details")?.addEventListener("click", () => this.on.details(this.hikeId));
    this.el.querySelector(".you-sum-done")?.addEventListener("click", () => this.on.done());
    this.el.querySelector(".you-sum-share")?.addEventListener("click", () => void shareAction?.(this.hikeId));
    this.el.querySelector(".you-card-share")?.addEventListener("click", () => {
      const f = this.last?.hike.facts;
      if (!f) return;
      shareCard(cardOf(this.last!.hike, [f.line], f)).catch((err) => {
        console.log(`SB_YOU_CARD_ERROR ${JSON.stringify({ error: String(err) })}`);
        this.on.failed("The picture was not shared. Try again.");
      });
    });
  }

  private async drawMap(hike: Hike) {
    const box = this.el.querySelector<HTMLElement>(".you-sum-map");
    const line = hike.facts?.line ?? [];
    if (!box) return;
    const a = line.length > 1 ? await this.archives() : null;
    if (this.closed || !box.isConnected) return;
    if (!a) {
      box.innerHTML = sketchSvg([line], 260, 28, `Route of ${titleOf(hike)}`);
      this.el.dataset.ready = "true";
      return;
    }
    box.innerHTML = "<div></div>";
    this.map = createYouMap(box.firstElementChild as HTMLElement, a, { interactive: false });
    this.map.setLines([{ id: hike.hikeId, coords: line }], { ends: true, padding: 32 });
    this.el.dataset.ready = "true";
  }

  close(): void {
    this.closed = true;
    shareWatchers.delete(this.watch);
    this.unfit?.();
    this.map?.remove();
    this.map = null;
  }
}
