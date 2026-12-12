// Contrast checks for every theme in themes.json. Plain script with no imports: build.mjs inlines
// it into the page, and check.mjs runs the same text in Node, so the page and the gate agree.
// Every text, icon and line pair holds 7:1, the app's own rule (style.css, style.ts). Map lines
// and labels are checked against land and woods as drawn, under full hill shading both ways.

function hexRgb(hex) {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function rgbHex(rgb) {
  return "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

function luminance(hex) {
  const [r, g, b] = hexRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A colour with `over` laid on it at `alpha`, as hill shading lays shadow on land. */
function mix(base, over, alpha) {
  const a = hexRgb(base);
  const o = hexRgb(over);
  return rgbHex(a.map((v, i) => v + (o[i] - v) * alpha));
}

/** Every pair the theme draws, as { what, fg, bg }. */
function themePairs(t) {
  const u = t.ui;
  const m = t.map;
  const out = [];
  const add = (what, fg, bgs) => {
    for (const bg of [].concat(bgs)) out.push({ what, fg, bg });
  };
  // Screens.
  add("text on ground", u.ink, u.paper);
  add("text on cards and fields", u.ink, [u.card, u.field, u.pill]);
  add("second text on ground", u.ink2, u.paper);
  add("second text on cards and fields", u.ink2, [u.card, u.field]);
  add("button label", u.onPrimary, u.primary);
  add("stop label", u.onStop, u.stop);
  add("progress bar", u.bar, u.track);
  add("difficulty marks", [u.easy, u.moderate, u.hard, u.unknown], u.card);
  add("your dot", u.me, u.meHalo);
  if (u.edge) for (const e of u.edge) add("card edges", e, u.paper);
  // Tokens derived for the app (job T, docs/themes/derive.mjs).
  if (u.problem) add("problem text", u.problem, [].concat(u.paper, u.card, u.field, u.youTonal));
  if (u.primaryLine) add("checked radios and switches", u.primaryLine, u.paper);
  if (u.youTile) add("text on drawing tiles", u.ink, u.youTile);
  if (u.youTile) add("your track on drawing tiles", m.track, u.youTile);
  if (u.youTonal) add("text on tonal buttons", u.ink, u.youTonal);
  if (u.youSnack) add("snack bar text", u.youOnSnack, u.youSnack);
  if (u.youSnack) add("snack bar action", u.youSnackAction, u.youSnack);
  // Map. Ground as drawn: land and woods, bare, under full shadow and under full highlight.
  const grounds = [];
  for (const g of m.bands || [m.land, m.forest]) {
    grounds.push(g, mix(g, m.shadow[0], m.shadow[1]), mix(g, m.highlight[0], m.highlight[1]));
  }
  const lineBg = m.cased ? m.casing : grounds;
  for (const [what, c] of [
    ["easy trails", m.easy],
    ["moderate trails", m.moderate],
    ["hard trails", m.hard],
    ["unrated trails", m.unrated],
    ["your track", m.track],
  ]) {
    for (const bg of [].concat(lineBg)) out.push({ what, fg: c, bg });
  }
  add("route", m.route, m.cased ? m.routeCasing : grounds.concat(m.routeCasing));
  add("map labels", m.label, m.bands ? m.halo : grounds.concat(m.halo));
  add("water labels", m.waterInk, m.water);
  if (m.pois) add("POI names", Object.values(m.pois).concat(m.poiWater), m.bands ? m.halo : grounds);
  if (m.closed) add("closed trails", m.closed, m.cased ? m.casing : grounds);
  if (m.me) add("your location ring", m.me, grounds);
  return out
    .flatMap((p) => [].concat(p.fg).map((fg) => ({ what: p.what, fg, bg: p.bg })))
    .map((p) => ({ ...p, ratio: ratio(p.fg, p.bg) }));
}

/** The lowest pair and every pair under 7:1. */
function themeContrast(t) {
  const pairs = themePairs(t);
  const lowest = pairs.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  return { lowest, failing: pairs.filter((p) => p.ratio < 7), count: pairs.length };
}
