// "Save to a list": a sheet with a row per list, Saved first, each switched on or off at once,
// and a new list made on the spot. Opened from a card's bookmark and from the trail page.
import { needName } from "./field-note";
import { fitNames, refitNames } from "../explore/card";
import { Sheet } from "../sheet";
import * as lists from "./user-data";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const CHECK = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;

/** Keeps every card's bookmark in step with the lists. */
export function watchBookmarks() {
  lists.onChange(paintBookmarks);
}
export function paintBookmarks(scope: ParentNode = document) {
  for (const b of scope.querySelectorAll<HTMLElement>(".card-save[data-hike]")) b.setAttribute("aria-pressed", String(lists.isSaved(b.dataset.hike!)));
}

export async function openSaveSheet(hike: { id: string; name: string }, onError: (text: string) => void) {
  await lists.load().catch(() => {}); // never a cached copy: another tab may have written since
  const sheet = new Sheet("Save to a list");
  sheet.body.innerHTML = `<div class="save-rows" role="group" aria-label="Lists"></div>
    <form class="new-list" autocomplete="off"><label class="field"><span class="field-label">New list</span>
      <span class="new-list-row"><input class="field-input" name="name" maxlength="${lists.MAX_LIST_NAME}" placeholder="Name it, then add" enterkeyhint="done" autocapitalize="words" autocorrect="on" autocomplete="off"><button type="submit" class="button button-quiet">Add</button></span></label></form>`;
  const rows = sheet.body.querySelector<HTMLElement>(".save-rows")!;
  let width = 0;
  new ResizeObserver(() => {
    if (rows.clientWidth === width) return;
    width = rows.clientWidth;
    refitNames(rows);
  }).observe(rows);
  const input = sheet.body.querySelector<HTMLInputElement>(".new-list .field-input")!;
  let adding = false;
  // A typed name is not lost to a stray tap or Back; Done and Close still close.
  sheet.guard = () => adding || input.value.trim() !== "";
  const paint = () => {
    rows.innerHTML = lists
      .allLists()
      .map(
        (l) =>
          `<button type="button" class="save-row" role="checkbox" aria-checked="${lists.inList(l.id, hike.id)}" data-list="${esc(l.id)}"><span class="save-box">${CHECK}</span><span class="save-name fit-line" data-min="12">${esc(l.name)}</span></button>`,
      )
      .join("");
    fitNames(rows);
  };
  sheet.footer.innerHTML = `<button type="button" class="button button-primary" data-act="done">Done</button>`;
  sheet.footer.querySelector("button")!.addEventListener("click", () => sheet.close());
  sheet.body.addEventListener("click", async (e) => {
    const row = (e.target as HTMLElement).closest<HTMLButtonElement>(".save-row");
    if (!row) return;
    const on = row.getAttribute("aria-checked") !== "true";
    row.setAttribute("aria-checked", String(on));
    try {
      await lists.setInList(row.dataset.list!, hike, on);
      paint();
    } catch {
      row.setAttribute("aria-checked", String(!on));
      onError("That did not save. Try again.");
    }
  });
  sheet.body.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (adding) return;
    if (!input.value.trim()) return needName(input);
    adding = true;
    try {
      const id = await lists.createList(input.value);
      await lists.setInList(id, hike, true);
      input.value = "";
      paint();
    } catch {
      onError("That list did not save. Try again.");
    } finally {
      adding = false;
    }
  });
  paint();
}
