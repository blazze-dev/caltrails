// Commons photos the pipeline found near a hike (pipeline/build-photos.mjs). The pack holds links
// and credits; the images need a connection, and a picture that does not load removes itself.
// Used by the trail page and the recap on a matched hike page, so the credit line stays in one place.

export type Photo = { file: string; thumb: string; page: string; author: string; license: string };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

let photoIndex: { file: Blob; hikes: Promise<Record<string, Photo[]>> } | null = null;

/** The photos for one hike id from the pack's photos file, or none when the pack has no such file. */
export function photosForHike(file: Blob | null, id: string): Promise<Photo[]> {
  if (!file) return Promise.resolve([]);
  if (photoIndex?.file !== file)
    photoIndex = { file, hikes: file.text().then((t) => JSON.parse(t).hikes ?? {}).catch(() => ({})) };
  return photoIndex.hikes.then((all) => all[id] ?? []);
}

/** The sideways strip, each picture with its author and licence as a link to its Commons page. */
export function photoStripHtml(list: Photo[]): string {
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
