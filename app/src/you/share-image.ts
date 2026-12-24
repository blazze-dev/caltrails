// The share card: a picture of one hike, drawn on a canvas on the phone and handed to Android's
// share sheet. It asks the network for nothing, so it works with no signal. The card has its own
// plain ground and ink (7:1 and better), the same in every theme, because it is read elsewhere.
import { Capacitor } from "@capacitor/core";
import { Library } from "../shared/library";
import { distanceParts, elevationParts, formatDuration, joinParts } from "../shared/units";

export type ShareCard = {
  title: string; place: string | null;
  lines: [number, number][][];
  km: number; climbM: number | null; timeS: number | null; dateMs: number | null;
};

const W = 1080;
const H = 1350;
const PAD = 72;
const GROUND = "#f6f3ea";
const INK = "#161a17";
const ROUTE = "#0f4a33";
const FONT = 'Roboto, system-ui, -apple-system, "Segoe UI", sans-serif';
const DATE = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });
const MAP = { x: PAD, y: 310, w: W - 2 * PAD, h: 720 };

/** The recorder plugin's picture share (RecorderPlugin.kt). */
type ImageShare = { shareImage(options: { name: string; base64: string; title?: string }): Promise<{ shared: boolean }> };

/** The figures under the route, in the units on screen. An unknown one is left out. */
export function cardFigures(card: ShareCard): Array<{ label: string; value: string }> {
  const out = [{ label: "Distance", value: joinParts(distanceParts(card.km * 1000)) }];
  if (card.climbM !== null) out.push({ label: "Climb", value: joinParts(elevationParts(card.climbM)) });
  if (card.timeS !== null) out.push({ label: "Time", value: formatDuration(card.timeS) });
  return out;
}

/** Each line as points inside the box, north up, one scale both ways, centred. */
export function fitLines(lines: ShareCard["lines"], box: { x: number; y: number; w: number; h: number }, pad = 48): [number, number][][] {
  const all = lines.flat();
  if (!all.length) return [];
  const k = Math.cos((all.reduce((a, p) => a + p[1], 0) / all.length) * (Math.PI / 180));
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [lon, lat] of all) {
    x0 = Math.min(x0, lon * k);
    x1 = Math.max(x1, lon * k);
    y0 = Math.min(y0, lat);
    y1 = Math.max(y1, lat);
  }
  const scale = Math.min((box.w - 2 * pad) / Math.max(x1 - x0, 1e-9), (box.h - 2 * pad) / Math.max(y1 - y0, 1e-9));
  const ox = box.x + (box.w - (x1 - x0) * scale) / 2;
  const oy = box.y + (box.h - (y1 - y0) * scale) / 2;
  return lines.map((l) => l.map(([lon, lat]) => [ox + (lon * k - x0) * scale, oy + (y1 - lat) * scale] as [number, number]));
}

/** One line of text: set smaller down to `min`, then cut after a whole word. */
function text(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, max: number, size: number, min: number, weight = 400) {
  const font = (s: number) => `${weight} ${s}px ${FONT}`;
  let s = size;
  ctx.font = font(s);
  while (s > min && ctx.measureText(value).width > max) ctx.font = font((s -= 2));
  let shown = value;
  const words = value.split(/\s+/);
  while (words.length > 1 && ctx.measureText(shown).width > max) {
    words.pop();
    shown = `${words.join(" ")}\u2026`;
  }
  ctx.fillText(shown, x, y, max);
}

export function drawCard(canvas: HTMLCanvasElement, card: ShareCard): void {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The picture could not be drawn");
  ctx.fillStyle = GROUND;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = INK;
  ctx.textBaseline = "alphabetic";
  const wide = W - 2 * PAD;
  text(ctx, card.title, PAD, 156, wide, 76, 48, 700);
  if (card.place) text(ctx, card.place, PAD, 228, wide, 44, 34);

  const lines = fitLines(card.lines, MAP).filter((l) => l.length > 1);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = ROUTE;
  ctx.lineWidth = 12;
  for (const l of lines) {
    ctx.beginPath();
    l.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
  // Start (a ring) and finish (a dot).
  const first = lines[0]?.[0];
  const last = lines[lines.length - 1]?.at(-1);
  const dot = (p: [number, number], r: number, fill: string) => {
    ctx.beginPath();
    ctx.arc(p[0], p[1], r, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = INK;
    ctx.stroke();
  };
  if (last) dot(last, 18, INK);
  if (first) dot(first, 18, GROUND);

  ctx.fillStyle = INK;
  ctx.fillRect(PAD, 1064, wide, 3);
  const figures = cardFigures(card);
  const col = wide / figures.length;
  figures.forEach((f, i) => {
    text(ctx, f.label, PAD + i * col, 1124, col - 24, 34, 28);
    text(ctx, f.value, PAD + i * col, 1192, col - 24, 60, 40, 700);
  });
  if (card.dateMs !== null) text(ctx, DATE.format(card.dateMs), PAD, 1288, wide * 0.6, 36, 30);
  ctx.textAlign = "right";
  text(ctx, "CalTrails", W - PAD, 1288, wide * 0.35, 36, 30, 700);
  ctx.textAlign = "left";
}

const fileName = (title: string) => `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "hike"}.png`;

/** Draws the card on the phone and opens Android's share sheet. Works offline. */
export async function shareCard(card: ShareCard): Promise<void> {
  const canvas = document.createElement("canvas");
  await document.fonts?.ready;
  drawCard(canvas, card);
  const url = canvas.toDataURL("image/png");
  const name = fileName(card.title);
  if (Capacitor.getPlatform() !== "web") {
    await (Library as unknown as ImageShare).shareImage({ name, base64: url.slice(url.indexOf(",") + 1), title: card.title });
    return;
  }
  // In a browser (development and the headless gates): the browser's share, else a download.
  const file = new File([await (await fetch(url)).blob()], name, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file], title: card.title });
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
}
