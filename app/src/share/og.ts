// og.png, the preview card a chat shows for a recap link: 1200 x 630, drawn on the phone with no
// network. The app's light map of the hike from the recap's own tiles (an offscreen MapLibre
// map), the track on it, then a 2D canvas adds the title, the date and three numbers in the
// app's type (Trailhead: Roboto 700 for titles and numbers, the body face for units and labels).
import { Map as MapLibre, addProtocol, getWorkerUrl, removeProtocol, setWorkerUrl, type GeoJSONSourceSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { distanceParts, elevationParts, formatDuration, type Parts } from "../shared/units";
import { CREDITS, LIMITS, OG_SIZE, type HikeJson } from "./format";
import { recapStyle, template, terrainTile, trackLayers, type HeightCache } from "./map";

const PROTOCOL = "sbrecap";
const PANEL = 540;
const PAD = 56;
const INK = "#17231c"; // 16.2:1 on paper
const INK_2 = "#3d4a42"; // 9.3:1 on paper
const PAPER = "#ffffff";
const BODY = "system-ui, Roboto, sans-serif";

let display: Promise<string> | null = null;
/** The display face, loaded once from the app's own copy (themes.gen.css declares the same file). */
function displayFace(): Promise<string> {
  display ??= (async () => {
    try {
      const face = new FontFace("SB Roboto", `url(${new URL("fonts/roboto-700.woff2", document.baseURI).href})`, { weight: "700" });
      document.fonts.add(await face.load());
      return '"SB Roboto", Roboto, sans-serif';
    } catch {
      return "Roboto, system-ui, sans-serif";
    }
  })();
  return display;
}

/**
 * Words into at most `max` lines of `width` px; the last line ends in an ellipsis if cut. Words
 * come from Intl.Segmenter, so a title in a language written without spaces breaks between words.
 */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number, locale?: string): { lines: string[]; cut: boolean } {
  let pieces: string[];
  try {
    pieces = [...new Intl.Segmenter(locale, { granularity: "word" }).segment(text)].map((s) => s.segment);
  } catch {
    pieces = text.split(/(\s+)/);
  }
  const lines: string[] = [];
  let line = "";
  let i = 0;
  for (; i < pieces.length; i++) {
    const next = line + pieces[i];
    if (!line.trim() || ctx.measureText(next.trimEnd()).width <= width) line = next;
    else {
      lines.push(line.trim());
      if (lines.length === max) break;
      line = pieces[i].trimStart();
    }
  }
  if (lines.length < max && line.trim()) {
    lines.push(line.trim());
    i = pieces.length;
  }
  const cut = i < pieces.length || lines.some((l) => ctx.measureText(l).width > width);
  if (cut) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1).trimEnd();
    lines[lines.length - 1] = `${last}…`;
  }
  return { lines, cut };
}

type Stat = { parts: Parts[]; label: string };

/** "1 h 52 min" as number and unit pairs, so the numbers take the display face. */
function durationParts(seconds: number): Parts[] {
  const tokens = formatDuration(seconds).split(/[\s ]+/);
  const out: Parts[] = [];
  for (let i = 0; i < tokens.length; i += 2) out.push({ value: tokens[i], unit: tokens[i + 1] ?? "" });
  return out;
}

function drawStats(ctx: CanvasRenderingContext2D, face: string, stats: Stat[], x: number, y: number, width: number): void {
  let size = 44;
  const unitSize = (s: number) => Math.round(s * 0.52);
  const gap = 30;
  const widthOf = (st: Stat, s: number) => {
    let w = 0;
    st.parts.forEach((p, i) => {
      ctx.font = `700 ${s}px ${face}`;
      w += ctx.measureText(p.value).width;
      ctx.font = `400 ${unitSize(s)}px ${BODY}`;
      if (p.unit) w += ctx.measureText(` ${p.unit}`).width;
      if (i < st.parts.length - 1) w += ctx.measureText(" ").width;
    });
    ctx.font = `400 20px ${BODY}`;
    return Math.max(w, ctx.measureText(st.label).width);
  };
  while (size > 28 && stats.reduce((s, st) => s + widthOf(st, size), 0) + gap * (stats.length - 1) > width) size -= 2;
  let cx = x;
  for (const st of stats) {
    const w = widthOf(st, size);
    let px = cx;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = INK;
    st.parts.forEach((p, i) => {
      ctx.font = `700 ${size}px ${face}`;
      ctx.fillText(p.value, px, y);
      px += ctx.measureText(p.value).width;
      ctx.font = `400 ${unitSize(size)}px ${BODY}`;
      if (p.unit) {
        ctx.fillText(` ${p.unit}`, px, y);
        px += ctx.measureText(` ${p.unit}`).width;
      }
      if (i < st.parts.length - 1) px += ctx.measureText(" ").width;
    });
    ctx.font = `400 20px ${BODY}`;
    ctx.fillStyle = INK_2;
    ctx.fillText(st.label, cx, y + 32);
    cx += w + gap;
  }
}

/** Distance along, height up: the walked fill (--walked) under a 2 px ridge in --bar. */
function drawProfile(ctx: CanvasRenderingContext2D, hike: HikeJson, x: number, y: number, w: number, h: number): void {
  const rows = hike.track.filter((r) => r[2] != null);
  if (rows.length < 2) return;
  const total = hike.track[hike.track.length - 1][4] || 1;
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rows) {
    lo = Math.min(lo, r[2]!);
    hi = Math.max(hi, r[2]!);
  }
  const span = Math.max(hi - lo, 30);
  const mid = (hi + lo) / 2;
  const px = (d: number) => x + (d / total) * w;
  const py = (e: number) => y + h - ((e - (mid - span / 2)) / span) * h;
  ctx.beginPath();
  rows.forEach((r, i) => (i ? ctx.lineTo(px(r[4]), py(r[2]!)) : ctx.moveTo(px(r[4]), py(r[2]!))));
  const ridge = new Path2D();
  rows.forEach((r, i) => (i ? ridge.lineTo(px(r[4]), py(r[2]!)) : ridge.moveTo(px(r[4]), py(r[2]!))));
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.fillStyle = "#b8d2c0";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#1f4a31";
  ctx.stroke(ridge);
}

/** The light map of the hike, `width` x `height` CSS px at pixel ratio 1, from the recap's tiles. */
async function mapImage(hike: HikeJson, files: Map<string, Blob>, width: number, height: number, signal?: AbortSignal): Promise<HTMLCanvasElement> {
  if (!getWorkerUrl()) setWorkerUrl(workerUrl);
  const heights: HeightCache = new Map();
  addProtocol(PROTOCOL, async (req) => {
    const path = req.url.slice(PROTOCOL.length + 3);
    const blob = files.get(path);
    if (blob) return { data: await blob.arrayBuffer() };
    // A base tile the recap does not carry is empty; a terrain tile comes from a lower zoom.
    const t = /^terrain\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(path);
    if (!t) return { data: new ArrayBuffer(0) };
    const data = await terrainTile(Number(t[1]), Number(t[2]), Number(t[3]), async (p) => (await files.get(p)?.arrayBuffer()) ?? null, heights);
    return { data };
  });
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, { position: "fixed", left: "-20000px", top: "0", width: `${width}px`, height: `${height}px`, pointerEvents: "none" });
  document.body.append(host);
  const base = document.baseURI;
  const map = new MapLibre({
    container: host,
    style: recapStyle({
      scheme: "light",
      base: `${PROTOCOL}://base/{z}/{x}/{y}.mvt`,
      terrain: `${PROTOCOL}://terrain/{z}/{x}/{y}.webp`,
      glyphs: template(new URL("map/fonts/{fontstack}/{range}.pbf", base).href),
      sprite: new URL("map/sprites/light", base).href,
      bounds: hike.tileBounds,
    }),
    bounds: hike.bounds,
    fitBoundsOptions: { padding: 64 },
    pixelRatio: 1,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The preview map did not finish drawing.")), 30_000);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      map.once("load", () => {
        const line = hike.track.map((r) => [r[0], r[1]]);
        const track: GeoJSONSourceSpecification = { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } } };
        const ends: GeoJSONSourceSpecification = {
          type: "geojson",
          data: { type: "MultiPoint", coordinates: [line[0], line[line.length - 1]] },
        };
        map.addSource("track", track);
        map.addSource("ends", ends);
        for (const layer of trackLayers("light", { scale: 1.15 })) map.addLayer(layer);
        map.once("idle", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      map.on("error", (e) => console.log(`SB_OG_MAP_ERROR ${JSON.stringify(String(e.error?.message ?? e.error))}`));
    });
    const copy = document.createElement("canvas");
    copy.width = width;
    copy.height = height;
    copy.getContext("2d")!.drawImage(map.getCanvas(), 0, 0, width, height);
    return copy;
  } finally {
    map.remove();
    host.remove();
    removeProtocol(PROTOCOL);
  }
}

/** og.png for a recap: map on the right, title, date and three numbers on the left. */
export async function renderOg(hike: HikeJson, files: Map<string, Blob>, signal?: AbortSignal): Promise<Blob> {
  const { width, height } = OG_SIZE;
  const face = await displayFace();
  const mapCanvas = await mapImage(hike, files, width - PANEL, height, signal);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(mapCanvas, PANEL, 0);

  const textW = PANEL - 2 * PAD;
  // Title: 56 px, smaller for long titles, three lines at most.
  let size = 56;
  let title = { lines: [hike.title], cut: false };
  for (; size >= 36; size -= 4) {
    ctx.font = `700 ${size}px ${face}`;
    title = wrap(ctx, hike.title, textW, 3, hike.locale);
    if (!title.cut) break;
  }
  size = Math.max(size, 36);
  ctx.font = `700 ${size}px ${face}`;
  ctx.fillStyle = INK;
  ctx.textBaseline = "alphabetic";
  let y = PAD + size * 0.82;
  for (const line of title.lines) {
    ctx.fillText(line, PAD, y);
    y += size * 1.12;
  }

  const zone = hike.timeZone || undefined;
  const date = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: zone }).format(hike.startedAt);
  ctx.font = `400 24px ${BODY}`;
  ctx.fillStyle = INK_2;
  y += 8;
  ctx.fillText(date, PAD, y);
  const place = hike.hike?.park ?? null;
  if (place) {
    y += 34;
    ctx.fillText(wrap(ctx, place, textW, 1, hike.locale).lines[0], PAD, y);
  }

  // The hike's elevation profile, the same landform the recap page scrubs along.
  const statsTop = height - PAD - 70 - 44;
  const top = y + 36;
  const bottom = statsTop - 28;
  if (bottom - top >= 48) drawProfile(ctx, hike, PAD, top, textW, bottom - top);

  const s = hike.stats;
  const units = hike.units;
  drawStats(
    ctx,
    face,
    [
      { parts: [distanceParts(s.distanceM, units)], label: "Distance" },
      { parts: durationParts(s.movingS), label: "Moving time" },
      { parts: [elevationParts(s.climbM, units)], label: "Climb" },
    ],
    PAD,
    height - PAD - 70,
    textW,
  );
  ctx.font = `400 15px ${BODY}`;
  ctx.fillStyle = INK_2;
  ctx.fillText(wrap(ctx, CREDITS.join(", "), textW, 1).lines[0], PAD, height - PAD + 12);

  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The preview did not encode."))), "image/png"));
  if (blob.size > LIMITS.og) throw new Error("The preview image came out too large.");
  return blob;
}
