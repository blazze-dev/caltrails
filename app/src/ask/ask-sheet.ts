// The Ask CalTrails answer sheet over Explore: what was understood as chips (tap one to take it
// out), the top three hikes as the app's own cards with a "why" line each, "Something else",
// a refine field, and "Show all in Explore". It loads only when Ask is on (Explore imports it
// with import()). Every figure comes from the search record, the sun calculation or the forecast.
import { formatDistance, formatElevation, formatNumber, getUnits } from "../shared";
import { Sheet } from "../sheet";
import { openSaveSheet } from "../lists/save-sheet";
import * as userLists from "../lists/user-data";
import { backByParts } from "../trail/back-by";
import { forecastFor, recentPeriods } from "../trail/weather";
import { cardHtml, fitNames } from "../explore/card";
import { TIER, type SearchIndex } from "../explore/search-index";
import { emptyFilters, forKids, forStroller, metresBetween, ranges, type Filters } from "../explore/filters";
import type { HikeSummary, LonLat } from "../explore/search-data";
import { chipsFor, emptyText, whyParts, type Fmt } from "./answer";
import { hasConstraint, type AskIntent } from "./intent";
import { asksForMore, isFollowUp, parseAsk, refineIntent } from "./parse";
import { runAsk, type AskContext, type AskResult } from "./rank";
import { resolve } from "./resolve";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const PICKS = 3;

export interface AskEnv {
  hikes: HikeSummary[];
  index: SearchIndex;
  /** Where distances are measured from: you, a named place, or the map centre. */
  origin: () => { point: LonLat; kind: "you" | "centre" | "place" | "park" | "area" };
  /** Opens the hike's trail page; `back` runs when Back closes it. */
  openHike: (i: number, back?: () => void) => void;
  /** Hands the filters an answer maps to over to Explore, which shows them on both tabs. */
  showFilters: (f: Filters) => void;
}

const fmt: Fmt = {
  distance: (m) => formatDistance(m),
  elevation: (m) => formatElevation(m),
  hours: (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${formatNumber(Math.round(h * 10) / 10, h % 1 ? 1 : 0)} h`),
  backBy: (hours, lat, lon, startAt) => backByParts({ hours, lat, lon, now: startAt }),
};

/** The intent for a request, or null when the words hold nothing to ask for. */
export function understand(query: string, env: AskEnv): AskIntent | null {
  const intent = parseAsk(query);
  if (!hasConstraint(intent)) return null;
  // A hike's own name is a name search, not a request: leave it to the list.
  const found = env.index.search(query);
  if (found.hikes.length && found.tiers[0] <= TIER.whole) return null;
  return intent;
}

/** Where a request is measured from: the place it names, or the app's origin. */
function originFor(intent: AskIntent, env: AskEnv): { point: LonLat; known: boolean } {
  if (intent.near) {
    const place = env.index.search(intent.near).places[0];
    if (place) return { point: place.point, known: true };
    const park = env.index.search(intent.near).parks[0];
    if (park) return { point: park.centre, known: true };
  }
  const o = env.origin();
  return { point: o.point, known: o.kind !== "centre" };
}

function contextFor(intent: AskIntent, env: AskEnv, extra: Partial<AskContext> = {}): { ctx: AskContext; known: boolean } {
  const o = originFor(intent, env);
  const away = new Float64Array(env.hikes.length);
  for (let i = 0; i < env.hikes.length; i++) away[i] = metresBetween(o.point, env.hikes[i].start);
  return { ctx: { now: new Date(), hikes: env.hikes, away: (i) => away[i], forKids, forStroller, ...extra }, known: o.known };
}

/** One line for the Ask row above the results, or null when the request has no constraint. */
export function askRow(query: string, env: AskEnv): { label: string; count: number } | null {
  const intent = understand(query, env);
  if (!intent) return null;
  const { ctx } = contextFor(intent, env);
  const result = runAsk(intent, ctx);
  const labels = chipsFor(intent, result.resolved, fmt, ctx.now).map((c) => c.label);
  const n = Math.min(PICKS, result.ranked.length);
  // One short line: as many chips as fit in about 20 characters, so the row never wraps.
  const shown: string[] = [];
  for (const l of labels) if (!shown.length || shown.join(", ").length + l.length + 2 <= 20) shown.push(l);
  return { label: `${shown.join(", ") || "Your request"}: ${n ? `${n} ${n === 1 ? "pick" : "picks"}` : "no picks, see why"}`, count: result.ranked.length };
}

const RULE_CHIPS: Record<string, RegExp> = {
  difficulty: /^d-/, shape: /^s-/, attractions: /^a-/, distance: /^distance$/, climb: /^climb-/, hours: /^hours$/, away: /^(drive|away)$/,
  dogs: /^dogs$/, kids: /^kids$/, stroller: /^stroller$/, wheelchair: /^wheelchair$/, shade: /^shade$/, sunset: /^sunset$/,
};

/** The filters an intent's hard rules map to, widened to the filter sheet's own buckets. */
export function toFilters(intent: AskIntent, now: Date = new Date()): Filters {
  const f = emptyFilters();
  const r = ranges(getUnits());
  const overlap = (list: Array<{ id: string; min: number; max: number }>, lo: number | null, hi: number | null) =>
    lo === null && hi === null ? [] : list.filter((b) => b.max > (lo ?? 0) && b.min < (hi ?? Infinity)).map((b) => b.id);
  f.difficulty = [...intent.difficulty];
  f.shape = [...intent.shape];
  f.attractions = [...intent.attractions];
  f.length = overlap(r.length, intent.minDistanceM, intent.maxDistanceM);
  f.climb = overlap(r.climb, intent.minClimbM, intent.maxClimbM);
  f.time = overlap(r.time, intent.minHours, intent.maxHours);
  const away = resolve(intent, now).maxAwayM;
  if (away !== null) f.within = r.within.find((w) => w.max >= away)?.id ?? null;
  f.dogs = intent.dogs;
  f.kids = intent.kids;
  f.stroller = intent.stroller;
  f.wheelchair = intent.wheelchair;
  f.shaded = intent.shadeRequired;
  return f;
}

/** An answer as it stands, so it comes back after Save or after Back from a trail. */
type Kept = { intent: AskIntent; offset: number };

export function openAskSheet(query: string, env: AskEnv, kept?: Kept) {
  let intent = kept?.intent ?? understand(query, env) ?? parseAsk(query);
  let offset = kept?.offset ?? 0;
  let weather: { rainChance: number | null; tempC: number | null } | null = null;
  const reopen = () => openAskSheet(query, env, { intent, offset });
  const sheet = new Sheet("Ask CalTrails");

  const paint = () => {
    const { ctx, known } = contextFor(intent, env, { rainChance: weather?.rainChance, tempC: weather?.tempC });
    const result: AskResult = runAsk(intent, ctx);
    const chips = chipsFor(intent, result.resolved, fmt, ctx.now);
    const total = result.ranked.length;
    if (total && offset >= total) offset = 0;
    const picks = result.ranked.slice(offset, offset + PICKS);
    const parts: string[] = [];
    parts.push(`<div class="filter-chips ask-chips" role="group" aria-label="What was understood">${chips
      .map((c) => `<button type="button" class="fchip" data-chip="${c.id}" aria-pressed="true" aria-label="Remove ${esc(c.label)}">${esc(c.label)}</button>`)
      .join("")}</div>`);
    for (const n of result.notes) parts.push(`<p class="list-note">${esc(n)}</p>`);
    if (!total) {
      parts.push(`<div class="empty"><h2 class="empty-title">No hikes fit</h2><p class="empty-body">${esc(emptyText(result.blockedBy))}</p>${
        result.blockedBy ? `<button type="button" class="button button-quiet" data-act="drop" data-rule="${result.blockedBy.id}">Drop ${esc(result.blockedBy.label)}</button>` : ""
      }</div>`);
    } else {
      parts.push(`<p class="list-count ask-count" aria-live="polite">${total > PICKS ? `${formatNumber(total)} hikes fit. Best ${picks.length}:` : `${total} ${total === 1 ? "hike fits" : "hikes fit"}:`}</p>`);
      for (const p of picks) {
        const h = ctx.hikes[p.index];
        // The card shows no "away" figure here: the why line gives the drive time instead.
        const why = whyParts(h, known ? p : { ...p, driveMin: 0 }, intent, result.resolved, fmt);
        parts.push(`<div class="ask-pick">${cardHtml(h, p.index, null, { saved: userLists.isSaved(h.id) })}<p class="ask-why">${why.map((w) => `<span class="ask-part">${esc(w)}</span>`).join("")}</p></div>`);
      }
    }
    parts.push(`<form class="ask-refine"><input type="text" class="ask-input" enterkeyhint="send" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Refine it: shorter, closer, with a view" aria-label="Refine the request"></form>`);
    sheet.body.innerHTML = parts.join("");
    sheet.footer.innerHTML = `${total > PICKS ? `<button type="button" class="button button-quiet" data-act="more">Something else</button>` : ""}${
      total ? `<button type="button" class="button button-primary" data-act="all" aria-label="Show all in Explore">Show all</button>` : ""
    }`;
    fitNames(sheet.body);
  };

  const dropRule = (id: string) => {
    const { ctx } = contextFor(intent, env);
    const result = runAsk(intent, ctx);
    const re = RULE_CHIPS[id];
    for (const c of chipsFor(intent, result.resolved, fmt, ctx.now)) if (re?.test(c.id)) intent = c.remove(intent);
    offset = 0;
    paint();
  };

  sheet.body.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const chip = t.closest<HTMLElement>("[data-chip]");
    if (chip) {
      const { ctx } = contextFor(intent, env);
      const c = chipsFor(intent, runAsk(intent, ctx).resolved, fmt, ctx.now).find((x) => x.id === chip.dataset.chip);
      if (c) intent = c.remove(intent);
      offset = 0;
      paint();
      return;
    }
    const drop = t.closest<HTMLElement>('[data-act="drop"]');
    if (drop) return dropRule(drop.dataset.rule!);
    const save = t.closest<HTMLElement>(".card-save");
    if (save) {
      const i = Number(save.closest<HTMLElement>(".card")?.dataset.i);
      if (!Number.isFinite(i)) return;
      // The save sheet takes this sheet's place; the answer comes back when it closes.
      void openSaveSheet(env.hikes[i], () => {}).then(() => {
        const back = () => {
          if (history.state?.sheet) return;
          window.removeEventListener("popstate", back);
          reopen();
        };
        window.addEventListener("popstate", back);
      });
      return;
    }
    const card = t.closest<HTMLElement>(".card");
    if (card) {
      const i = Number(card.dataset.i);
      // The trail page pushes its own history entry, so it waits for this sheet's to be gone.
      sheet.closeThen(() => env.openHike(i, reopen));
    }
  });
  sheet.footer.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "more") {
      offset += PICKS;
      paint();
    } else if (act === "all") {
      env.showFilters(toFilters(intent));
      sheet.close();
    }
  });
  sheet.body.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = sheet.body.querySelector<HTMLInputElement>(".ask-input")!;
    const text = input.value.trim();
    if (!text) return;
    if (asksForMore(text)) offset += PICKS;
    else {
      intent = isFollowUp(text) ? refineIntent(intent, text) : parseAsk(text);
      offset = 0;
    }
    paint();
    sheet.body.querySelector<HTMLInputElement>(".ask-input")?.focus({ preventScroll: true });
  });

  paint();
  // Rain and heat come from the cached forecast, only when the request asks about them.
  if (intent.noRain || intent.notHot) {
    const o = originFor(intent, env).point;
    void forecastFor(o[1], o[0]).then((r) => {
      const periods = recentPeriods(r);
      const p = periods.find((x) => x.isDaytime) ?? periods[0];
      if (!p) return;
      weather = { rainChance: p.rainChance, tempC: p.tempF === null ? null : ((p.tempF - 32) * 5) / 9 };
      paint();
    });
  }
}
