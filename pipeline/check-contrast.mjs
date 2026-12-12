#!/usr/bin/env node
// Gate check for jobs 1.5 and T: contrast of every trail colour and label in app/style/style.ts
// against land, forest and full-strength hillshade, in all thirteen flavors (Trailhead light and
// dark, and the eleven named themes). WCAG 2 contrast ratio, 7:1 floor. Every style is also
// validated against the MapLibre style spec (maplibre-gl's own validator).
//   node pipeline/check-contrast.mjs [--json]
// Hillshade is composited the way MapLibre draws it: the shadow or highlight colour at its own
// alpha over the fill below. Full strength is the worst pixel either way. A cased flavor (Trip
// Report) draws its trail lines on the casing, so they are checked against it; its elevation
// bands are land grounds.
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { THEME_IDS, THEME_MAPS, palette, protomapsFlavor, trailStyle } from "../app/style/style.ts";

const FLAVORS = ["light", "dark", ...THEME_IDS];

const FLOOR = 7;

function parseColor(s) {
  if (typeof s !== "string") return null;
  let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  return null;
}

const over = (fg, bg) => ({
  r: fg.r * fg.a + bg.r * (1 - fg.a),
  g: fg.g * fg.a + bg.g * (1 - fg.a),
  b: fg.b * fg.a + bg.b * (1 - fg.a),
  a: 1,
});

const channel = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (c) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (c) => `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

// Every colour literal inside a paint value or expression.
function colorsIn(value, out = new Set()) {
  if (typeof value === "string" && parseColor(value)) out.add(value);
  else if (Array.isArray(value)) value.forEach((v) => colorsIn(v, out));
  return out;
}

function backgrounds(name) {
  const f = protomapsFlavor(name);
  const p = palette(name);
  const land = { land: f.earth };
  for (const [i, band] of (THEME_MAPS[name]?.bands ?? []).entries()) land[`elevation band ${i}`] = band;
  const forest = {
    "forest (wood_a)": f.wood_a,
    "forest (wood_b)": f.wood_b,
    "park (park_a)": f.park_a,
    "park (park_b)": f.park_b,
    "scrub (scrub_a)": f.scrub_a,
    "scrub (scrub_b)": f.scrub_b,
    "landcover forest": f.landcover?.forest,
    "landcover grassland": f.landcover?.grassland,
  };
  const flat = Object.entries({ ...land, ...forest }).filter(([, v]) => v).map(([k, v]) => [k, parseColor(v)]);
  const shadow = parseColor(p.hillshade.shadow);
  const highlight = parseColor(p.hillshade.highlight);
  const all = [...flat];
  for (const [k, c] of flat) {
    all.push([`${k} + hillshade shadow`, over(shadow, c)]);
    all.push([`${k} + hillshade highlight`, over(highlight, c)]);
  }
  return { all, water: [["water", parseColor(f.water)]] };
}

const results = [];
const invalid = [];
for (const name of FLAVORS) {
  const style = trailStyle(name, {
    base: { url: "pmtiles://base" },
    trails: { url: "pmtiles://trails" },
    terrain: { url: "pmtiles://terrain" },
    contours: { tiles: ["dem-contour://{z}/{x}/{y}"] },
    glyphs: "glyphs/{fontstack}/{range}.pbf",
    sprite: "sprite",
  });
  for (const e of validateStyleMin(style)) invalid.push(`${name}: ${e.message}`);
  const bg = backgrounds(name);
  const check = (what, color, set) => {
    const fg = parseColor(color);
    let worst = null;
    for (const [bgName, bgColor] of set) {
      const c = fg.a < 1 ? over(fg, bgColor) : fg;
      const r = ratio(c, bgColor);
      if (!worst || r < worst.ratio) worst = { ratio: r, against: bgName, bg: hex(bgColor) };
    }
    results.push({ flavor: name, what, color, ...worst, ratio: +worst.ratio.toFixed(2), pass: worst.ratio >= FLOOR });
  };

  const p = palette(name);
  const lineGround = THEME_MAPS[name]?.cased ? [["casing", parseColor(p.casing)]] : bg.all;
  for (const [k, v] of Object.entries(p.trail)) check(`trail line: ${k}`, v, lineGround);

  for (const layer of style.layers) {
    if (layer.type === "symbol") {
      if (!layer.layout?.["text-field"]) continue; // icon only, no text
      const colors = colorsIn(layer.paint?.["text-color"] ?? "#000000");
      // Ocean and lake names sit on water; river names sit along rivers, over land too.
      const set = /^water_label_(ocean|lakes)$/.test(layer.id) ? bg.water : layer.id === "water_waterway_label" ? [...bg.all, ...bg.water] : bg.all;
      for (const c of colors) check(`label: ${layer.id}`, c, set);
    } else if (layer.type === "circle") {
      for (const c of colorsIn(layer.paint?.["circle-color"])) check(`marker: ${layer.id}`, c, bg.all);
    }
  }
}

const failed = results.filter((r) => !r.pass);
if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 1));
else {
  for (const r of results) {
    console.log(`${r.pass ? "ok  " : "FAIL"} ${r.flavor.padEnd(10)} ${r.ratio.toFixed(2).padStart(6)}:1  ${r.color.padEnd(26)} ${r.what}  (worst: ${r.against} ${r.bg})`);
  }
  const min = (f) => Math.min(...results.filter((r) => r.flavor === f).map((r) => r.ratio)).toFixed(2);
  console.log(`${results.length} checks over ${FLAVORS.length} flavors, ${failed.length} under ${FLOOR}:1`);
  console.log("lowest ratio per flavor:");
  for (const f of FLAVORS) console.log(`  ${f.padEnd(10)} ${min(f).padStart(6)}:1`);
}
for (const e of invalid) console.log(`INVALID ${e}`);
console.log(`style spec: ${invalid.length ? `${invalid.length} errors` : `all ${FLAVORS.length} flavors valid`}`);
process.exit(failed.length || invalid.length ? 1 : 0);
