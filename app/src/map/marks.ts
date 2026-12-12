// One set of marks for every map that shows a hike (Phase 3 board): start, finish, waypoint and
// photo, the same on the live screen and on a hike page. Told apart by shape first, so they hold
// in light and dark and for anyone who cannot tell the colours apart:
//   start     a filled ink dot with a paper ring
//   finish    a chequered square, ink and paper, with a paper ring
//   waypoint  a diamond in the track colour with a paper ring
//   photo     a camera body in the track colour with a paper lens, and a paper ring
// Drawn on a canvas at twice the size and added as map images, so no sprite or font is needed;
// added again after every style load, in the colours of the scheme on screen.
import type { Map, SymbolLayerSpecification } from "maplibre-gl";

export type MarkKind = "start" | "finish" | "waypoint" | "photo";
export const MARK_KINDS: readonly MarkKind[] = ["start", "finish", "waypoint", "photo"];

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const PX = 2; // pixel ratio of the images
const SIZE = 26; // logical px

function draw(kind: MarkKind): ImageData {
  const ink = css("--ink");
  const paper = css("--paper");
  const track = css("--map-track");
  const c = new OffscreenCanvas(SIZE * PX, SIZE * PX);
  const g = c.getContext("2d")!;
  g.scale(PX, PX);
  const mid = SIZE / 2;
  g.lineJoin = "round";
  if (kind === "start") {
    g.beginPath();
    g.arc(mid, mid, 9, 0, Math.PI * 2);
    g.fillStyle = paper;
    g.fill();
    g.beginPath();
    g.arc(mid, mid, 6.5, 0, Math.PI * 2);
    g.fillStyle = ink;
    g.fill();
  } else if (kind === "finish") {
    const half = 7;
    g.fillStyle = paper;
    g.fillRect(mid - half - 2.5, mid - half - 2.5, (half + 2.5) * 2, (half + 2.5) * 2);
    const cell = (half * 2) / 3;
    for (let r = 0; r < 3; r++)
      for (let k = 0; k < 3; k++) {
        g.fillStyle = (r + k) % 2 ? paper : ink;
        g.fillRect(mid - half + k * cell, mid - half + r * cell, cell, cell);
      }
    g.strokeStyle = ink;
    g.lineWidth = 1.5;
    g.strokeRect(mid - half, mid - half, half * 2, half * 2);
  } else if (kind === "waypoint") {
    const d = 9;
    const diamond = (r: number) => {
      g.beginPath();
      g.moveTo(mid, mid - r);
      g.lineTo(mid + r, mid);
      g.lineTo(mid, mid + r);
      g.lineTo(mid - r, mid);
      g.closePath();
    };
    diamond(d + 3);
    g.fillStyle = paper;
    g.fill();
    diamond(d);
    g.fillStyle = track;
    g.fill();
  } else {
    const w = 18;
    const h = 13;
    const body = (grow: number) => {
      g.beginPath();
      g.roundRect(mid - w / 2 - grow, mid - h / 2 + 1 - grow, w + grow * 2, h + grow * 2, 3 + grow);
    };
    body(2.5);
    g.fillStyle = paper;
    g.fill();
    // The viewfinder bump on top, then the body.
    g.fillStyle = paper;
    g.fillRect(mid - 4.5, mid - h / 2 - 3.5, 9, 4);
    g.fillStyle = track;
    g.fillRect(mid - 3, mid - h / 2 - 1.5, 6, 3);
    body(0);
    g.fillStyle = track;
    g.fill();
    g.beginPath();
    g.arc(mid, mid + 1, 3.8, 0, Math.PI * 2);
    g.fillStyle = paper;
    g.fill();
  }
  return g.getImageData(0, 0, SIZE * PX, SIZE * PX);
}

/** Adds (or replaces) the four mark images in the scheme on screen. Call on every style load. */
export function addMarkImages(map: Map): void {
  for (const kind of MARK_KINDS) {
    const id = `sb-mark-${kind}`;
    if (map.hasImage(id)) map.removeImage(id);
    map.addImage(id, draw(kind), { pixelRatio: PX });
  }
}

/** A symbol layer drawing a GeoJSON source's points by their `kind` property. */
export function markLayer(id: string, source: string): SymbolLayerSpecification {
  return {
    id,
    type: "symbol",
    source,
    layout: {
      "icon-image": ["concat", "sb-mark-", ["get", "kind"]],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      // Later marks over earlier ones; a photo or waypoint over the start and finish.
      "symbol-sort-key": ["match", ["get", "kind"], "start", 0, "finish", 1, "waypoint", 2, 3],
    },
  };
}
