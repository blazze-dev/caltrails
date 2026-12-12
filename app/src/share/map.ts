// The map a recap draws, shared by og.png (drawn on the phone) and the recap page: the app's own
// trail style (app/style/style.ts) over the recap's base and terrain tiles, without the trails
// pack and contours a recap does not carry, plus the hiker's track on top.
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";
import { trailStyle } from "../../style/style";

export type RecapScheme = "light" | "dark";

/** The track and its casing on every map, as the app's --map-track and --map-track-casing. */
export const TRACK_COLORS: Record<RecapScheme, { line: string; casing: string; me: string; halo: string }> = {
  light: { line: "#00383e", casing: "#ffffff", me: "#003a99", halo: "#ffffff" },
  dark: { line: "#8be9ef", casing: "#1c211e", me: "#9ec5ff", halo: "#1c211e" },
};

export type RecapStyleOptions = {
  scheme: RecapScheme;
  /** Tile URL templates with {z}/{x}/{y}. */
  base: string;
  terrain: string;
  glyphs: string;
  sprite: string;
  /** The recap's tileBounds: nothing outside it is asked for. */
  bounds: [number, number, number, number];
};

/** Turns `new URL(...)` output back into a template: URL() escapes the braces. */
export const template = (url: string) => url.replace(/%7B/gi, "{").replace(/%7D/gi, "}");

export function recapStyle(o: RecapStyleOptions): StyleSpecification {
  const style = trailStyle(o.scheme, {
    base: { tiles: [o.base], minzoom: 0, maxzoom: 14 },
    trails: { tiles: [] },
    terrain: { tiles: [o.terrain], minzoom: 0, maxzoom: 12 },
    glyphs: o.glyphs,
    sprite: o.sprite,
  });
  delete style.sources.trails;
  style.layers = style.layers.filter((l) => !("source" in l) || l.source !== "trails");
  Object.assign(style.sources.base, { bounds: o.bounds });
  Object.assign(style.sources.terrain, { bounds: o.bounds });
  // 3D terrain reads its own copy of the terrain source; sharing the hillshade's costs quality.
  style.sources.terrain3d = { ...(style.sources.terrain as object) } as StyleSpecification["sources"][string];
  return style;
}

/** Layers for the whole track, the walked part (filtered by the page) and the start and end. */
export function trackLayers(scheme: RecapScheme, opts: { walked?: boolean; scale?: number } = {}): LayerSpecification[] {
  const c = TRACK_COLORS[scheme];
  const k = opts.scale ?? 1;
  const width = (w: number) => ["interpolate", ["linear"], ["zoom"], 10, w * 0.6 * k, 14, w * k, 17, w * 1.4 * k] as unknown as number;
  const out: LayerSpecification[] = [
    { id: "track-casing", type: "line", source: "track", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": c.casing, "line-width": width(7) } },
    { id: "track-line", type: "line", source: "track", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": c.line, "line-width": width(3.5) } },
  ];
  // The walked part: the same line, wider, up to a share of its length (walkedGradient). The
  // track source needs `lineMetrics: true` for it.
  if (opts.walked)
    out.push(
      { id: "walked-casing", type: "line", source: "track", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-width": width(10), "line-gradient": walkedGradient(c.casing, 0) } },
      { id: "walked-line", type: "line", source: "track", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-width": width(6), "line-gradient": walkedGradient(c.line, 0) } },
    );
  out.push(
    { id: "ends-ring", type: "circle", source: "ends", paint: { "circle-radius": 8 * k, "circle-color": c.casing } },
    { id: "ends-dot", type: "circle", source: "ends", paint: { "circle-radius": 5 * k, "circle-color": c.line } },
  );
  return out;
}

/** `color` along the first `share` (0 to 1) of the line's length, nothing after it. */
export function walkedGradient(color: string, share: number): ExpressionSpecification {
  return ["step", ["line-progress"], color, Math.min(1, Math.max(1e-6, share)), "rgba(0, 0, 0, 0)"];
}

/** Terrarium bytes to heights, and back (HANDOFF section 5: m = R * 256 + G + B / 256 - 32768). */
async function decodeHeights(bytes: ArrayBuffer): Promise<{ size: number; h: Float32Array }> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const size = bitmap.width;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const px = ctx.getImageData(0, 0, size, size).data;
  const h = new Float32Array(size * size);
  for (let i = 0; i < h.length; i++) h[i] = px[4 * i] * 256 + px[4 * i + 1] + px[4 * i + 2] / 256 - 32768;
  return { size, h };
}

export type HeightCache = Map<string, Promise<{ size: number; h: Float32Array } | null>>;

/**
 * A terrain tile the recap does not carry, drawn from the nearest lower-zoom tile it does: that
 * tile's heights for this quarter (or smaller part), sampled bilinearly up to 512 px and encoded
 * as Terrarium PNG. Sea level when no lower zoom has one. `get` returns a tile's bytes or null.
 */
export async function terrainTile(z: number, x: number, y: number, get: (path: string) => Promise<ArrayBuffer | null>, decoded: HeightCache): Promise<ArrayBuffer> {
  for (let dz = 1; dz <= z; dz++) {
    const key = `terrain/${z - dz}/${x >> dz}/${y >> dz}.webp`;
    let job = decoded.get(key);
    if (!job) {
      job = get(key).then((b) => (b ? decodeHeights(b) : null)).catch(() => null);
      decoded.set(key, job);
      if (decoded.size > 24) decoded.delete(decoded.keys().next().value as string);
    }
    const parent = await job;
    if (!parent) continue;
    const scale = 2 ** dz;
    const ox = (x - ((x >> dz) << dz)) / scale;
    const oy = (y - ((y >> dz) << dz)) / scale;
    const OUT = 512;
    const canvas = new OffscreenCanvas(OUT, OUT);
    const ctx = canvas.getContext("2d")!;
    const img = ctx.createImageData(OUT, OUT);
    const { size, h } = parent;
    const at = (px: number, py: number) => h[Math.min(size - 1, Math.max(0, py)) * size + Math.min(size - 1, Math.max(0, px))];
    for (let j = 0; j < OUT; j++) {
      const sy = (oy + (j + 0.5) / OUT / scale) * size - 0.5;
      const y0 = Math.floor(sy);
      const fy = sy - y0;
      for (let i = 0; i < OUT; i++) {
        const sx = (ox + (i + 0.5) / OUT / scale) * size - 0.5;
        const x0 = Math.floor(sx);
        const fx = sx - x0;
        const e = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
        const v = Math.max(0, Math.min(65535.99, e + 32768));
        const o = 4 * (j * OUT + i);
        img.data[o] = Math.floor(v / 256);
        img.data[o + 1] = Math.floor(v) % 256;
        img.data[o + 2] = Math.floor((v - Math.floor(v)) * 256);
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
  }
  return seaLevelTile();
}

let flat: Promise<ArrayBuffer> | null = null;
/** A 512 px Terrarium tile at sea level, for a terrain tile the recap does not carry. */
export function seaLevelTile(): Promise<ArrayBuffer> {
  flat ??= (async () => {
    const canvas = new OffscreenCanvas(512, 512);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgb(128, 0, 0)"; // 128 * 256 - 32768 = 0 m
    ctx.fillRect(0, 0, 512, 512);
    return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
  })();
  return flat;
}
