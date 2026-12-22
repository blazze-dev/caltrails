// The region pack's state as a screen block: copying with progress, ready, or what went wrong.
// Explore shows it until job 2.9's list arrives; the Map tab shows it until the pack is ready.
import { ICONS } from "../icons";
import type { FileProgress, Packs, PackState } from "./loader";

const KIND_LABEL: Record<string, string> = {
  base: "Basemap",
  trails: "Trails",
  terrain: "Terrain",
  hikes: "Hike index",
  search: "Hike search",
  geometry: "Hike routes",
  graph: "Trail network",
  places: "Places",
  photos: "Trail photos",
};

// The region's display name, never its bare id: a pack built before names were set has name === id.
const regionTitle = (m: { id?: string; name: string }) => (m.name && m.name !== m.id ? `<h2 class="pack-title">${esc(m.name)}</h2>` : "");

export const kindLabel = (f: { kind: string; name: string }) => KIND_LABEL[f.kind] ?? f.name;

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function fileStatus(f: FileProgress): string {
  if (f.status === "ready") return `<span class="pack-file-state is-done">${ICONS.check}<span>Done</span></span>`;
  if (f.status === "copying") return `<span class="pack-file-state">${Math.floor((100 * f.done) / Math.max(1, f.bytes))}%</span>`;
  if (f.status === "checking") return `<span class="pack-file-state">Checking</span>`;
  if (f.status === "failed") return `<span class="pack-file-state is-failed">Failed</span>`;
  return `<span class="pack-file-state">Waiting</span>`;
}

function builtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" });
}

/** `update`: the problem is with a newer map, and the one already on the phone still works. */
export function renderPackState(el: HTMLElement, state: PackState, packs: Packs, actions: { openMap?: () => void; update?: boolean } = {}) {
  el.dataset.phase = state.phase;
  const retry = (label: string) => `<button type="button" class="button button-primary" data-act="retry">${label}</button>`;
  const problem = (title: string, body: string, button: string) =>
    `<div class="pack-problem">${ICONS.alert}<h2 class="pack-title">${esc(title)}</h2></div><p class="pack-lede">${esc(body)}</p>${retry(button)}`;

  if (state.phase === "checking") {
    el.innerHTML = `<p class="pack-lede" aria-busy="true">Checking the maps on this phone</p>`;
  } else if (state.phase === "copying") {
    const pct = Math.floor((100 * state.done) / Math.max(1, state.total));
    el.innerHTML = `
      ${regionTitle(state.manifest)}
      <p class="pack-lede">Copying the maps to this phone</p>
      <div class="meter" role="progressbar" aria-label="Maps copied" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
        <div class="meter-fill" style="transform:scaleX(${(pct / 100).toFixed(4)})"></div>
      </div>
      <p class="pack-count">${formatBytes(state.done)} of ${formatBytes(state.total)}</p>
      <ul class="pack-files">${state.files
        .map((f) => `<li><span class="pack-file-name">${esc(kindLabel(f))}</span><span class="pack-file-size">${formatBytes(f.bytes)}</span>${fileStatus(f)}</li>`)
        .join("")}</ul>`;
  } else if (state.phase === "ready") {
    const total = state.manifest.files.reduce((n, f) => n + f.bytes, 0);
    const built = builtDate(state.manifest.built);
    el.innerHTML = `
      ${regionTitle(state.manifest)}
      <p class="pack-lede">Ready offline, ${formatBytes(total)} on this phone</p>
      ${built ? `<p class="pack-meta">Maps built ${esc(built)}</p>` : ""}
      ${actions.openMap ? `<button type="button" class="button button-primary" data-act="map">Open the map</button>` : ""}`;
  } else if (state.phase === "missing") {
    el.innerHTML = problem("No maps on this phone", "Put the region files in the app's packs folder, then check again.", "Check again");
  } else if (state.phase === "space") {
    el.innerHTML = actions.update
      ? problem(
          "The map update needs space",
          // A write refused while the estimate still shows room: figures would contradict the title.
          state.free === null || state.free >= state.need
            ? "The old map still works. Free some space on this phone, then check again."
            : `The old map still works. The update needs ${formatBytes(state.need)} and this phone has ${formatBytes(Math.max(0, state.free))} free.`,
          "Check again",
        )
      : problem(
          "Not enough space",
          state.free === null
            ? "The phone ran out of space while copying the maps. Free some space on it, then check again."
            : `The maps need ${formatBytes(state.need)} more and this phone has ${formatBytes(Math.max(0, state.free))} free.`,
          "Check again",
        );
  } else if (state.phase === "failed") {
    const name = state.file ? kindLabel(state.file) : "A map file";
    el.innerHTML =
      state.reason === "checksum"
        ? problem(`${name} did not copy cleanly`, "The copy did not match the region file, so it was deleted.", "Copy again")
        : state.reason === "storage" && actions.update
          ? problem("The map update stopped", "The phone's storage gave an error. The old map still works.", "Check again")
          : state.reason === "storage"
            ? problem("The maps could not be opened", "The phone's storage gave an error. Check again, and restart the phone if it keeps happening.", "Check again")
            : problem(`Copying ${name.toLowerCase()} stopped`, "The region file could not be read from the packs folder.", "Try again");
  }
  const again = el.querySelector<HTMLButtonElement>('[data-act="retry"]');
  again?.addEventListener("click", () => {
    if (again.getAttribute("aria-busy") === "true") return;
    const label = again.textContent;
    again.setAttribute("aria-busy", "true");
    again.textContent = "Checking";
    // A check can answer the same within a frame: hold the word long enough to be seen.
    window.setTimeout(() => {
      void packs.load().finally(() => {
        again.removeAttribute("aria-busy");
        again.textContent = label;
      });
    }, 600);
  });
  el.querySelector<HTMLButtonElement>('[data-act="map"]')?.addEventListener("click", () => actions.openMap?.());
}
