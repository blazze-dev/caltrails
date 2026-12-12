// Job T: fills the values themes.json does not hand-pick, for every theme, and writes them back.
//   node apps/caltrails/docs/themes/derive.mjs
//
// Screen tokens (HANDOFF section 3.2): problem, skel, scrim, shadow, meRing, primaryLine (the
// button colour where it draws a line on the ground: a checked radio, a switch) and the You tab's
// tile, tonal, scrim and snack colours, plus map.trackCasing. Map values (section 4): every
// Protomaps flavor key themes.json does not name (roads, buildings, boundaries, land cover),
// POI label colours, the water POI colour, closed trails and your location's ring line, in
// map.flavor, map.pois, map.poiWater, map.closed and map.me.
//
// Anything that carries text or an icon is fitted to 7:1 against every ground it sits on, by
// moving only its lightness, from the Trailhead value of the theme's scheme. Fills that carry no
// text sit between the theme's own land and forest, so a trail or label that holds 7:1 on both
// holds on them too. Trailhead keeps today's style.css and style.ts values. Run check.mjs after.
import { readFileSync, writeFileSync } from "node:fs";
import { namedFlavor } from "@protomaps/basemaps";
import { PALETTE } from "../../app/style/style.ts";

const FILE = new URL("themes.json", import.meta.url);
const themes = JSON.parse(readFileSync(FILE, "utf8"));
const FLOOR = 7.05; // a hair over 7:1, so rounding to hex never lands under it

const DARK = new Set(["moonless", "granite", "blaze", "aurora", "libertycap"]);

// ---- colour arithmetic --------------------------------------------------------------------
const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.replace("#", "").slice(i, i + 2), 16));
const hex = (c) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const lum = (h) =>
  rgb(h)
    .map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const mix = (a, b, t) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
const fromCss = (c) => {
  if (c.startsWith("#")) return c.length === 4 ? "#" + [...c.slice(1)].map((x) => x + x).join("") : c.slice(0, 7);
  const m = c.match(/[\d.]+/g).map(Number);
  return hex(m.slice(0, 3));
};

function toHsl(h) {
  const [r, g, b] = rgb(h).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue / 6, s, l];
}
function fromHsl([h, s, l]) {
  if (s === 0) return hex([l, l, l].map((v) => v * 255));
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return hex([f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => v * 255));
}

const worst = (c, grounds) => Math.min(...grounds.map((g) => ratio(c, g)));

/** `c` with only its lightness moved, darker on light grounds and lighter on dark, until it holds 7:1 on every ground. */
function fit(c, grounds, dark) {
  const [h, s, l0] = toHsl(c);
  if (worst(c, grounds) >= FLOOR) return c;
  for (let i = 1; i <= 200; i++) {
    const l = dark ? l0 + ((1 - l0) * i) / 200 : l0 - (l0 * i) / 200;
    const out = fromHsl([h, s, l]);
    if (worst(out, grounds) >= FLOOR) return out;
  }
  throw new Error(`no lightness of ${c} holds 7:1 on ${grounds.join(" ")}`);
}

// ---- per theme ----------------------------------------------------------------------------
for (const t of themes) {
  const u = t.ui;
  const m = t.map;
  const dark = DARK.has(t.id);
  t.scheme = dark ? "dark" : "light";
  const grounds = [...u.paper, u.card, u.field];

  if (t.id === "trailhead") {
    // Today's look, copied from style.css and you.css (light), so contrast.js checks it the same way.
    Object.assign(u, {
      problem: "#8a1c1c",
      skel: "#e6ebe7",
      scrim: "rgb(10 16 12 / 0.45)",
      shadow: "0 1px 2px rgb(23 35 28 / 0.18), 0 4px 14px rgb(23 35 28 / 0.14)",
      meRing: "rgba(0, 58, 153, 0.12)",
      youTile: "#e6ebe7",
      youTonal: "#e6ebe7",
      youScrim: "rgba(13, 20, 16, 0.45)",
      youSnack: "#17231c",
      youOnSnack: "#ffffff",
      youSnackAction: "#c8ead3",
      primaryLine: "#1f4a31",
    });
    m.trackCasing = "#ffffff";
  } else {
    const [r, g, b] = rgb(u.ink);
    const [mr, mg, mb] = rgb(u.me);
    u.primaryLine = fit(u.primary, u.paper, dark);
    u.youTile = u.field;
    u.youTonal = u.field;
    u.problem = fit(dark ? "#ffb4ab" : "#8a1c1c", [...grounds, u.youTonal], dark);
    u.skel = u.field;
    u.scrim = dark ? "rgb(0 0 0 / 0.6)" : `rgb(${r} ${g} ${b} / 0.45)`;
    u.shadow = dark
      ? "0 1px 2px rgb(0 0 0 / 0.5), 0 4px 14px rgb(0 0 0 / 0.4)"
      : `0 1px 2px rgb(${r} ${g} ${b} / 0.18), 0 4px 14px rgb(${r} ${g} ${b} / 0.14)`;
    u.meRing = `rgba(${mr}, ${mg}, ${mb}, ${dark ? 0.14 : 0.12})`;
    u.youScrim = u.scrim;
    // The snack bar is the ink colour with the ground's colour on it, the inverse of the screen.
    u.youSnack = u.ink;
    u.youOnSnack = u.paper[0];
    u.youSnackAction = fit(dark ? mix(u.primary, "#000000", 0.35) : mix(u.primary, "#ffffff", 0.7), [u.youSnack], !dark);
    m.trackCasing = m.routeCasing;
  }

  // ---- map ----
  if (t.id === "trailhead") continue; // style.ts's light palette is Trailhead's map
  const base = namedFlavor(t.scheme);
  const P = PALETTE[t.scheme].flavor;
  const between = (k) => mix(m.land, m.forest, k);
  // Ground as drawn: land and woods, bare and under full shadow and highlight (contrast.js does the same).
  const mapGrounds = [];
  for (const gr of m.bands || [m.land, m.forest])
    mapGrounds.push(gr, mix(gr, m.shadow[0], m.shadow[1]), mix(gr, m.highlight[0], m.highlight[1]));
  const lighter = dark ? m.label : "#ffffff";
  const darker = dark ? "#000000" : m.label;
  const road = (k) => (dark ? mix(m.land, lighter, k) : mix(m.land, "#ffffff", k));
  const casing = (k) => (dark ? mix(m.land, darker, k) : mix(m.land, darker, k));
  const flavor = {
    background: m.land,
    hospital: between(0.25),
    industrial: between(0.25),
    school: between(0.25),
    pedestrian: between(0.15),
    glacier: m.land,
    sand: between(0.1),
    beach: between(0.1),
    aerodrome: between(0.25),
    runway: between(0.4),
    zoo: between(0.5),
    military: between(0.25),
    pier: between(0.4),
    buildings: between(0.6),
  };
  // Roads read lighter than the ground on light themes and lighter still on dark ones, as in
  // the Protomaps flavor each theme starts from; casings go the other way.
  for (const k of Object.keys(base)) {
    if (/casing/.test(k)) flavor[k] = casing(dark ? 0.35 : 0.14);
    else if (/^(tunnel_)/.test(k)) flavor[k] = dark ? road(0.08) : casing(0.08);
    else if (/^(other|minor_service|minor_a|minor_b|link|major|highway|bridges_)/.test(k)) flavor[k] = road(/highway|major/.test(k) ? (dark ? 0.2 : 0.8) : dark ? 0.13 : 0.6);
  }
  flavor.railway = mix(m.land, m.label, 0.35);
  flavor.boundaries = mix(m.land, m.label, 0.4);
  for (const k of ["roads_label_minor", "roads_label_major", "address_label", "city_label", "subplace_label", "state_label", "country_label"]) flavor[k] = m.label;
  for (const k of ["roads_label_minor_halo", "roads_label_major_halo", "address_label_halo", "city_label_halo", "subplace_label_halo", "state_label_halo"]) flavor[k] = m.halo;
  flavor.landcover = {
    barren: m.land,
    farmland: between(0.35),
    forest: m.forest,
    glacier: m.land,
    grassland: between(0.5),
    scrub: between(0.7),
    urban_area: m.land,
  };
  m.flavor = flavor;
  // POI names: Trailhead's hue for the scheme, fitted to this theme's ground. A theme with no
  // colour (shapes) draws every POI name in the label colour.
  m.pois = Object.fromEntries(Object.entries(P.pois).map(([k, c]) => [k, t.shapes ? m.label : fit(fromCss(c), mapGrounds, dark)]));
  m.poiWater = t.shapes ? m.label : fit(fromCss(P.pois.blue), mapGrounds, dark);
  m.closed = fit(mix(m.label, m.land, 0.25), m.cased ? [m.casing] : mapGrounds, dark);
  // The accuracy ring's line sits on the bare map (and Trip Report's bands), not on its halo.
  m.me = fit(u.me, mapGrounds, dark);
}

// Stable key order: scheme after weight, new ui keys at the end of ui.
const out = themes.map(({ id, name, line, scheme, ...rest }) => ({ id, name, line, scheme, ...rest }));
writeFileSync(FILE, JSON.stringify(out, null, 2) + "\n");
console.log(`derived ${themes.length} themes`);
