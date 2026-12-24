// Cover photos on cards and pages. Which hikes and parks have one is read from the pack's photos
// file before the first card is drawn, so a card has its photo's room from the start and nothing
// jumps as pictures arrive. coverFor (shared/photos.ts) picks the picture.
import type { HikeSummary } from "../explore/search-data";
import * as lists from "../lists/user-data";
import { packs } from "../packs/loader";
import { coverFor, type Cover } from "../shared/photos";
import "./park.css";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type Listed = Record<string, Array<{ cover?: unknown }>>;
let hikeCovers: Listed = {};
let parkCovers: Listed = {};
const OWN = "Your photo";
const found = new Map<string, Promise<Cover | null>>();
/** Completed hikes known to have a photo of your own, so their cards keep room for it. */
const mine = new Set<string>();
let listening = false;

export type CoverHike = Pick<HikeSummary, "id" | "parkId" | "park">;

/** Your own picture of a hike. Loaded only when asked for. */
async function ownCover(h: CoverHike): Promise<Cover | null> {
  try {
    const { ownPhotoFor } = await import("../you/own-photo");
    const own = await ownPhotoFor(h.id);
    if (own) return { photo: { file: "", thumb: "", page: "", author: OWN, license: "" }, elsewhere: null, url: own.url };
  } catch {
    /* no photo of yours: the pack's picture stands */
  }
  return null;
}

/** Looks up your photos of completed hikes in the background, never holding up a list. */
async function findOwn(): Promise<void> {
  for (const c of lists.allCompleted()) if (c.trackId && !mine.has(c.hikeId) && (await ownCover({ id: c.hikeId, parkId: null, park: null }))) mine.add(c.hikeId);
}

export async function loadCoverIndex(): Promise<void> {
  found.clear();
  if (!listening) {
    listening = true;
    const again = () => {
      found.clear();
      mine.clear();
      void findOwn();
    };
    lists.onChange(again);
    window.addEventListener("sb-hike-saved", again);
  }
  void lists.load().then(findOwn).catch(() => {});
  try {
    const json = JSON.parse((await packs.file("photos")?.text()) ?? "{}");
    hikeCovers = json.hikes ?? {};
    parkCovers = json.parks ?? {};
  } catch {
    hikeCovers = {};
    parkCovers = {};
  }
}

const hasCover = (list: Listed, id: string | null) => Boolean(id && list[id]?.some((p) => p.cover));

/** The pack's picture for a hike or its park, looked up once. */
function packCover(h: CoverHike): Promise<Cover | null> {
  const key = `${h.id}|${h.parkId}`;
  let p = found.get(key);
  if (!p) found.set(key, (p = coverFor(packs, h).catch(() => null)));
  return p;
}

/**
 * Your own photo first, asked for on a hike's page and for completed hikes; then the pack's.
 * Your own is asked for every time (own-photo.ts keeps the answer until a recording changes), so
 * a deleted one is never held on to here.
 */
export async function coverOf(h: CoverHike, onPage = false): Promise<Cover | null> {
  const ask = Boolean(h.id) && (onPage || mine.has(h.id) || lists.completedFor(h.id).length > 0);
  return (ask ? await ownCover(h) : null) ?? packCover(h);
}

const isOwn = (c: Cover) => c.photo.author === OWN;

/** A long author name is cut short; the licence never is. */
const creditHtml = (c: Cover) =>
  `<span class="credit-author">${esc(c.photo.author)}</span>${c.photo.license ? `<span class="credit-license">, ${esc(c.photo.license)}</span>` : ""}`;

/** The room for a card's photo, or nothing when the pack holds none for this hike or its park. */
export function cardCoverHtml(h: CoverHike): string {
  if (!mine.has(h.id) && !hasCover(hikeCovers, h.id) && !hasCover(parkCovers, h.parkId)) return "";
  watch();
  return `<span class="card-cover" data-hike="${esc(h.id)}" data-park="${esc(h.parkId ?? "")}" data-park-name="${esc(h.park ?? "")}"></span>`;
}

let watching = false;
/** Fills each card's photo as it comes near the screen, whoever put the card there. */
function watch() {
  if (watching || typeof document === "undefined") return;
  watching = true;
  const near = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        near.unobserve(e.target);
        void fill(e.target as HTMLElement);
      }
    },
    { rootMargin: "400px" },
  );
  const seen = new WeakSet<Element>();
  const scan = () => {
    for (const el of document.querySelectorAll(".card-cover"))
      if (!seen.has(el)) {
        seen.add(el);
        near.observe(el);
      }
  };
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  queueMicrotask(scan);
}

async function fill(slot: HTMLElement) {
  const d = slot.dataset;
  const hike = { id: d.hike!, parkId: d.park || null, park: d.parkName || null };
  paint(slot, hike, await coverOf(hike));
}

/** Draws a card's photo. One of yours that will not load gives way to the pack's. */
function paint(slot: HTMLElement, hike: CoverHike, c: Cover | null) {
  if (!c?.url) return slot.remove();
  const img = new Image();
  img.alt = "";
  img.addEventListener("error", () => {
    if (!isOwn(c)) return slot.remove();
    void packCover(hike).then((other) => paint(slot, hike, other));
  });
  img.src = c.url;
  slot.innerHTML = `<span class="cover-credit">${c.elsewhere ? `<span>Elsewhere in ${esc(c.elsewhere)}</span>` : ""}<span class="credit-line">${creditHtml(c)}</span></span>`;
  slot.prepend(img);
}

/** A page's photo, with its author and licence linked to where it came from. */
function pageCoverHtml(c: Cover, elsewhere: boolean): string {
  const text = creditHtml(c);
  return `<figure class="page-cover"><img src="${esc(c.url!)}" alt=""><figcaption>${
    elsewhere && c.elsewhere ? `<span>Elsewhere in ${esc(c.elsewhere)}</span>` : ""
  }${c.photo.page ? `<a class="credit-line" href="${esc(c.photo.page)}" target="_blank" rel="noopener">${text}</a>` : `<span class="credit-line">${text}</span>`}</figcaption></figure>`;
}

/** The pack's small picture at once; the larger one takes its place when the network gives it. */
export function showPageCover(box: HTMLElement, c: Cover | null, hike: CoverHike, elsewhere = true): void {
  if (!c?.url) return void (box.innerHTML = "");
  box.innerHTML = pageCoverHtml(c, elsewhere);
  const img = box.querySelector("img")!;
  const failed = () => {
    if (!isOwn(c)) return void (box.innerHTML = "");
    void packCover(hike).then((other) => showPageCover(box, other, hike, elsewhere));
  };
  img.addEventListener("error", failed, { once: true });
  if (!c.photo.thumb || !navigator.onLine) return;
  const large = new Image();
  large.addEventListener("load", () => (img.src = large.src));
  large.src = c.photo.thumb;
}
