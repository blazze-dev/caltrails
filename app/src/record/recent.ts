// The idle Record screen's lower half (designers review, job 5): your last hike, which opens its
// page on You, and up to three routes you followed lately, each one tap from following again.
import type { TabContext } from "../frame";
import { exploreData } from "../explore/explore-tab";
import { fitLine } from "../live/fit";
import { planHike, planImported } from "../live/nav";
import { rememberMatch, titleOf } from "../you/data";
import { Library, distanceDigits, formatDistance, formatDuration, readTrackText, type TrackSummary } from "../shared";
import { computeStats, parseTrack } from "../shared/stats";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const DAY = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" });
const CHEVRON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>`;

type Route = NonNullable<TrackSummary["route"]>;

export function mountRecent(box: HTMLElement, ctx: TabContext, say: (text: string) => void) {
  let routes: Route[] = [];
  let last: TrackSummary | null = null;

  const render = () => {
    if (!last) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    const title = titleOf(last);
    const took = last.stoppedAt ? formatDuration(Math.max(0, (last.stoppedAt - last.startedAt) / 1000)) : null;
    const meta = [DAY.format(last.startedAt), took].filter(Boolean).join(", ");
    box.hidden = false;
    const routeDigits = distanceDigits(routes.map((r) => r.lengthM));
    box.innerHTML = `<h2 class="rec-h2">Last hike</h2>
      <button type="button" class="rec-last" data-hike="${esc(last.hikeId)}"><span class="rec-last-text"><span class="rec-last-title" data-min="13"></span><span class="rec-last-meta">${esc(meta)}</span></span>${CHEVRON}</button>
      ${
        routes.length
          ? `<h2 class="rec-h2">Follow again</h2><ul class="rec-again">${routes
              .map((r, i) => `<li><button type="button" class="rec-again-row" data-i="${i}"><span class="rec-last-title" data-min="13"></span><span class="rec-last-meta">${esc(formatDistance(r.lengthM, undefined, { digits: routeDigits }))}</span></button></li>`)
              .join("")}</ul>`
          : ""
      }`;
    fitNames();
  };

  /** Long names, each on one line (fit.ts), in the order they are drawn. */
  const fitNames = () => {
    if (!last) return;
    const names = [titleOf(last), ...routes.map((r) => r.name)];
    box.querySelectorAll<HTMLElement>(".rec-last-title").forEach((el, i) => fitLine(el, names[i] ?? ""));
  };
  // The rows are often filled while Record is off screen, with no width to fit to.
  let width = 0;
  new ResizeObserver(() => {
    if (box.clientWidth === width) return;
    width = box.clientWidth;
    fitNames();
  }).observe(box);

  const refresh = async () => {
    try {
      const { tracks } = await Library.listTracks();
      const done = tracks.filter((t) => !t.recording).sort((a, b) => b.startedAt - a.startedAt);
      last = done[0] ?? null;
      const seen = new Set<string>();
      routes = [];
      for (const t of done) {
        const r = t.route;
        if (!r || !r.ref || r.kind === "wayback" || seen.has(`${r.kind}:${r.ref}`)) continue;
        seen.add(`${r.kind}:${r.ref}`);
        routes.push(r);
        if (routes.length === 3) break;
      }
    } catch {
      last = null;
      routes = [];
    }
    render();
    // The last hike takes the name of the hike it did, once the maps can say.
    const named = last;
    if (!named || named.title?.trim()) return;
    try {
      const { fixes } = parseTrack(await readTrackText(named.hikeId));
      // The same series the You tab matches on: inside the trim, good fixes only.
      const series = () => computeStats(fixes, { startedAt: named.startedAt, stoppedAt: named.stoppedAt ?? null, trimStart: named.trimStart, trimEnd: named.trimEnd, acceptMissingAccuracy: named.source === "import" }).series;
      if ((await rememberMatch(named, async () => series(), async (kind) => ctx.packs.file(kind))) && last === named) render();
    } catch {
      /* the name by day and time stays */
    }
  };

  box.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement;
    const open = t.closest<HTMLElement>(".rec-last");
    if (open) {
      ctx.show("you");
      // You lists its hikes on first show; open the page once this one is among them.
      type You = { open(id: string): Promise<void>; state(): { hikes: Array<{ hikeId: string }> } };
      const id = open.dataset.hike!;
      for (let i = 0; i < 50; i++) {
        const you = (window as unknown as { __sbYou?: You }).__sbYou;
        if (you?.state().hikes.some((h) => h.hikeId === id)) return void you.open(id);
        await new Promise((r) => setTimeout(r, 100));
      }
      return;
    }
    const again = t.closest<HTMLElement>(".rec-again-row");
    if (!again) return;
    const r = routes[Number(again.dataset.i)];
    if (!r?.ref) return;
    try {
      if (r.kind === "route") {
        if (!(await planImported(r.ref))) say("That route has too few points to follow");
        return;
      }
      const h = (await exploreData)?.hikes.find((x) => x.id === r.ref);
      if (!h || !(await planHike(h))) say("That hike is not in the maps on this phone");
    } catch {
      say("The route could not be read");
    }
  });

  return { refresh };
}
