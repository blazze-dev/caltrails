// The Filters sheet, shared by Explore and the Map tab. It edits a draft of `current`; the button
// shows how many hikes the draft would show (`countFor`), and Show hands the draft to `apply`.
import { formatNumber, getUnits } from "../shared";
import { Sheet } from "../sheet";
import { ATTRACTION_OPTIONS, DIFFICULTY_OPTIONS, SHAPE_OPTIONS, emptyFilters, ranges, type Filters } from "./filters";

/** The on or off filters, each one chip. */
type Toggle = "dogs" | "kids" | "stroller" | "wheelchair" | "shaded";

export function openFilterSheet(current: Filters, countFor: (f: Filters) => number, apply: (f: Filters) => void, onClose: () => void = () => {}) {
  const draft: Filters = structuredClone(current);
  const r = ranges(getUnits());
  const sheet = new Sheet("Filters", onClose);
  const group = (title: string, key: string, options: Array<{ id: string; label: string }>, single = false) =>
    `<fieldset class="filter-group"><legend class="filter-title">${title}</legend><div class="filter-chips">${options
      .map((o) => `<button type="button" class="fchip" data-key="${key}" data-id="${o.id}" ${single ? 'data-single="1"' : ""} aria-pressed="false">${o.label}</button>`)
      .join("")}</div></fieldset>`;
  sheet.body.innerHTML = [
    group("Distance from you", "within", r.within, true),
    group("Length", "length", r.length),
    group("Climb", "climb", r.climb),
    group("Time", "time", r.time),
    group("Difficulty", "difficulty", DIFFICULTY_OPTIONS),
    // "Lollipop" is trail jargon: say what the shape is.
    group("Route type", "shape", SHAPE_OPTIONS.map((o) => (o.id === "lollipop" ? { ...o, label: "Loop with a stem" } : o))),
    group("Sights along the way", "attractions", ATTRACTION_OPTIONS),
    group("Shade", "suits", [{ id: "shaded", label: "Mostly shaded" }]),
    group("Suits", "suits", [
      { id: "dogs", label: "Dogs allowed" },
      { id: "kids", label: "Kids" },
      { id: "stroller", label: "Strollers" },
      { id: "wheelchair", label: "Wheelchairs" },
    ]),
  ].join("");
  sheet.footer.innerHTML = `<button type="button" class="button button-quiet" data-act="reset">Clear all</button><button type="button" class="button button-primary" data-act="apply"></button>`;
  const applyButton = sheet.footer.querySelector<HTMLButtonElement>('[data-act="apply"]')!;
  const paint = () => {
    for (const b of sheet.body.querySelectorAll<HTMLButtonElement>(".fchip")) {
      const key = b.dataset.key!;
      const id = b.dataset.id!;
      const on =
        key === "suits" ? Boolean(draft[id as Toggle]) : key === "within" ? draft.within === id : (draft[key as "length"] as string[]).includes(id);
      b.setAttribute("aria-pressed", String(on));
    }
    const n = countFor(draft);
    applyButton.textContent = n === 0 ? "No hikes match" : `Show ${formatNumber(n)} ${n === 1 ? "hike" : "hikes"}`;
    applyButton.dataset.count = String(n);
  };
  sheet.body.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".fchip");
    if (!b) return;
    const key = b.dataset.key!;
    const id = b.dataset.id!;
    if (key === "suits") {
      const k = id as Toggle;
      draft[k] = !draft[k];
    } else if (key === "within") draft.within = draft.within === id ? null : id;
    else {
      const list = draft[key as "length"] as string[];
      const at = list.indexOf(id);
      if (at >= 0) list.splice(at, 1);
      else list.push(id);
    }
    paint();
  });
  sheet.footer.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]")?.dataset.act;
    if (act === "reset") {
      Object.assign(draft, emptyFilters());
      paint();
    } else if (act === "apply") {
      apply(draft);
      sheet.close();
    }
  });
  paint();
}
