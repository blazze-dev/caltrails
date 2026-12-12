// Job T: builds the app's theme data from docs/themes/themes.json, never by retyping colours.
//   node apps/caltrails/app/style/build-themes.mjs [--check]
//
// Writes three things, each marked as generated:
//   app/src/themes.gen.css        one :root[data-theme="<id>"] block per named theme (screen
//                                 tokens, scheme, type and treatment values) and the @font-face
//                                 rules for the bundled faces in app/public/fonts/
//   app/src/shared/themes.gen.ts  the Settings list: id, name, scheme and the three swatches
//   app/style/style.ts            the block between the themes:generated markers: every named
//                                 theme's map colours, for its map flavor
// --check fails if any of them differs from what themes.json makes (run it in a gate).
import { readFileSync, writeFileSync } from "node:fs";

const ROOT = new URL("../../", import.meta.url);
const themes = JSON.parse(readFileSync(new URL("docs/themes/themes.json", ROOT), "utf8"));
const named = themes.filter((t) => t.id !== "trailhead");
const check = process.argv.includes("--check");

// The bundled faces: family name in CSS, file in app/public/fonts/, weight.
const FACES = {
  "IBM Plex Mono": ["ibm-plex-mono", 600],
  "Inter Tight": ["inter-tight", 800],
  "Archivo Narrow": ["archivo-narrow", 700],
  "Barlow Semi Condensed": ["barlow-semi-condensed", 700],
  Bitter: ["bitter", 700],
  Anton: ["anton", 400],
  Fraunces: ["fraunces", 600],
  Shrikhand: ["shrikhand", 400],
  Unbounded: ["unbounded", 600],
  "Rubik Wet Paint": ["rubik-wet-paint", 400],
  "Bagel Fat One": ["bagel-fat-one", 400],
  Monoton: ["monoton", 400],
  Bungee: ["bungee", 400],
  Roboto: ["roboto", 700],
};
// How wide each number face sets "12:00/km 0.39 mi 1:02:41 13.4" against Roboto bold, measured
// headless from the bundled files (job T). The big numbers were laid out for Roboto, so a face
// more than 10% wider is scaled back to Roboto's width; the rest keep their size.
const NUM_WIDTH = { "IBM Plex Mono": 1.249, "Inter Tight": 1.095, "Archivo Narrow": 0.818, "Barlow Semi Condensed": 0.915, Bitter: 1.042, Anton: 0.828, Fraunces: 1.034, Unbounded: 1.301, Bungee: 1.161, Roboto: 1 };
const numScale = (face) => {
  const w = NUM_WIDTH[face];
  if (w === undefined) throw new Error(`no measured width for ${face}`);
  return w > 1.1 ? +(1 / w).toFixed(3) : 1;
};
const NUMBERS = { body: ["Roboto, system-ui, sans-serif", 700], bungee: ["Bungee, system-ui, sans-serif", 400] };
// Title sizes from the picker (HANDOFF 3.4): the rest are 30 px with today's tracking.
const TITLE = {
  blaze: { size: "38px", case: "uppercase", track: "0.01em" },
  tripreport: { size: "34px", track: "0" },
  libertycap: { size: "34px", track: "0" },
  wayside: { size: "32px", track: "0" },
};

for (const t of themes) {
  if (t.id !== "trailhead" && !FACES[t.font]) throw new Error(`${t.id}: no bundled face for ${t.font}`);
  const w = FACES[t.font]?.[1];
  if (w !== undefined && w !== t.weight) throw new Error(`${t.id}: ${t.font} is bundled at ${w}, themes.json asks ${t.weight}`);
}

const HEAD = "Generated from docs/themes/themes.json by app/style/build-themes.mjs. Do not edit by hand.";

// ---- CSS ----------------------------------------------------------------------------------
function tonal(t) {
  const { skel, youTile, youTonal } = t.ui;
  if (skel !== youTile || skel !== youTonal) throw new Error(`${t.id}: skel, youTile and youTonal differ; the app has one --tonal`);
  return skel;
}

function tokens(t) {
  const u = t.ui;
  const m = t.map;
  const v = {
    "color-scheme": t.scheme,
    "--paper": u.paper[0],
    "--paper-bg": u.paperCss || u.paper[0],
    "--tabbar": u.paperCss ? u.card : u.paper[0],
    "--ink": u.ink,
    "--ink-2": u.ink2,
    "--card": u.card,
    "--field": u.field,
    "--pill": u.pill,
    "--primary": u.primary,
    "--on-primary": u.onPrimary,
    "--primary-line": u.primaryLine,
    "--stop": u.stop,
    "--on-stop": u.onStop,
    "--problem": u.problem,
    "--track": u.track,
    "--bar": u.bar,
    "--walked": u.walked,
    // One tonal grey for skeletons, You tiles and tonal buttons (design plan V9). themes.json
    // still carries it three times; tonal() fails the build if they ever differ.
    "--tonal": tonal(t),
    "--me": u.me,
    "--me-halo": u.meHalo,
    "--me-ring": u.meRing,
    "--map-me": m.me,
    "--diff-easy": u.easy,
    "--diff-moderate": u.moderate,
    "--diff-hard": u.hard,
    "--diff-unknown": u.unknown,
    "--map-route": m.route,
    "--map-route-casing": m.routeCasing,
    "--map-track": m.track,
    "--map-track-casing": m.trackCasing,
    "--scrim": u.scrim,
    "--shadow": u.shadow,
    "--you-scrim": u.youScrim,
    "--you-snack": u.youSnack,
    "--you-on-snack": u.youOnSnack,
    "--you-snack-action": u.youSnackAction,
    // Type.
    "--display-font": t.display,
    "--display-weight": t.weight,
    "--num-font": NUMBERS[t.numbers]?.[0] ?? t.display,
    "--num-weight": NUMBERS[t.numbers]?.[1] ?? t.weight,
    "--num-scale": numScale(t.numbers === "body" ? "Roboto" : t.numbers === "bungee" ? "Bungee" : t.font),
    "--title-size": TITLE[t.id]?.size ?? "28px",
    "--title-case": TITLE[t.id]?.case ?? "none",
    "--title-track": TITLE[t.id]?.track ?? "-0.015em",
  };
  if (u.edge?.length === 1) v["--edge"] = u.edge[0];
  if (u.edge?.length > 1) v["--edge-img"] = `linear-gradient(110deg, ${u.edge.join(", ")})`;
  // The moving layer for drift and swirl (themes.css): the ground itself, so every colour it
  // shows is one contrast.js already checked. The swirl's conic centre moves to the layer's own
  // centre, which themes.css pins to the ground's centre and rotates about.
  if (t.motion === "drift") v["--motion-bg"] = u.paperCss;
  if (t.motion === "swirl") {
    const m = u.paperCss.match(/^conic-gradient\(from var\(--spin, 0deg\) at ([\d.]+%) ([\d.]+%), (.+)\)$/);
    if (!m) throw new Error(`${t.id}: swirl needs a conic-gradient ground with a var(--spin) start`);
    // The farthest screen corner from the centre, in vmax: twice that is the square's side.
    const [x, y] = [parseFloat(m[1]) / 100, parseFloat(m[2]) / 100];
    const side = Math.ceil(200 * Math.hypot(Math.max(x, 1 - x), Math.max(y, 1 - y)));
    Object.assign(v, { "--motion-bg": `conic-gradient(at 50% 50%, ${m[3]})`, "--motion-x": m[1], "--motion-y": m[2], "--motion-size": `${side}vmax` });
  }
  if (t.stripes) v["--stripes"] = `linear-gradient(${t.stripes.map((c, i) => `${c} ${i * 5}px ${(i + 1) * 5}px`).join(", ")})`;
  for (const [k, val] of Object.entries(v)) if (val === undefined || val === null) throw new Error(`${t.id}: ${k} has no value`);
  return v;
}

function css() {
  const out = [`/* ${HEAD} */`, ""];
  for (const [family, [file, weight]] of Object.entries(FACES)) {
    out.push(
      `@font-face {\n  font-family: "${family}";\n  font-style: normal;\n  font-weight: ${weight};\n  font-display: block;\n  src: url("/fonts/${file}-${weight}.woff2") format("woff2");\n}`,
    );
  }
  for (const t of named) {
    const flags = [t.shapes && "shapes", t.ui.paperCss && "gradient", t.motion && `motion-${t.motion}`, t.stripes && "stripes", t.ui.edge && (t.ui.edge.length > 1 ? "edge-ring" : "edge-solid")].filter(Boolean);
    out.push("", `/* ${t.name}: ${t.scheme}${flags.length ? `; ${flags.join(", ")}` : ""} */`);
    out.push(`:root[data-theme="${t.id}"] {\n${Object.entries(tokens(t)).map(([k, val]) => `  ${k}: ${val};`).join("\n")}\n}`);
  }
  return out.join("\n") + "\n";
}

// ---- Settings list ------------------------------------------------------------------------
// Light and Dark are Trailhead: light from themes.json, dark read from style.css's dark block.
function trailheadSwatches() {
  const th = themes.find((t) => t.id === "trailhead");
  const cssText = readFileSync(new URL("app/src/style.css", ROOT), "utf8");
  const darkBlock = cssText.slice(cssText.indexOf("@media (prefers-color-scheme: dark)"));
  const token = (name) => {
    const m = darkBlock.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
    if (!m) throw new Error(`style.css dark block has no ${name}`);
    return m[1];
  };
  return {
    light: [th.ui.paper[0], th.ui.primary, th.map.route],
    dark: [token("--paper"), token("--primary"), token("--map-route")],
  };
}

function list() {
  const rows = named.map((t) => ({
    id: t.id,
    name: t.name,
    scheme: t.scheme,
    swatch: [t.ui.paper[0], t.ui.primary, t.map.route],
    shapes: Boolean(t.shapes),
    gradient: Boolean(t.ui.paperCss),
    motion: t.motion ?? null,
    stripes: Boolean(t.stripes),
    edge: t.ui.edge ? (t.ui.edge.length > 1 ? "ring" : "solid") : null,
  }));
  return `// ${HEAD}
// The eleven named themes, quiet to loud, as Settings lists them after Same as the phone, Light
// and Dark. Swatches are ground, button colour and route colour.

export const NAMED_THEME_IDS = ${JSON.stringify(named.map((t) => t.id))} as const;
export type NamedThemeId = (typeof NAMED_THEME_IDS)[number];

export type NamedTheme = {
  id: NamedThemeId;
  name: string;
  scheme: "light" | "dark";
  swatch: [string, string, string];
  shapes: boolean;
  gradient: boolean;
  motion: "drift" | "swirl" | null;
  stripes: boolean;
  edge: "ring" | "solid" | null;
};

/** Light and Dark (Trailhead): ground, button colour and route colour. */
export const TRAILHEAD_SWATCHES: { light: [string, string, string]; dark: [string, string, string] } = ${JSON.stringify(trailheadSwatches())};

export const NAMED_THEMES: readonly NamedTheme[] = ${JSON.stringify(rows, null, 2)} satisfies readonly NamedTheme[];
`;
}

// ---- Map block in style.ts ----------------------------------------------------------------
const OPEN = "// <themes:generated>";
const CLOSE = "// </themes:generated>";
function mapBlock() {
  const maps = Object.fromEntries(
    named.map((t) => {
      const { flavor, pois, poiWater, closed, ...m } = t.map;
      return [t.id, { scheme: t.scheme, shapes: Boolean(t.shapes), ...m, closed, poiWater, pois, flavor }];
    }),
  );
  return `${OPEN} ${HEAD}
export const THEME_IDS = ${JSON.stringify(named.map((t) => t.id))} as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const THEME_MAPS: Record<ThemeId, ThemeMap> = ${JSON.stringify(maps, null, 2)};
${CLOSE}`;
}

const STYLE = new URL("app/style/style.ts", ROOT);
const style = readFileSync(STYLE, "utf8");
const a = style.indexOf(OPEN);
const b = style.indexOf(CLOSE);
if (a < 0 || b < a) throw new Error(`style.ts has no ${OPEN} ... ${CLOSE} block`);
const outputs = [
  [new URL("app/src/themes.gen.css", ROOT), css()],
  [new URL("app/src/shared/themes.gen.ts", ROOT), list()],
  [STYLE, style.slice(0, a) + mapBlock() + style.slice(b + CLOSE.length)],
];
let stale = 0;
for (const [url, text] of outputs) {
  let now = "";
  try {
    now = readFileSync(url, "utf8");
  } catch {
    /* not written yet */
  }
  if (now === text) continue;
  stale++;
  if (check) console.log(`STALE ${url.pathname}`);
  else writeFileSync(url, text);
}
console.log(check ? (stale ? `${stale} generated files out of date` : "generated theme files match themes.json") : `wrote ${stale} of ${outputs.length} generated files`);
process.exit(check && stale ? 1 : 0);
