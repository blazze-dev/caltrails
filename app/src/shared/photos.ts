// Commons photos the pipeline found near a hike or in a park (pipeline/build-photos.mjs). The
// photos file holds links and credits, and the covers file a small image of the first of each, so
// a cover shows offline. The larger pictures need a connection, and one that does not load removes
// itself. Used by the trail page and the recap on a matched hike page, so the credit line stays in
// one place.
import type { Packs } from "../packs/loader";

export type Photo = {
  file: string;
  thumb: string;
  page: string;
  author: string;
  license: string;
  licenseUrl?: string | null;
  distM?: number;
  /** [offset, length] of its small image in the pack's covers file. */
  cover?: [number, number];
};
export type Cover = { photo: Photo; elsewhere: string | null; url: string | null };
type Index = { hikes: Record<string, Photo[]>; parks: Record<string, Photo[]> };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

let photoIndex: { file: Blob; all: Promise<Index> } | null = null;

function indexOf(file: Blob): Promise<Index> {
  if (photoIndex?.file !== file)
    photoIndex = {
      file,
      all: file
        .text()
        .then((t) => {
          const j = JSON.parse(t);
          return { hikes: j.hikes ?? {}, parks: j.parks ?? {} };
        })
        .catch(() => ({ hikes: {}, parks: {} })),
    };
  return photoIndex.all;
}

/** The photos for one hike id from the pack's photos file, or none when the pack has no such file. */
export function photosForHike(file: Blob | null, id: string): Promise<Photo[]> {
  if (!file) return Promise.resolve([]);
  return indexOf(file).then((all) => all.hikes[id] ?? []);
}

/** The photos of one park, or none. */
export function photosForPark(file: Blob | null, parkId: string): Promise<Photo[]> {
  if (!file) return Promise.resolve([]);
  return indexOf(file).then((all) => all.parks[parkId] ?? []);
}

// One object URL per image of the covers file in use, so a list that redraws makes no new ones.
let urls: { file: Blob; made: Map<number, string> } | null = null;

function coverUrl(file: Blob | null, at: [number, number] | undefined): string | null {
  if (!file || !at || at[0] + at[1] > file.size) return null;
  if (urls?.file !== file) {
    urls?.made.forEach((u) => URL.revokeObjectURL(u));
    urls = { file, made: new Map() };
  }
  let url = urls.made.get(at[0]);
  if (!url) urls.made.set(at[0], (url = URL.createObjectURL(file.slice(at[0], at[0] + at[1], "image/webp"))));
  return url;
}

/**
 * Own photo first, then the hike's, then one from its park with `elsewhere` set to the park's name.
 * `url` is an object URL from the pack, so it shows offline. Null when there is none.
 * `own` is the hiker's own picture of this hike, ready to show; no screen passes it yet, since
 * the photos of a recorded track are not looked up by hike.
 */
export async function coverFor(
  packs: Packs,
  hike: { id: string; parkId: string | null; park: string | null },
  own?: { photo: Photo; url: string } | null,
): Promise<Cover | null> {
  if (own) return { photo: own.photo, elsewhere: null, url: own.url };
  const file = packs.file("photos");
  if (!file) return null;
  const all = await indexOf(file);
  const mine = all.hikes[hike.id]?.[0];
  const photo = mine ?? (hike.parkId ? all.parks[hike.parkId]?.[0] : undefined);
  if (!photo) return null;
  return { photo, elsewhere: mine ? null : hike.park, url: coverUrl(packs.file("covers"), photo.cover) };
}

/**
 * The strip under a page's cover: the hike's own photos, or its park's when it has none, without
 * the one already shown at the top. `park` says which they are, so the page can be honest.
 */
export async function photosBelow(file: Blob | null, id: string | null, parkId: string | null, top: string | undefined): Promise<{ list: Photo[]; park: boolean }> {
  const own = id ? await photosForHike(file, id) : [];
  const park = !own.length && parkId !== null;
  const all = park ? await photosForPark(file, parkId) : own;
  return { list: all.filter((p) => p.file !== top), park };
}

/** The section that holds the strip, or nothing without a photo. `where` ends its credit line. */
export function photosSection(list: Photo[], heading: string, where: string): string {
  if (!list.length) return "";
  return `<section class="trail-section"><h2 class="trail-h2">${heading}</h2>${photoStripHtml(list)}<p class="trail-meta">From Wikimedia Commons, taken ${where}</p></section>`;
}

/** The sideways strip, each picture with its author and licence as a link to its Commons page. */
function photoStripHtml(list: Photo[]): string {
  return `<ul class="photo-strip">${list
    .map(
      (p) => `<li><figure class="photo"><img src="${esc(p.thumb)}" alt="" loading="lazy" decoding="async">
        <figcaption><a href="${esc(p.page)}" target="_blank" rel="noopener">${esc(p.author)}, ${esc(p.license)}</a></figcaption></figure></li>`,
    )
    .join("")}</ul>`;
}

/** Removes a picture that fails to load; `onEmpty` runs when the last one has gone. */
export function dropBrokenPhotos(root: ParentNode, onEmpty: () => void): void {
  root.querySelectorAll<HTMLImageElement>(".photo img").forEach((img) =>
    img.addEventListener("error", () => {
      img.closest("li")?.remove();
      if (!root.querySelector(".photo-strip li")) onEmpty();
    }),
  );
}
