// Lists (job 2.11): Saved, your own lists and Completed, as a layer over Explore. The index shows
// every list with its count; a list shows its hikes as cards; your own lists can be renamed and
// deleted. Completed holds the hikes you marked as done (and, once job 2.13 writes them, the
// tracks that matched a hike), newest first. Everything is the plugin's user-data document, so a
// list lives through a reinstall with -r and a force stop.
import { needName } from "./field-note";
import { cardHtml, fitNames, refitNames } from "../explore/card";
import { distanceDigits } from "../shared/units";
import { exploreData, type ExploreData } from "../explore/explore-tab";
import { hikeIndex } from "../explore/search-data";
import { formatNumber } from "../shared";
import { Sheet } from "../sheet";
import { paintBookmarks } from "./save-sheet";
import * as lists from "./user-data";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const BACK = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>`;
const CHEVRON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>`;
const PAGE = 40;

type View = { kind: "index" } | { kind: "list"; id: string } | { kind: "completed" } | { kind: "recent" };

let host: HTMLElement | null = null;
let open: { close(fromHistory?: boolean): void } | null = null;

export function initListsPage(root: HTMLElement) {
  host = root;
}

const count = (n: number) => `${formatNumber(n)} ${n === 1 ? "hike" : "hikes"}`;
const viewedWhen = (ms: number) => {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return "Viewed today";
  if (days === 1) return "Viewed yesterday";
  if (days < 7) return `Viewed ${days} days ago`;
  return `Viewed ${new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric" })}`;
};
const longDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
};

export async function openLists(start: View = { kind: "index" }) {
  if (!host) return;
  open?.close(true);
  const layer = document.createElement("div");
  layer.className = "lists-layer";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-label", "Lists");
  layer.innerHTML = `<div class="lists-scroll"><div class="lists-body"></div></div><div class="toast" role="status" hidden></div>`;
  host.append(layer);
  const body = layer.querySelector<HTMLElement>(".lists-body")!;
  const scroller = layer.querySelector<HTMLElement>(".lists-scroll")!;
  const toast = layer.querySelector<HTMLElement>(".toast")!;
  let data: ExploreData | null = null;
  let byId = new Map<string, number>();
  const stack: View[] = [start];
  let closed = false;
  let shown = 0;
  let pending: number[] = [];
  let toastTimer = 0;
  /** Where each level was scrolled to when a list was opened from it. */
  const tops: number[] = [];
  /** One write at a time from each control, so a double tap makes one. */
  let creating = false;
  let undoing = false;

  const say = (text: string, undo?: () => void) => {
    toast.hidden = false;
    toast.textContent = text;
    clearTimeout(toastTimer);
    if (undo) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "toast-action";
      b.textContent = "Undo";
      b.addEventListener("click", () => {
        toast.hidden = true;
        undo();
      });
      toast.append(b);
    }
    toastTimer = window.setTimeout(() => (toast.hidden = true), undo ? 8000 : 3500);
  };

  const view = () => stack[stack.length - 1];
  const close = (fromHistory = false) => {
    if (closed) return;
    closed = true;
    window.removeEventListener("popstate", onPop);
    stopWatch();
    resize.disconnect();
    if (!fromHistory) history.go(-stack.length);
    layer.remove();
    if (open?.close === close) open = null;
  };
  // Back steps out of a list to the index, then out of Lists. A sheet over this layer has its own entry.
  const onPop = () => {
    const state = history.state as { lists?: number; sheet?: string; trail?: string } | null;
    // A sheet or a trail page over this layer has its own entry.
    if (state?.sheet || state?.trail) return;
    const depth = state?.lists ?? 0;
    if (depth <= 0) return close(true);
    // Back from a trail page lands on the view already shown: leave it where it is.
    if (stack.length <= depth) return;
    while (stack.length > depth) stack.pop();
    render(tops[stack.length - 1]);
  };
  history.pushState({ lists: 1 }, "");
  window.addEventListener("popstate", onPop);
  open = { close };

  const push = (v: View) => {
    tops[stack.length - 1] = scroller.scrollTop;
    stack.push(v);
    history.pushState({ lists: stack.length }, "");
    render();
    // Read the document again for each list or Completed opened; a change redraws through onChange.
    void lists.load().catch(() => {});
  };

  const header = (title: string, extra = "") =>
    `<div class="lists-head"><button type="button" class="map-button lists-back" data-l="back" aria-label="Back">${BACK}</button>
      <h1 class="lists-title fit-line" data-min="13">${esc(title)}</h1></div>${extra}`;

  /** One decimal count for every distance in the open view (set in more()). */
  let listDigits: number | undefined;

  const cardFor = (hikeId: string, meta?: string) => {
    const i = byId.get(hikeId);
    if (i === undefined || !data) return "";
    return cardHtml(data.hikes[i], i, null, { saved: lists.isSaved(hikeId), meta, digits: listDigits });
  };

  const renderIndex = () => {
    // A name being typed survives a redraw (a change saved elsewhere, the app coming back).
    const typed = body.querySelector<HTMLInputElement>(".new-list .field-input")?.value ?? "";
    const all = lists.allLists();
    const done = lists.allCompleted();
    const recent = lists.allRecent();
    const row = (attrs: string, name: string, n: number) =>
      `<button type="button" class="list-row" ${attrs}><span class="list-row-text"><span class="list-row-name fit-line" data-min="12">${esc(name)}</span><span class="list-row-count">${count(n)}</span></span>${CHEVRON}</button>`;
    body.innerHTML = `${header("Lists")}
      <div class="list-rows">${all.map((l) => row(`data-open="${esc(l.id)}"`, l.name, l.hikes.length)).join("")}${row('data-open="completed"', "Completed", done.length)}${row('data-open="recent"', "Recently viewed", recent.length)}</div>
      <form class="new-list" autocomplete="off"><label class="field"><span class="field-label">New list</span>
        <span class="new-list-row"><input class="field-input" name="name" maxlength="${lists.MAX_LIST_NAME}" placeholder="Name your new list" enterkeyhint="done" autocapitalize="words" autocorrect="on" autocomplete="off"><button type="submit" class="button button-quiet">Create</button></span></label></form>`;
    body.querySelector<HTMLInputElement>(".new-list .field-input")!.value = typed;
  };

  const more = () => {
    const box = body.querySelector<HTMLElement>(".list-cards");
    if (!box) return;
    const v = view();
    const end = Math.min(pending.length, shown + PAGE);
    const idOf = (k: number) => (v.kind === "completed" ? lists.allCompleted()[pending[k]]?.hikeId : v.kind === "recent" ? lists.allRecent()[pending[k]]?.id : v.kind === "list" ? lists.listById(v.id)?.hikes[pending[k]]?.id : undefined);
    listDigits = data
      ? distanceDigits(
          pending.flatMap((_, k) => {
            const i = byId.get(idOf(k) ?? "");
            return i === undefined ? [] : [data!.hikes[i].distanceM];
          }),
        )
      : undefined;
    const html: string[] = [];
    for (let k = shown; k < end; k++) {
      if (v.kind === "completed") {
        const c = lists.allCompleted()[pending[k]];
        const card = cardFor(c.hikeId, `Done ${longDate(c.date)}`);
        html.push(
          `<div class="done-entry">${card || `<p class="done-gone">${esc(c.name)}, done ${esc(longDate(c.date))}</p>`}${
            c.trackId === null ? `<button type="button" class="text-button" data-l="undone" data-k="${pending[k]}">Remove</button>` : ""
          }</div>`,
        );
      } else if (v.kind === "recent") {
        const r = lists.allRecent()[pending[k]];
        if (r) html.push(cardFor(r.id, viewedWhen(r.viewedAt)) || `<p class="done-gone">${esc(r.name)}</p>`);
      } else if (v.kind === "list") {
        const list = lists.listById(v.id);
        const entry = list?.hikes[pending[k]];
        if (entry) html.push(cardFor(entry.id) || `<p class="done-gone">${esc(entry.name)}</p>`);
      }
    }
    box.insertAdjacentHTML("beforeend", html.join(""));
    shown = end;
    fitNames(box);
  };

  const renderList = (id: string) => {
    const list = lists.listById(id);
    if (!list) {
      stack.pop();
      return render(tops[stack.length - 1]);
    }
    const own = !lists.isBuiltIn(id);
    body.innerHTML = `${header(list.name, `<div class="lists-sub"><p class="list-count">${count(list.hikes.length)}</p>${
      own ? `<span class="lists-tools"><button type="button" class="text-button" data-l="rename">Rename</button><button type="button" class="text-button" data-l="delete">Delete</button></span>` : ""
    }</div>`)}
      ${
        list.hikes.length
          ? `<div class="list-cards"></div>`
          : `<div class="empty"><h2 class="empty-title">No hikes in this list yet</h2><p class="empty-body">Tap the bookmark on any hike, then pick this list to add it here.</p></div>`
      }`;
    pending = list.hikes.map((_, k) => k);
    shown = 0;
    more();
  };

  const renderCompleted = () => {
    const done = lists.allCompleted();
    body.innerHTML = `${header("Completed", `<div class="lists-sub"><p class="list-count">${count(done.length)}</p></div>`)}
      ${
        done.length
          ? `<div class="list-cards"></div>`
          : `<div class="empty"><h2 class="empty-title">No completed hikes yet</h2><p class="empty-body">Mark a hike as done from its page, and it shows up here with the date.</p></div>`
      }`;
    pending = done.map((_, k) => k).sort((a, b) => (done[b].date > done[a].date ? 1 : done[b].date < done[a].date ? -1 : done[b].addedAt - done[a].addedAt));
    shown = 0;
    more();
  };

  const renderRecent = () => {
    const recent = lists.allRecent();
    body.innerHTML = `${header("Recently viewed", `<div class="lists-sub"><p class="list-count">${count(recent.length)}</p>${
      recent.length ? `<span class="lists-tools"><button type="button" class="text-button" data-l="clear">Clear</button></span>` : ""
    }</div>`)}
      ${
        recent.length
          ? `<div class="list-cards"></div>`
          : `<div class="empty"><h2 class="empty-title">No hikes viewed yet</h2><p class="empty-body">Open any hike from Explore or the map, and it shows up here for next time.</p></div>`
      }`;
    pending = recent.map((_, k) => k);
    shown = 0;
    more();
  };

  const render = (top = 0) => {
    if (closed) return;
    const v = view();
    pending = [];
    shown = 0;
    if (v.kind === "index") renderIndex();
    else if (v.kind === "list") renderList(v.id);
    else if (v.kind === "recent") renderRecent();
    else renderCompleted();
    fitNames(body);
    // Cards come a page at a time: draw enough of them to reach the old place.
    while (shown < pending.length && scroller.scrollHeight < top + scroller.clientHeight) more();
    scroller.scrollTop = top;
  };

  const rename = (id: string) => {
    const list = lists.listById(id);
    if (!list) return;
    const sheet = new Sheet("Rename list");
    sheet.body.innerHTML = `<label class="field"><span class="field-label">List name</span><input class="field-input" maxlength="${lists.MAX_LIST_NAME}" value="${esc(list.name)}" enterkeyhint="done" autocapitalize="words" autocorrect="on" autocomplete="off"></label>`;
    sheet.footer.innerHTML = `<button type="button" class="button button-primary" data-act="save">Save name</button>`;
    const input = sheet.body.querySelector<HTMLInputElement>("input")!;
    let saving = false;
    sheet.guard = () => saving || input.value !== input.defaultValue;
    const save = async () => {
      if (saving) return;
      if (!input.value.trim()) return needName(input);
      saving = true;
      try {
        await lists.renameList(id, input.value);
        sheet.close();
      } catch {
        saving = false;
        say("That name did not save. Try again.");
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      void save();
    });
    sheet.footer.querySelector("button")!.addEventListener("click", () => void save());
  };

  const remove = (id: string) => {
    const list = lists.listById(id);
    if (!list) return;
    const sheet = new Sheet(`Delete ${list.name}?`);
    sheet.body.innerHTML = `<p class="trail-msg">The list goes. Hikes saved in your other lists stay there.</p>`;
    sheet.footer.innerHTML = `<button type="button" class="button button-quiet" data-act="keep">Keep it</button><button type="button" class="button button-stop" data-act="delete">Delete list</button>`;
    let deleting = false;
    sheet.footer.addEventListener("click", async (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "keep") return sheet.close();
      if (act !== "delete" || deleting) return;
      deleting = true;
      try {
        await lists.deleteList(id);
        say("List deleted");
        sheet.closeThen(() => history.back()); // then out of the deleted list
      } catch {
        deleting = false;
        say("That did not save. Try again.");
      }
    });
  };

  layer.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement;
    const openRow = t.closest<HTMLElement>("[data-open]");
    if (openRow) {
      const id = openRow.dataset.open!;
      return push(id === "completed" ? { kind: "completed" } : id === "recent" ? { kind: "recent" } : { kind: "list", id });
    }
    const act = t.closest<HTMLElement>("[data-l]");
    if (!act) return;
    const v = view();
    if (act.dataset.l === "back") return history.back();
    if (act.dataset.l === "rename" && v.kind === "list") return rename(v.id);
    if (act.dataset.l === "delete" && v.kind === "list") return remove(v.id);
    if (act.dataset.l === "clear" && v.kind === "recent") {
      try {
        await lists.clearRecent();
        say("Recently viewed cleared");
      } catch {
        say("That did not save. Try again.");
      }
      return;
    }
    if (act.dataset.l === "undone") {
      const c = lists.allCompleted()[Number(act.dataset.k)];
      if (!c || undoing) return;
      undoing = true;
      try {
        const removed = await lists.unmarkDone(c.hikeId, c.date);
        say("Removed from Completed", () => void lists.restoreDone(removed).catch(() => say("That did not save. Try again.")));
      } catch {
        say("That did not save. Try again.");
      } finally {
        undoing = false;
      }
    }
  });
  layer.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = layer.querySelector<HTMLInputElement>(".new-list .field-input");
    if (!input) return;
    if (creating) return;
    const name = input.value;
    if (!name.trim()) return needName(input);
    creating = true;
    // Emptied first: the redraw that follows the write keeps whatever the field holds.
    input.value = "";
    try {
      await lists.createList(name);
      say("List created");
    } catch {
      input.value = name;
      say("That list did not save. Try again.");
    } finally {
      creating = false;
    }
  });
  scroller.addEventListener("scroll", () => {
    if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 800 && shown < pending.length) more();
  });
  let width = 0;
  const resize = new ResizeObserver(() => {
    if (body.clientWidth === width) return;
    width = body.clientWidth;
    refitNames(body);
  });
  resize.observe(body);
  // Any change to the lists (here, on a trail page, in a sheet) redraws the open view.
  const stopWatch = lists.onChange(() => {
    render(scroller.scrollTop);
    paintBookmarks();
  });

  try {
    await lists.load(); // every time Lists opens: the You tab may have written since
  } catch {
    say("Your lists could not be read. Try again in a moment.");
  }
  data = await exploreData;
  byId = hikeIndex(data?.hikes ?? []);
  render();
}
