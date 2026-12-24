// CalTrails trail map style (HANDOFF job 1.5), built on the Protomaps light and dark flavors.
//
//   import { trailStyle, CONTOUR_OPTIONS } from "../style/style";
//   const style = trailStyle("light", {
//     base: { url: "pmtiles://.../norcal-base.pmtiles" },
//     trails: { url: "pmtiles://.../norcal-trails.pmtiles" },
//     terrain: { url: "pmtiles://.../norcal-terrain.pmtiles" },
//     contours: { tiles: [demSource.contourProtocolUrl(contourOptions(heights))] }, // maplibre-contour 0.2.0
//     glyphs: ".../map/fonts/{fontstack}/{range}.pbf",
//     sprite: ".../map/sprites/light",
//   });
//
// Every colour below is checked by pipeline/check-contrast.mjs: trail lines, trail and POI
// labels and the basemap's own labels hold 7:1 against land, forest and full hillshade, in
// every flavor (Trailhead light and dark, and the eleven named themes). Change a colour, run the check.
//
// The map stays calm: only named hikes are drawn, none below zoom 11, and trails are dashed from
// zoom 13 while roads stay solid, neutral and edged.
//
// One file with no relative imports, so Vite and Node (type stripping) can both load it.
import { layers as protomapsLayers, namedFlavor } from "@protomaps/basemaps";
import type { Flavor as ProtomapsFlavor } from "@protomaps/basemaps";
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";

/** Trailhead light and dark, and every named theme's own flavor (job T). */
export type FlavorName = "light" | "dark" | ThemeId;
/** The same two systems as app/src/shared/units.ts; this file keeps no relative imports. */
export type Units = "imperial" | "metric";

/**
 * How heights read on the map: the system, how many shown units make a metre, and the label.
 * Callers in the app build it from app/src/shared/units.ts (map-style.ts heightUnit); the feet
 * default below serves callers that pass none, such as pipeline/check-contrast.mjs in Node.
 */
export type HeightUnit = { units: Units; perMetre: number; label: string };
// Style expressions run inside MapLibre's workers, where units.ts cannot; the factor is its M_PER_FT.
export const FEET: HeightUnit = { units: "imperial", perMetre: 1 / 0.3048, label: " ft" }; // units-ok

export type SourceRef = { url: string } | { tiles: string[]; minzoom?: number; maxzoom?: number };

export interface PackSources {
  base: SourceRef;
  trails: SourceRef;
  terrain: SourceRef;
  /** Contour vector tiles from maplibre-contour; contour layers are left out without it. */
  contours?: SourceRef;
  glyphs: string;
  sprite: string;
}

// maplibre-contour options for the contour source, in the units on screen (job 2.14).
// Feet: a line every 40 ft with an index line every 200 ft from z13; at z11 and z12 they thin to
// 200 ft with a 1,000 ft index, so they do not fill solid on cliffs. Metres: 10 and 50 m from
// z13, 50 and 250 m at z11 and z12.
export function contourOptions(h: HeightUnit = FEET) {
  return {
    multiplier: h.perMetre,
    thresholds: h.units === "metric" ? { 11: [50, 250], 13: [10, 50] } : { 11: [200, 1000], 13: [40, 200] },
    contourLayer: "contours",
    elevationKey: "ele",
    levelKey: "level",
  };
}
export const CONTOUR_OPTIONS = contourOptions(FEET);

/** GeoJSON sources the app fills after every style load (map-style.ts bindMap); empty here. */
export const HIKE_NAMES = "hike-names";
export const PARK_NAMES = "park-names";
/** Trail lines start here; further out, parks and towns are the whole map. */
export const TRAIL_MIN_ZOOM = 11;
/** Trails turn from thin solid lines into full dashed ones here. */
const DASH_ZOOM = 13;

export interface Palette {
  /** Overrides applied to the Protomaps flavor: lighter forest in light, labels at 7:1. */
  flavor: Partial<ProtomapsFlavor>;
  trail: { easy: string; moderate: string; hard: string; unrated: string; closed: string };
  casing: string;
  /** Road fill and edge line: neutral greys, so a road never reads as a trail. */
  road: { fill: string; edge: string };
  label: string;
  halo: string;
  water: string;
  contour: { minor: string; index: string };
  hillshade: { shadow: string; highlight: string; accent: string };
}

/** Trailhead light and dark. A named theme's palette is built from THEME_MAPS by palette(). */
export const PALETTE: Record<"light" | "dark", Palette> = {
  light: {
    flavor: {
      park_a: "#dfe9e2",
      park_b: "#d3e6d9",
      wood_a: "#dfe9df",
      wood_b: "#d1e6d1",
      scrub_a: "#dee8e3",
      scrub_b: "#d2e5dc",
      ocean_label: "#08305a",
      city_label: "#1f1f1f",
      city_label_halo: "#f2f2f2",
      subplace_label: "#262626",
      subplace_label_halo: "#f2f2f2",
      state_label: "#262626",
      state_label_halo: "#f2f2f2",
      country_label: "#262626",
      roads_label_minor: "#262626",
      roads_label_minor_halo: "#ffffff",
      roads_label_major: "#262626",
      roads_label_major_halo: "#ffffff",
      address_label: "#262626",
      address_label_halo: "#ffffff",
      landcover: {
        barren: "rgba(255, 246, 225, 1)",
        farmland: "rgba(226, 242, 222, 1)",
        forest: "rgba(214, 236, 222, 1)",
        glacier: "rgba(255, 255, 255, 1)",
        grassland: "rgba(222, 241, 220, 1)",
        scrub: "rgba(238, 242, 222, 1)",
        urban_area: "rgba(232, 232, 232, 1)",
      },
      pois: {
        blue: "#0a3a4e",
        green: "#0e3d24",
        lapis: "#1a3170",
        pink: "#5a2046",
        red: "#5c212f",
        slategray: "#39314d",
        tangerine: "#542a02",
        turquoise: "#003b41",
      },
    },
    trail: {
      easy: "#0d3d1f",
      moderate: "#18316c",
      hard: "#141414",
      unrated: "#512b0b",
      closed: "#333333",
    },
    casing: "rgba(255, 255, 255, 0.55)",
    road: { fill: "#ffffff", edge: "#8a8a8a" },
    label: "#1a1a1a",
    halo: "rgba(255, 255, 255, 0.85)",
    water: "#08305a",
    contour: { minor: "rgba(122, 86, 52, 0.22)", index: "rgba(122, 86, 52, 0.45)" },
    hillshade: { shadow: "rgba(38, 46, 56, 0.14)", highlight: "rgba(255, 255, 255, 0.35)", accent: "rgba(0, 0, 0, 0)" },
  },
  dark: {
    flavor: {
      ocean_label: "#b9d3f2",
      city_label: "#f0f0f0",
      city_label_halo: "#1a1a1a",
      subplace_label: "#e0e0e0",
      subplace_label_halo: "#1a1a1a",
      state_label: "#e0e0e0",
      state_label_halo: "#1a1a1a",
      country_label: "#e0e0e0",
      roads_label_minor: "#d9d9d9",
      roads_label_minor_halo: "#1a1a1a",
      roads_label_major: "#d9d9d9",
      roads_label_major_halo: "#1a1a1a",
      address_label: "#d9d9d9",
      address_label_halo: "#1a1a1a",
      pois: {
        blue: "#a4cede",
        green: "#7adba6",
        lapis: "#b6c7f7",
        pink: "#f8b3e0",
        red: "#f9b5c4",
        slategray: "#c8c8ce",
        tangerine: "#f5bb9c",
        turquoise: "#5ad8e3",
      },
    },
    trail: {
      easy: "#82d99f",
      moderate: "#b0c8f8",
      hard: "#ffbdc4",
      unrated: "#dfc3a5",
      closed: "#c8c8c8",
    },
    casing: "rgba(0, 0, 0, 0.5)",
    road: { fill: "#55595e", edge: "#94989d" },
    label: "#f2f2f2",
    halo: "rgba(0, 0, 0, 0.8)",
    water: "#b9d3f2",
    contour: { minor: "rgba(214, 188, 150, 0.16)", index: "rgba(214, 188, 150, 0.34)" },
    hillshade: { shadow: "rgba(0, 0, 0, 0.4)", highlight: "rgba(255, 255, 255, 0.07)", accent: "rgba(0, 0, 0, 0)" },
  },
};

/** One named theme's map colours from docs/themes/themes.json (job T), written below by app/style/build-themes.mjs. */
export type ThemeMap = {
  scheme: "light" | "dark";
  shapes: boolean;
  land: string;
  forest: string;
  water: string;
  waterInk: string;
  label: string;
  halo: string;
  contour: string;
  contourIndex: string;
  rainbow: string[] | null;
  bands: string[] | null;
  shadow: [string, number];
  highlight: [string, number];
  easy: string;
  moderate: string;
  hard: string;
  unrated: string;
  dash: boolean;
  cased: boolean;
  casing: string;
  road: string;
  roadEdge: string;
  route: string;
  routeCasing: string;
  track: string;
  trackCasing: string;
  closed: string;
  /** Your location ring's line on the bare map, 7:1 on its ground (derive.mjs). */
  me: string;
  poiWater: string;
  pois: Record<string, string>;
  flavor: Partial<ProtomapsFlavor> & { landcover: Record<string, string> };
};

// <themes:generated> Generated from docs/themes/themes.json by app/style/build-themes.mjs. Do not edit by hand.
export const THEME_IDS = ["pencil","moonless","quadrangle","granite","slickrock","blaze","alpenglow","wayside","aurora","libertycap","tripreport"] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const THEME_MAPS: Record<ThemeId, ThemeMap> = {
  "pencil": {
    "scheme": "light",
    "shapes": true,
    "land": "#ffffff",
    "forest": "#f1f1f1",
    "water": "#e4e4e4",
    "waterInk": "#262626",
    "label": "#141414",
    "halo": "#ffffff",
    "contour": "#d6d6d6",
    "contourIndex": "#a9a9a9",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#000000",
      0.1
    ],
    "highlight": [
      "#ffffff",
      0
    ],
    "easy": "#141414",
    "moderate": "#141414",
    "hard": "#141414",
    "unrated": "#141414",
    "dash": true,
    "cased": false,
    "casing": "#ffffff",
    "road": "#ffffff",
    "roadEdge": "#7d7d7d",
    "route": "#000000",
    "routeCasing": "#ffffff",
    "track": "#333333",
    "trackCasing": "#ffffff",
    "me": "#000000",
    "closed": "#424242",
    "poiWater": "#141414",
    "pois": {
      "blue": "#141414",
      "green": "#141414",
      "lapis": "#141414",
      "pink": "#141414",
      "red": "#141414",
      "slategray": "#141414",
      "tangerine": "#141414",
      "turquoise": "#141414"
    },
    "flavor": {
      "background": "#ffffff",
      "hospital": "#fcfcfc",
      "industrial": "#fcfcfc",
      "school": "#fcfcfc",
      "pedestrian": "#fdfdfd",
      "glacier": "#ffffff",
      "sand": "#fefefe",
      "beach": "#fefefe",
      "aerodrome": "#fcfcfc",
      "runway": "#f9f9f9",
      "zoo": "#f8f8f8",
      "military": "#fcfcfc",
      "pier": "#f9f9f9",
      "buildings": "#f7f7f7",
      "tunnel_other_casing": "#dedede",
      "tunnel_minor_casing": "#dedede",
      "tunnel_link_casing": "#dedede",
      "tunnel_major_casing": "#dedede",
      "tunnel_highway_casing": "#dedede",
      "tunnel_other": "#ececec",
      "tunnel_minor": "#ececec",
      "tunnel_link": "#ececec",
      "tunnel_major": "#ececec",
      "tunnel_highway": "#ececec",
      "minor_service_casing": "#dedede",
      "minor_casing": "#dedede",
      "link_casing": "#dedede",
      "major_casing_late": "#dedede",
      "highway_casing_late": "#dedede",
      "other": "#ffffff",
      "minor_service": "#ffffff",
      "minor_a": "#ffffff",
      "minor_b": "#ffffff",
      "link": "#ffffff",
      "major_casing_early": "#dedede",
      "major": "#ffffff",
      "highway_casing_early": "#dedede",
      "highway": "#ffffff",
      "bridges_other_casing": "#dedede",
      "bridges_minor_casing": "#dedede",
      "bridges_link_casing": "#dedede",
      "bridges_major_casing": "#dedede",
      "bridges_highway_casing": "#dedede",
      "bridges_other": "#ffffff",
      "bridges_minor": "#ffffff",
      "bridges_link": "#ffffff",
      "bridges_major": "#ffffff",
      "bridges_highway": "#ffffff",
      "railway": "#adadad",
      "boundaries": "#a1a1a1",
      "roads_label_minor": "#141414",
      "roads_label_major": "#141414",
      "address_label": "#141414",
      "city_label": "#141414",
      "subplace_label": "#141414",
      "state_label": "#141414",
      "country_label": "#141414",
      "roads_label_minor_halo": "#ffffff",
      "roads_label_major_halo": "#ffffff",
      "address_label_halo": "#ffffff",
      "city_label_halo": "#ffffff",
      "subplace_label_halo": "#ffffff",
      "state_label_halo": "#ffffff",
      "landcover": {
        "barren": "#ffffff",
        "farmland": "#fafafa",
        "forest": "#f1f1f1",
        "glacier": "#ffffff",
        "grassland": "#f8f8f8",
        "scrub": "#f5f5f5",
        "urban_area": "#ffffff"
      }
    }
  },
  "moonless": {
    "scheme": "dark",
    "shapes": true,
    "land": "#050505",
    "forest": "#0f0f0f",
    "water": "#1c1c1c",
    "waterInk": "#cccccc",
    "label": "#e8e8e8",
    "halo": "#000000",
    "contour": "#262626",
    "contourIndex": "#3f3f3f",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#000000",
      0.4
    ],
    "highlight": [
      "#ffffff",
      0.06
    ],
    "easy": "#f0f0f0",
    "moderate": "#f0f0f0",
    "hard": "#b0b0b0",
    "unrated": "#f0f0f0",
    "dash": true,
    "cased": false,
    "casing": "#000000",
    "road": "#3a3a3a",
    "roadEdge": "#7d7d7d",
    "route": "#ffffff",
    "routeCasing": "#000000",
    "track": "#bdbdbd",
    "trackCasing": "#000000",
    "me": "#ffffff",
    "closed": "#afafaf",
    "poiWater": "#e8e8e8",
    "pois": {
      "blue": "#e8e8e8",
      "green": "#e8e8e8",
      "lapis": "#e8e8e8",
      "pink": "#e8e8e8",
      "red": "#e8e8e8",
      "slategray": "#e8e8e8",
      "tangerine": "#e8e8e8",
      "turquoise": "#e8e8e8"
    },
    "flavor": {
      "background": "#050505",
      "hospital": "#080808",
      "industrial": "#080808",
      "school": "#080808",
      "pedestrian": "#070707",
      "glacier": "#050505",
      "sand": "#060606",
      "beach": "#060606",
      "aerodrome": "#080808",
      "runway": "#090909",
      "zoo": "#0a0a0a",
      "military": "#080808",
      "pier": "#090909",
      "buildings": "#0b0b0b",
      "tunnel_other_casing": "#030303",
      "tunnel_minor_casing": "#030303",
      "tunnel_link_casing": "#030303",
      "tunnel_major_casing": "#030303",
      "tunnel_highway_casing": "#030303",
      "tunnel_other": "#171717",
      "tunnel_minor": "#171717",
      "tunnel_link": "#171717",
      "tunnel_major": "#171717",
      "tunnel_highway": "#171717",
      "minor_service_casing": "#030303",
      "minor_casing": "#030303",
      "link_casing": "#030303",
      "major_casing_late": "#030303",
      "highway_casing_late": "#030303",
      "other": "#232323",
      "minor_service": "#232323",
      "minor_a": "#232323",
      "minor_b": "#232323",
      "link": "#232323",
      "major_casing_early": "#030303",
      "major": "#323232",
      "highway_casing_early": "#030303",
      "highway": "#323232",
      "bridges_other_casing": "#030303",
      "bridges_minor_casing": "#030303",
      "bridges_link_casing": "#030303",
      "bridges_major_casing": "#030303",
      "bridges_highway_casing": "#030303",
      "bridges_other": "#232323",
      "bridges_minor": "#232323",
      "bridges_link": "#232323",
      "bridges_major": "#323232",
      "bridges_highway": "#323232",
      "railway": "#545454",
      "boundaries": "#606060",
      "roads_label_minor": "#e8e8e8",
      "roads_label_major": "#e8e8e8",
      "address_label": "#e8e8e8",
      "city_label": "#e8e8e8",
      "subplace_label": "#e8e8e8",
      "state_label": "#e8e8e8",
      "country_label": "#e8e8e8",
      "roads_label_minor_halo": "#000000",
      "roads_label_major_halo": "#000000",
      "address_label_halo": "#000000",
      "city_label_halo": "#000000",
      "subplace_label_halo": "#000000",
      "state_label_halo": "#000000",
      "landcover": {
        "barren": "#050505",
        "farmland": "#090909",
        "forest": "#0f0f0f",
        "glacier": "#050505",
        "grassland": "#0a0a0a",
        "scrub": "#0c0c0c",
        "urban_area": "#050505"
      }
    }
  },
  "quadrangle": {
    "scheme": "light",
    "shapes": false,
    "land": "#fbfaf4",
    "forest": "#e0eed3",
    "water": "#b9d9ee",
    "waterInk": "#0f3d6e",
    "label": "#1c1a17",
    "halo": "#fbfaf4",
    "contour": "#d2ad84",
    "contourIndex": "#a87447",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#3a2a1a",
      0.06
    ],
    "highlight": [
      "#ffffff",
      0
    ],
    "easy": "#1a4216",
    "moderate": "#173a7a",
    "hard": "#1c1a17",
    "unrated": "#5c3311",
    "dash": true,
    "cased": false,
    "casing": "#fbfaf4",
    "road": "#ffffff",
    "roadEdge": "#7d7d7d",
    "route": "#861810",
    "routeCasing": "#fbfaf4",
    "track": "#0f3d6e",
    "trackCasing": "#fbfaf4",
    "me": "#85006a",
    "closed": "#474542",
    "poiWater": "#0a3a4e",
    "pois": {
      "blue": "#0a3a4e",
      "green": "#0e3d24",
      "lapis": "#1a3170",
      "pink": "#5a2046",
      "red": "#5c212f",
      "slategray": "#39314d",
      "tangerine": "#542a02",
      "turquoise": "#003b41"
    },
    "flavor": {
      "background": "#fbfaf4",
      "hospital": "#f4f7ec",
      "industrial": "#f4f7ec",
      "school": "#f4f7ec",
      "pedestrian": "#f7f8ef",
      "glacier": "#fbfaf4",
      "sand": "#f8f9f1",
      "beach": "#f8f9f1",
      "aerodrome": "#f4f7ec",
      "runway": "#f0f5e7",
      "zoo": "#eef4e4",
      "military": "#f4f7ec",
      "pier": "#f0f5e7",
      "buildings": "#ebf3e0",
      "tunnel_other_casing": "#dcdbd5",
      "tunnel_minor_casing": "#dcdbd5",
      "tunnel_link_casing": "#dcdbd5",
      "tunnel_major_casing": "#dcdbd5",
      "tunnel_highway_casing": "#dcdbd5",
      "tunnel_other": "#e9e8e2",
      "tunnel_minor": "#e9e8e2",
      "tunnel_link": "#e9e8e2",
      "tunnel_major": "#e9e8e2",
      "tunnel_highway": "#e9e8e2",
      "minor_service_casing": "#dcdbd5",
      "minor_casing": "#dcdbd5",
      "link_casing": "#dcdbd5",
      "major_casing_late": "#dcdbd5",
      "highway_casing_late": "#dcdbd5",
      "other": "#fdfdfb",
      "minor_service": "#fdfdfb",
      "minor_a": "#fdfdfb",
      "minor_b": "#fdfdfb",
      "link": "#fdfdfb",
      "major_casing_early": "#dcdbd5",
      "major": "#fefefd",
      "highway_casing_early": "#dcdbd5",
      "highway": "#fefefd",
      "bridges_other_casing": "#dcdbd5",
      "bridges_minor_casing": "#dcdbd5",
      "bridges_link_casing": "#dcdbd5",
      "bridges_major_casing": "#dcdbd5",
      "bridges_highway_casing": "#dcdbd5",
      "bridges_other": "#fdfdfb",
      "bridges_minor": "#fdfdfb",
      "bridges_link": "#fdfdfb",
      "bridges_major": "#fefefd",
      "bridges_highway": "#fefefd",
      "railway": "#adaca7",
      "boundaries": "#a2a09c",
      "roads_label_minor": "#1c1a17",
      "roads_label_major": "#1c1a17",
      "address_label": "#1c1a17",
      "city_label": "#1c1a17",
      "subplace_label": "#1c1a17",
      "state_label": "#1c1a17",
      "country_label": "#1c1a17",
      "roads_label_minor_halo": "#fbfaf4",
      "roads_label_major_halo": "#fbfaf4",
      "address_label_halo": "#fbfaf4",
      "city_label_halo": "#fbfaf4",
      "subplace_label_halo": "#fbfaf4",
      "state_label_halo": "#fbfaf4",
      "landcover": {
        "barren": "#fbfaf4",
        "farmland": "#f2f6e8",
        "forest": "#e0eed3",
        "glacier": "#fbfaf4",
        "grassland": "#eef4e4",
        "scrub": "#e8f2dd",
        "urban_area": "#fbfaf4"
      }
    }
  },
  "granite": {
    "scheme": "dark",
    "shapes": false,
    "land": "#20272e",
    "forest": "#1f2e2a",
    "water": "#2f4a5e",
    "waterInk": "#d7ecfa",
    "label": "#e3e9ee",
    "halo": "#1b2127",
    "contour": "#36414b",
    "contourIndex": "#4e5c69",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#000000",
      0.3
    ],
    "highlight": [
      "#ffffff",
      0.07
    ],
    "easy": "#9fe3a8",
    "moderate": "#b3ccff",
    "hard": "#ffbdc4",
    "unrated": "#e6c9a3",
    "dash": false,
    "cased": false,
    "casing": "#1b2127",
    "road": "#565b61",
    "roadEdge": "#959ba1",
    "route": "#d9ef72",
    "routeCasing": "#1b2127",
    "track": "#8fe4ec",
    "trackCasing": "#1b2127",
    "me": "#ffb2ff",
    "closed": "#c8cdd0",
    "poiWater": "#abd2e0",
    "pois": {
      "blue": "#abd2e0",
      "green": "#84dead",
      "lapis": "#bccbf8",
      "pink": "#f9b9e2",
      "red": "#fabcc9",
      "slategray": "#ccccd1",
      "tangerine": "#f6c1a4",
      "turquoise": "#6ddce6"
    },
    "flavor": {
      "background": "#20272e",
      "hospital": "#20292d",
      "industrial": "#20292d",
      "school": "#20292d",
      "pedestrian": "#20282d",
      "glacier": "#20272e",
      "sand": "#20282e",
      "beach": "#20282e",
      "aerodrome": "#20292d",
      "runway": "#202a2c",
      "zoo": "#202b2c",
      "military": "#20292d",
      "pier": "#202a2c",
      "buildings": "#1f2b2c",
      "tunnel_other_casing": "#15191e",
      "tunnel_minor_casing": "#15191e",
      "tunnel_link_casing": "#15191e",
      "tunnel_major_casing": "#15191e",
      "tunnel_highway_casing": "#15191e",
      "tunnel_other": "#30373d",
      "tunnel_minor": "#30373d",
      "tunnel_link": "#30373d",
      "tunnel_major": "#30373d",
      "tunnel_highway": "#30373d",
      "minor_service_casing": "#15191e",
      "minor_casing": "#15191e",
      "link_casing": "#15191e",
      "major_casing_late": "#15191e",
      "highway_casing_late": "#15191e",
      "other": "#394047",
      "minor_service": "#394047",
      "minor_a": "#394047",
      "minor_b": "#394047",
      "link": "#394047",
      "major_casing_early": "#15191e",
      "major": "#474e54",
      "highway_casing_early": "#15191e",
      "highway": "#474e54",
      "bridges_other_casing": "#15191e",
      "bridges_minor_casing": "#15191e",
      "bridges_link_casing": "#15191e",
      "bridges_major_casing": "#15191e",
      "bridges_highway_casing": "#15191e",
      "bridges_other": "#394047",
      "bridges_minor": "#394047",
      "bridges_link": "#394047",
      "bridges_major": "#474e54",
      "bridges_highway": "#474e54",
      "railway": "#646b71",
      "boundaries": "#6e757b",
      "roads_label_minor": "#e3e9ee",
      "roads_label_major": "#e3e9ee",
      "address_label": "#e3e9ee",
      "city_label": "#e3e9ee",
      "subplace_label": "#e3e9ee",
      "state_label": "#e3e9ee",
      "country_label": "#e3e9ee",
      "roads_label_minor_halo": "#1b2127",
      "roads_label_major_halo": "#1b2127",
      "address_label_halo": "#1b2127",
      "city_label_halo": "#1b2127",
      "subplace_label_halo": "#1b2127",
      "state_label_halo": "#1b2127",
      "landcover": {
        "barren": "#20272e",
        "farmland": "#20292d",
        "forest": "#1f2e2a",
        "glacier": "#20272e",
        "grassland": "#202b2c",
        "scrub": "#1f2c2b",
        "urban_area": "#20272e"
      }
    }
  },
  "slickrock": {
    "scheme": "light",
    "shapes": false,
    "land": "#f3dcc2",
    "forest": "#e6e3c4",
    "water": "#b9dbe0",
    "waterInk": "#0f3f50",
    "label": "#2a130a",
    "halo": "#f6e3cf",
    "contour": "#dcb593",
    "contourIndex": "#b9855c",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#5a2a14",
      0.1
    ],
    "highlight": [
      "#fff4e6",
      0.3
    ],
    "easy": "#233d16",
    "moderate": "#172b5a",
    "hard": "#2a130a",
    "unrated": "#4f280a",
    "dash": false,
    "cased": false,
    "casing": "#fff4e6",
    "road": "#ffffff",
    "roadEdge": "#7d7d7d",
    "route": "#4a1466",
    "routeCasing": "#fff4e6",
    "track": "#083c43",
    "trackCasing": "#fff4e6",
    "me": "#74004a",
    "closed": "#4a382d",
    "poiWater": "#0a3a4e",
    "pois": {
      "blue": "#0a3a4e",
      "green": "#0e3d24",
      "lapis": "#1a3170",
      "pink": "#5a2046",
      "red": "#5c212f",
      "slategray": "#39314d",
      "tangerine": "#542a02",
      "turquoise": "#003b41"
    },
    "flavor": {
      "background": "#f3dcc2",
      "hospital": "#f0dec3",
      "industrial": "#f0dec3",
      "school": "#f0dec3",
      "pedestrian": "#f1ddc2",
      "glacier": "#f3dcc2",
      "sand": "#f2ddc2",
      "beach": "#f2ddc2",
      "aerodrome": "#f0dec3",
      "runway": "#eedfc3",
      "zoo": "#ede0c3",
      "military": "#f0dec3",
      "pier": "#eedfc3",
      "buildings": "#ebe0c3",
      "tunnel_other_casing": "#d7c0a8",
      "tunnel_minor_casing": "#d7c0a8",
      "tunnel_link_casing": "#d7c0a8",
      "tunnel_major_casing": "#d7c0a8",
      "tunnel_highway_casing": "#d7c0a8",
      "tunnel_other": "#e3ccb3",
      "tunnel_minor": "#e3ccb3",
      "tunnel_link": "#e3ccb3",
      "tunnel_major": "#e3ccb3",
      "tunnel_highway": "#e3ccb3",
      "minor_service_casing": "#d7c0a8",
      "minor_casing": "#d7c0a8",
      "link_casing": "#d7c0a8",
      "major_casing_late": "#d7c0a8",
      "highway_casing_late": "#d7c0a8",
      "other": "#faf1e7",
      "minor_service": "#faf1e7",
      "minor_a": "#faf1e7",
      "minor_b": "#faf1e7",
      "link": "#faf1e7",
      "major_casing_early": "#d7c0a8",
      "major": "#fdf8f3",
      "highway_casing_early": "#d7c0a8",
      "highway": "#fdf8f3",
      "bridges_other_casing": "#d7c0a8",
      "bridges_minor_casing": "#d7c0a8",
      "bridges_link_casing": "#d7c0a8",
      "bridges_major_casing": "#d7c0a8",
      "bridges_highway_casing": "#d7c0a8",
      "bridges_other": "#faf1e7",
      "bridges_minor": "#faf1e7",
      "bridges_link": "#faf1e7",
      "bridges_major": "#fdf8f3",
      "bridges_highway": "#fdf8f3",
      "railway": "#ad9682",
      "boundaries": "#a38c78",
      "roads_label_minor": "#2a130a",
      "roads_label_major": "#2a130a",
      "address_label": "#2a130a",
      "city_label": "#2a130a",
      "subplace_label": "#2a130a",
      "state_label": "#2a130a",
      "country_label": "#2a130a",
      "roads_label_minor_halo": "#f6e3cf",
      "roads_label_major_halo": "#f6e3cf",
      "address_label_halo": "#f6e3cf",
      "city_label_halo": "#f6e3cf",
      "subplace_label_halo": "#f6e3cf",
      "state_label_halo": "#f6e3cf",
      "landcover": {
        "barren": "#f3dcc2",
        "farmland": "#eedec3",
        "forest": "#e6e3c4",
        "glacier": "#f3dcc2",
        "grassland": "#ede0c3",
        "scrub": "#eae1c3",
        "urban_area": "#f3dcc2"
      }
    }
  },
  "blaze": {
    "scheme": "dark",
    "shapes": false,
    "land": "#121212",
    "forest": "#131510",
    "water": "#1d2a33",
    "waterInk": "#bfe3ff",
    "label": "#f5f5f5",
    "halo": "#0d0d0d",
    "contour": "#2a2a2a",
    "contourIndex": "#454545",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#000000",
      0.35
    ],
    "highlight": [
      "#ffffff",
      0.03
    ],
    "easy": "#66e07a",
    "moderate": "#8fc2ff",
    "hard": "#ffaaa5",
    "unrated": "#ffd29e",
    "dash": false,
    "cased": false,
    "casing": "#0d0d0d",
    "road": "#4c4c4c",
    "roadEdge": "#8c8c8c",
    "route": "#ff8a2e",
    "routeCasing": "#0d0d0d",
    "track": "#ffe14d",
    "trackCasing": "#0d0d0d",
    "me": "#ff8ae0",
    "closed": "#bcbcbc",
    "poiWater": "#a4cede",
    "pois": {
      "blue": "#a4cede",
      "green": "#7adba6",
      "lapis": "#b6c7f7",
      "pink": "#f8b3e0",
      "red": "#f9b5c4",
      "slategray": "#c8c8ce",
      "tangerine": "#f5bb9c",
      "turquoise": "#5ad8e3"
    },
    "flavor": {
      "background": "#121212",
      "hospital": "#121312",
      "industrial": "#121312",
      "school": "#121312",
      "pedestrian": "#121212",
      "glacier": "#121212",
      "sand": "#121212",
      "beach": "#121212",
      "aerodrome": "#121312",
      "runway": "#121311",
      "zoo": "#131411",
      "military": "#121312",
      "pier": "#121311",
      "buildings": "#131411",
      "tunnel_other_casing": "#0c0c0c",
      "tunnel_minor_casing": "#0c0c0c",
      "tunnel_link_casing": "#0c0c0c",
      "tunnel_major_casing": "#0c0c0c",
      "tunnel_highway_casing": "#0c0c0c",
      "tunnel_other": "#242424",
      "tunnel_minor": "#242424",
      "tunnel_link": "#242424",
      "tunnel_major": "#242424",
      "tunnel_highway": "#242424",
      "minor_service_casing": "#0c0c0c",
      "minor_casing": "#0c0c0c",
      "link_casing": "#0c0c0c",
      "major_casing_late": "#0c0c0c",
      "highway_casing_late": "#0c0c0c",
      "other": "#303030",
      "minor_service": "#303030",
      "minor_a": "#303030",
      "minor_b": "#303030",
      "link": "#303030",
      "major_casing_early": "#0c0c0c",
      "major": "#3f3f3f",
      "highway_casing_early": "#0c0c0c",
      "highway": "#3f3f3f",
      "bridges_other_casing": "#0c0c0c",
      "bridges_minor_casing": "#0c0c0c",
      "bridges_link_casing": "#0c0c0c",
      "bridges_major_casing": "#0c0c0c",
      "bridges_highway_casing": "#0c0c0c",
      "bridges_other": "#303030",
      "bridges_minor": "#303030",
      "bridges_link": "#303030",
      "bridges_major": "#3f3f3f",
      "bridges_highway": "#3f3f3f",
      "railway": "#616161",
      "boundaries": "#6d6d6d",
      "roads_label_minor": "#f5f5f5",
      "roads_label_major": "#f5f5f5",
      "address_label": "#f5f5f5",
      "city_label": "#f5f5f5",
      "subplace_label": "#f5f5f5",
      "state_label": "#f5f5f5",
      "country_label": "#f5f5f5",
      "roads_label_minor_halo": "#0d0d0d",
      "roads_label_major_halo": "#0d0d0d",
      "address_label_halo": "#0d0d0d",
      "city_label_halo": "#0d0d0d",
      "subplace_label_halo": "#0d0d0d",
      "state_label_halo": "#0d0d0d",
      "landcover": {
        "barren": "#121212",
        "farmland": "#121311",
        "forest": "#131510",
        "glacier": "#121212",
        "grassland": "#131411",
        "scrub": "#131411",
        "urban_area": "#121212"
      }
    }
  },
  "alpenglow": {
    "scheme": "light",
    "shapes": false,
    "land": "#fbe3db",
    "forest": "#f0dbe4",
    "water": "#c9d9f5",
    "waterInk": "#1f2f6e",
    "label": "#2e0f2a",
    "halo": "#fff4f2",
    "contour": "#ecc2cf",
    "contourIndex": "#d595ab",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#5b2a7a",
      0.1
    ],
    "highlight": [
      "#ffd6b0",
      0.4
    ],
    "easy": "#183d23",
    "moderate": "#232874",
    "hard": "#2e0f2a",
    "unrated": "#5a240a",
    "dash": false,
    "cased": false,
    "casing": "#fff4f2",
    "road": "#ffffff",
    "roadEdge": "#7d7d7d",
    "route": "#5e0f3c",
    "routeCasing": "#fff4f2",
    "track": "#003a3f",
    "trackCasing": "#fff4f2",
    "me": "#560a96",
    "closed": "#4c3544",
    "poiWater": "#0a3a4e",
    "pois": {
      "blue": "#0a3a4e",
      "green": "#0e3d24",
      "lapis": "#1a3170",
      "pink": "#5a2046",
      "red": "#5c212f",
      "slategray": "#39314d",
      "tangerine": "#542a02",
      "turquoise": "#003b41"
    },
    "flavor": {
      "background": "#fbe3db",
      "hospital": "#f8e1dd",
      "industrial": "#f8e1dd",
      "school": "#f8e1dd",
      "pedestrian": "#f9e2dc",
      "glacier": "#fbe3db",
      "sand": "#fae2dc",
      "beach": "#fae2dc",
      "aerodrome": "#f8e1dd",
      "runway": "#f7e0df",
      "zoo": "#f6dfe0",
      "military": "#f8e1dd",
      "pier": "#f7e0df",
      "buildings": "#f4dee0",
      "tunnel_other_casing": "#dec5c2",
      "tunnel_minor_casing": "#dec5c2",
      "tunnel_link_casing": "#dec5c2",
      "tunnel_major_casing": "#dec5c2",
      "tunnel_highway_casing": "#dec5c2",
      "tunnel_other": "#ebd2cd",
      "tunnel_minor": "#ebd2cd",
      "tunnel_link": "#ebd2cd",
      "tunnel_major": "#ebd2cd",
      "tunnel_highway": "#ebd2cd",
      "minor_service_casing": "#dec5c2",
      "minor_casing": "#dec5c2",
      "link_casing": "#dec5c2",
      "major_casing_late": "#dec5c2",
      "highway_casing_late": "#dec5c2",
      "other": "#fdf4f1",
      "minor_service": "#fdf4f1",
      "minor_a": "#fdf4f1",
      "minor_b": "#fdf4f1",
      "link": "#fdf4f1",
      "major_casing_early": "#dec5c2",
      "major": "#fef9f8",
      "highway_casing_early": "#dec5c2",
      "highway": "#fef9f8",
      "bridges_other_casing": "#dec5c2",
      "bridges_minor_casing": "#dec5c2",
      "bridges_link_casing": "#dec5c2",
      "bridges_major_casing": "#dec5c2",
      "bridges_highway_casing": "#dec5c2",
      "bridges_other": "#fdf4f1",
      "bridges_minor": "#fdf4f1",
      "bridges_link": "#fdf4f1",
      "bridges_major": "#fef9f8",
      "bridges_highway": "#fef9f8",
      "railway": "#b3999d",
      "boundaries": "#a98e94",
      "roads_label_minor": "#2e0f2a",
      "roads_label_major": "#2e0f2a",
      "address_label": "#2e0f2a",
      "city_label": "#2e0f2a",
      "subplace_label": "#2e0f2a",
      "state_label": "#2e0f2a",
      "country_label": "#2e0f2a",
      "roads_label_minor_halo": "#fff4f2",
      "roads_label_major_halo": "#fff4f2",
      "address_label_halo": "#fff4f2",
      "city_label_halo": "#fff4f2",
      "subplace_label_halo": "#fff4f2",
      "state_label_halo": "#fff4f2",
      "landcover": {
        "barren": "#fbe3db",
        "farmland": "#f7e0de",
        "forest": "#f0dbe4",
        "glacier": "#fbe3db",
        "grassland": "#f6dfe0",
        "scrub": "#f3dde1",
        "urban_area": "#fbe3db"
      }
    }
  },
  "wayside": {
    "scheme": "light",
    "shapes": false,
    "land": "#f6dea0",
    "forest": "#ebe1a6",
    "water": "#a7d3c8",
    "waterInk": "#0f3f3a",
    "label": "#2e1608",
    "halo": "#fbeac0",
    "contour": "#deae5e",
    "contourIndex": "#c0823a",
    "rainbow": null,
    "bands": null,
    "shadow": [
      "#7a3410",
      0.1
    ],
    "highlight": [
      "#fff2c8",
      0.3
    ],
    "easy": "#273e0c",
    "moderate": "#1d3166",
    "hard": "#2e1608",
    "unrated": "#5c2306",
    "dash": false,
    "cased": false,
    "casing": "#fbeac0",
    "road": "#ffffff",
    "roadEdge": "#7d7d7d",
    "route": "#5e1206",
    "routeCasing": "#fbeac0",
    "track": "#0b3531",
    "trackCasing": "#fbeac0",
    "me": "#73004f",
    "closed": "#4c3925",
    "poiWater": "#0a3a4e",
    "pois": {
      "blue": "#0a3a4e",
      "green": "#0e3d24",
      "lapis": "#1a3170",
      "pink": "#5a2046",
      "red": "#5c212f",
      "slategray": "#39314d",
      "tangerine": "#542a02",
      "turquoise": "#003b41"
    },
    "flavor": {
      "background": "#f6dea0",
      "hospital": "#f3dfa2",
      "industrial": "#f3dfa2",
      "school": "#f3dfa2",
      "pedestrian": "#f4dea1",
      "glacier": "#f6dea0",
      "sand": "#f5dea1",
      "beach": "#f5dea1",
      "aerodrome": "#f3dfa2",
      "runway": "#f2dfa2",
      "zoo": "#f1e0a3",
      "military": "#f3dfa2",
      "pier": "#f2dfa2",
      "buildings": "#efe0a4",
      "tunnel_other_casing": "#dac28b",
      "tunnel_minor_casing": "#dac28b",
      "tunnel_link_casing": "#dac28b",
      "tunnel_major_casing": "#dac28b",
      "tunnel_highway_casing": "#dac28b",
      "tunnel_other": "#e6ce94",
      "tunnel_minor": "#e6ce94",
      "tunnel_link": "#e6ce94",
      "tunnel_major": "#e6ce94",
      "tunnel_highway": "#e6ce94",
      "minor_service_casing": "#dac28b",
      "minor_casing": "#dac28b",
      "link_casing": "#dac28b",
      "major_casing_late": "#dac28b",
      "highway_casing_late": "#dac28b",
      "other": "#fbf2d9",
      "minor_service": "#fbf2d9",
      "minor_a": "#fbf2d9",
      "minor_b": "#fbf2d9",
      "link": "#fbf2d9",
      "major_casing_early": "#dac28b",
      "major": "#fdf8ec",
      "highway_casing_early": "#dac28b",
      "highway": "#fdf8ec",
      "bridges_other_casing": "#dac28b",
      "bridges_minor_casing": "#dac28b",
      "bridges_link_casing": "#dac28b",
      "bridges_major_casing": "#dac28b",
      "bridges_highway_casing": "#dac28b",
      "bridges_other": "#fbf2d9",
      "bridges_minor": "#fbf2d9",
      "bridges_link": "#fbf2d9",
      "bridges_major": "#fdf8ec",
      "bridges_highway": "#fdf8ec",
      "railway": "#b0986b",
      "boundaries": "#a68e63",
      "roads_label_minor": "#2e1608",
      "roads_label_major": "#2e1608",
      "address_label": "#2e1608",
      "city_label": "#2e1608",
      "subplace_label": "#2e1608",
      "state_label": "#2e1608",
      "country_label": "#2e1608",
      "roads_label_minor_halo": "#fbeac0",
      "roads_label_major_halo": "#fbeac0",
      "address_label_halo": "#fbeac0",
      "city_label_halo": "#fbeac0",
      "subplace_label_halo": "#fbeac0",
      "state_label_halo": "#fbeac0",
      "landcover": {
        "barren": "#f6dea0",
        "farmland": "#f2dfa2",
        "forest": "#ebe1a6",
        "glacier": "#f6dea0",
        "grassland": "#f1e0a3",
        "scrub": "#eee0a4",
        "urban_area": "#f6dea0"
      }
    }
  },
  "aurora": {
    "scheme": "dark",
    "shapes": false,
    "land": "#08101c",
    "forest": "#0b1a1c",
    "water": "#0f2240",
    "waterInk": "#b8d4ff",
    "label": "#e8f0ff",
    "halo": "#060b16",
    "contour": "#1b3048",
    "contourIndex": "#2b4a66",
    "rainbow": [
      "#1d6a52",
      "#1f5f66",
      "#26507a",
      "#334284",
      "#433683",
      "#4f2f7a"
    ],
    "bands": null,
    "shadow": [
      "#000000",
      0.35
    ],
    "highlight": [
      "#6fffc4",
      0.08
    ],
    "easy": "#7dffa3",
    "moderate": "#a6c8ff",
    "hard": "#ffaaa5",
    "unrated": "#f2d2a6",
    "dash": false,
    "cased": false,
    "casing": "#060b16",
    "road": "#4a505b",
    "roadEdge": "#8a919c",
    "route": "#d4b0ff",
    "routeCasing": "#060b16",
    "track": "#ffe08a",
    "trackCasing": "#060b16",
    "me": "#ff8be0",
    "closed": "#b0b8c6",
    "poiWater": "#a4cede",
    "pois": {
      "blue": "#a4cede",
      "green": "#7adba6",
      "lapis": "#b6c7f7",
      "pink": "#f8b3e0",
      "red": "#f9b5c4",
      "slategray": "#c8c8ce",
      "tangerine": "#f5bb9c",
      "turquoise": "#5ad8e3"
    },
    "flavor": {
      "background": "#08101c",
      "hospital": "#09131c",
      "industrial": "#09131c",
      "school": "#09131c",
      "pedestrian": "#08121c",
      "glacier": "#08101c",
      "sand": "#08111c",
      "beach": "#08111c",
      "aerodrome": "#09131c",
      "runway": "#09141c",
      "zoo": "#0a151c",
      "military": "#09131c",
      "pier": "#09141c",
      "buildings": "#0a161c",
      "tunnel_other_casing": "#050a12",
      "tunnel_minor_casing": "#050a12",
      "tunnel_link_casing": "#050a12",
      "tunnel_major_casing": "#050a12",
      "tunnel_highway_casing": "#050a12",
      "tunnel_other": "#1a222e",
      "tunnel_minor": "#1a222e",
      "tunnel_link": "#1a222e",
      "tunnel_major": "#1a222e",
      "tunnel_highway": "#1a222e",
      "minor_service_casing": "#050a12",
      "minor_casing": "#050a12",
      "link_casing": "#050a12",
      "major_casing_late": "#050a12",
      "highway_casing_late": "#050a12",
      "other": "#252d3a",
      "minor_service": "#252d3a",
      "minor_a": "#252d3a",
      "minor_b": "#252d3a",
      "link": "#252d3a",
      "major_casing_early": "#050a12",
      "major": "#353d49",
      "highway_casing_early": "#050a12",
      "highway": "#353d49",
      "bridges_other_casing": "#050a12",
      "bridges_minor_casing": "#050a12",
      "bridges_link_casing": "#050a12",
      "bridges_major_casing": "#050a12",
      "bridges_highway_casing": "#050a12",
      "bridges_other": "#252d3a",
      "bridges_minor": "#252d3a",
      "bridges_link": "#252d3a",
      "bridges_major": "#353d49",
      "bridges_highway": "#353d49",
      "railway": "#565e6b",
      "boundaries": "#626a77",
      "roads_label_minor": "#e8f0ff",
      "roads_label_major": "#e8f0ff",
      "address_label": "#e8f0ff",
      "city_label": "#e8f0ff",
      "subplace_label": "#e8f0ff",
      "state_label": "#e8f0ff",
      "country_label": "#e8f0ff",
      "roads_label_minor_halo": "#060b16",
      "roads_label_major_halo": "#060b16",
      "address_label_halo": "#060b16",
      "city_label_halo": "#060b16",
      "subplace_label_halo": "#060b16",
      "state_label_halo": "#060b16",
      "landcover": {
        "barren": "#08101c",
        "farmland": "#09141c",
        "forest": "#0b1a1c",
        "glacier": "#08101c",
        "grassland": "#0a151c",
        "scrub": "#0a171c",
        "urban_area": "#08101c"
      }
    }
  },
  "libertycap": {
    "scheme": "dark",
    "shapes": false,
    "land": "#1f0a2e",
    "forest": "#26103c",
    "water": "#0e1f4d",
    "waterInk": "#a9e6ff",
    "label": "#fff4b8",
    "halo": "#1f0830",
    "contour": "#5a2a7a",
    "contourIndex": "#7a3a9a",
    "rainbow": [
      "#ff5fa2",
      "#ff9a4d",
      "#ffe04d",
      "#7ce06a",
      "#4dd6ff",
      "#9a7dff"
    ],
    "bands": null,
    "shadow": [
      "#000000",
      0.3
    ],
    "highlight": [
      "#ff5fe0",
      0.1
    ],
    "easy": "#9dff8a",
    "moderate": "#8ad8ff",
    "hard": "#ffaaa5",
    "unrated": "#ffc98a",
    "dash": false,
    "cased": false,
    "casing": "#1f0830",
    "road": "#57535c",
    "roadEdge": "#97929d",
    "route": "#ffe066",
    "routeCasing": "#1f0830",
    "track": "#ffa3e3",
    "trackCasing": "#1f0830",
    "me": "#c6a4ff",
    "closed": "#c7ba96",
    "poiWater": "#a4cede",
    "pois": {
      "blue": "#a4cede",
      "green": "#7adba6",
      "lapis": "#b6c7f7",
      "pink": "#f8b3e0",
      "red": "#f9b5c4",
      "slategray": "#c8c8ce",
      "tangerine": "#f5bb9c",
      "turquoise": "#5ad8e3"
    },
    "flavor": {
      "background": "#1f0a2e",
      "hospital": "#210c32",
      "industrial": "#210c32",
      "school": "#210c32",
      "pedestrian": "#200b30",
      "glacier": "#1f0a2e",
      "sand": "#200b2f",
      "beach": "#200b2f",
      "aerodrome": "#210c32",
      "runway": "#220c34",
      "zoo": "#230d35",
      "military": "#210c32",
      "pier": "#220c34",
      "buildings": "#230e36",
      "tunnel_other_casing": "#14071e",
      "tunnel_minor_casing": "#14071e",
      "tunnel_link_casing": "#14071e",
      "tunnel_major_casing": "#14071e",
      "tunnel_highway_casing": "#14071e",
      "tunnel_other": "#311d39",
      "tunnel_minor": "#311d39",
      "tunnel_link": "#311d39",
      "tunnel_major": "#311d39",
      "tunnel_highway": "#311d39",
      "minor_service_casing": "#14071e",
      "minor_casing": "#14071e",
      "link_casing": "#14071e",
      "major_casing_late": "#14071e",
      "highway_casing_late": "#14071e",
      "other": "#3c2840",
      "minor_service": "#3c2840",
      "minor_a": "#3c2840",
      "minor_b": "#3c2840",
      "link": "#3c2840",
      "major_casing_early": "#14071e",
      "major": "#4c394a",
      "highway_casing_early": "#14071e",
      "highway": "#4c394a",
      "bridges_other_casing": "#14071e",
      "bridges_minor_casing": "#14071e",
      "bridges_link_casing": "#14071e",
      "bridges_major_casing": "#14071e",
      "bridges_highway_casing": "#14071e",
      "bridges_other": "#3c2840",
      "bridges_minor": "#3c2840",
      "bridges_link": "#3c2840",
      "bridges_major": "#4c394a",
      "bridges_highway": "#4c394a",
      "railway": "#6d5c5e",
      "boundaries": "#796865",
      "roads_label_minor": "#fff4b8",
      "roads_label_major": "#fff4b8",
      "address_label": "#fff4b8",
      "city_label": "#fff4b8",
      "subplace_label": "#fff4b8",
      "state_label": "#fff4b8",
      "country_label": "#fff4b8",
      "roads_label_minor_halo": "#1f0830",
      "roads_label_major_halo": "#1f0830",
      "address_label_halo": "#1f0830",
      "city_label_halo": "#1f0830",
      "subplace_label_halo": "#1f0830",
      "state_label_halo": "#1f0830",
      "landcover": {
        "barren": "#1f0a2e",
        "farmland": "#210c33",
        "forest": "#26103c",
        "glacier": "#1f0a2e",
        "grassland": "#230d35",
        "scrub": "#240e38",
        "urban_area": "#1f0a2e"
      }
    }
  },
  "tripreport": {
    "scheme": "light",
    "shapes": false,
    "land": "#c4f7a1",
    "forest": "#c4f7a1",
    "water": "#5ec8ff",
    "waterInk": "#000000",
    "label": "#000000",
    "halo": "#ffffff",
    "contour": "#000000",
    "contourIndex": "#000000",
    "rainbow": null,
    "bands": [
      "#c4f7a1",
      "#fff59a",
      "#ffd59e",
      "#ffb3d9",
      "#d4c2ff",
      "#a6ecff"
    ],
    "shadow": [
      "#000000",
      0
    ],
    "highlight": [
      "#ffffff",
      0
    ],
    "easy": "#075e24",
    "moderate": "#1a2fb3",
    "hard": "#000000",
    "unrated": "#6b3300",
    "dash": false,
    "cased": true,
    "casing": "#ffffff",
    "road": "#ffffff",
    "roadEdge": "#7d7d7d",
    "route": "#9c004f",
    "routeCasing": "#ffffff",
    "track": "#000000",
    "trackCasing": "#ffffff",
    "me": "#640073",
    "closed": "#313e28",
    "poiWater": "#0a3a4e",
    "pois": {
      "blue": "#0a3a4e",
      "green": "#0e3d24",
      "lapis": "#1a3170",
      "pink": "#5a2046",
      "red": "#5c212f",
      "slategray": "#39314d",
      "tangerine": "#542a02",
      "turquoise": "#003b41"
    },
    "flavor": {
      "background": "#c4f7a1",
      "hospital": "#c4f7a1",
      "industrial": "#c4f7a1",
      "school": "#c4f7a1",
      "pedestrian": "#c4f7a1",
      "glacier": "#c4f7a1",
      "sand": "#c4f7a1",
      "beach": "#c4f7a1",
      "aerodrome": "#c4f7a1",
      "runway": "#c4f7a1",
      "zoo": "#c4f7a1",
      "military": "#c4f7a1",
      "pier": "#c4f7a1",
      "buildings": "#c4f7a1",
      "tunnel_other_casing": "#a9d48a",
      "tunnel_minor_casing": "#a9d48a",
      "tunnel_link_casing": "#a9d48a",
      "tunnel_major_casing": "#a9d48a",
      "tunnel_highway_casing": "#a9d48a",
      "tunnel_other": "#b4e394",
      "tunnel_minor": "#b4e394",
      "tunnel_link": "#b4e394",
      "tunnel_major": "#b4e394",
      "tunnel_highway": "#b4e394",
      "minor_service_casing": "#a9d48a",
      "minor_casing": "#a9d48a",
      "link_casing": "#a9d48a",
      "major_casing_late": "#a9d48a",
      "highway_casing_late": "#a9d48a",
      "other": "#e7fcd9",
      "minor_service": "#e7fcd9",
      "minor_a": "#e7fcd9",
      "minor_b": "#e7fcd9",
      "link": "#e7fcd9",
      "major_casing_early": "#a9d48a",
      "major": "#f3fdec",
      "highway_casing_early": "#a9d48a",
      "highway": "#f3fdec",
      "bridges_other_casing": "#a9d48a",
      "bridges_minor_casing": "#a9d48a",
      "bridges_link_casing": "#a9d48a",
      "bridges_major_casing": "#a9d48a",
      "bridges_highway_casing": "#a9d48a",
      "bridges_other": "#e7fcd9",
      "bridges_minor": "#e7fcd9",
      "bridges_link": "#e7fcd9",
      "bridges_major": "#f3fdec",
      "bridges_highway": "#f3fdec",
      "railway": "#7fa169",
      "boundaries": "#769461",
      "roads_label_minor": "#000000",
      "roads_label_major": "#000000",
      "address_label": "#000000",
      "city_label": "#000000",
      "subplace_label": "#000000",
      "state_label": "#000000",
      "country_label": "#000000",
      "roads_label_minor_halo": "#ffffff",
      "roads_label_major_halo": "#ffffff",
      "address_label_halo": "#ffffff",
      "city_label_halo": "#ffffff",
      "subplace_label_halo": "#ffffff",
      "state_label_halo": "#ffffff",
      "landcover": {
        "barren": "#c4f7a1",
        "farmland": "#c4f7a1",
        "forest": "#c4f7a1",
        "glacier": "#c4f7a1",
        "grassland": "#c4f7a1",
        "scrub": "#c4f7a1",
        "urban_area": "#c4f7a1"
      }
    }
  }
};
// </themes:generated>

const FONTS = {
  regular: "IBM Plex Mono Regular",
  bold: "IBM Plex Mono Medium",
  italic: "IBM Plex Mono Italic",
};

// POI kinds this style draws from the trail tiles; the basemap's own copies are hidden.
const OWN_POI_KINDS = ["peak", "spring", "drinking_water", "waterfall", "viewpoint", "camp_site", "trailhead"];
const WATER_KINDS = ["spring", "drinking_water", "waterfall"];

const sourceSpec = (ref: SourceRef, extra: Record<string, unknown> = {}) => ({ ...ref, ...extra });

// Line width by zoom. Fire roads and tracks draw wider than footpaths. Zoom has to be the
// top-level input, so the kind factor (and a theme's difficulty factor) sits inside each stop.
function trailWidth(scale = 1, add = 0, factor?: ExpressionSpecification): ExpressionSpecification {
  const kind: ExpressionSpecification = ["match", ["get", "kind"], "track", 1.35, "bridleway", 1.15, 1];
  const stop = (w: number): ExpressionSpecification => ["+", factor ? ["*", kind, factor, w * scale] : ["*", kind, w * scale], add];
  // Thin at zoom 11 and 12, full from 13.
  return ["interpolate", ["exponential", 1.6], ["zoom"], 11, stop(0.8), 12.5, stop(1.1), 13, stop(2), 14, stop(2.4), 17, stop(3.8)];
}

// Closed to hikers: foot=no or private, or access=no or private without a foot=yes override.
const CLOSED: ExpressionSpecification = [
  "any",
  ["in", ["get", "foot"], ["literal", ["no", "private"]]],
  ["all",
    ["in", ["get", "access"], ["literal", ["no", "private"]]],
    ["!", ["in", ["get", "foot"], ["literal", ["yes", "designated", "permissive"]]]]],
];
const POOR: ExpressionSpecification = ["in", ["get", "trail_visibility"], ["literal", ["bad", "horrible", "no"]]];
// Only hikes are drawn: a way some hike uses (hike_id). A pack from before hike_id falls back to
// the way's name, then its difficulty. A followed route has its own layer and is not filtered.
const NAMED: ExpressionSpecification = ["any", ["has", "hike_id"], ["has", "name"], ["has", "difficulty"]];

/** A named theme's map treatments (docs/themes/HANDOFF.md section 4). Trailhead has none. */
type Look = {
  /** line-dasharray by difficulty, in line widths; null draws trails solid. */
  dash: ExpressionSpecification | null;
  /** Line width factor by difficulty: Pencil and Moonless draw hard trails 1.25 times as wide. */
  widen?: ExpressionSpecification;
  rainbow: string[] | null;
  bands: string[] | null;
  cased: boolean;
};
const TRAILHEAD: Look = { dash: null, rainbow: null, bands: null, cased: false };

function lookOf(name: FlavorName): Look {
  if (name === "light" || name === "dark") return TRAILHEAD;
  const m = THEME_MAPS[name];
  const byDifficulty = (...pairs: unknown[]) => ["match", ["get", "difficulty"], ...pairs] as unknown as ExpressionSpecification;
  // Pencil and Moonless have no trail colours, so the dash carries difficulty: easy very long
  // dashes, moderate long dashes, hard short dashes, not rated dots.
  // Quadrangle dashes every trail like a survey map, and not rated finer. line-dasharray is
  // data-driven in MapLibre 6.20, so one layer carries every pattern.
  const dash = m.shapes
    ? byDifficulty("easy", ["literal", [6, 1.2]], "moderate", ["literal", [3.3, 2]], "hard", ["literal", [1, 1.9]], ["literal", [0.4, 2.5]])
    : m.dash
      ? byDifficulty(["easy", "moderate", "hard"], ["literal", [3, 1.7]], ["literal", [0.8, 1.7]])
      : null;
  return { dash, widen: m.shapes ? byDifficulty("hard", 1.25, 1) : undefined, rainbow: m.rainbow, bands: m.bands, cased: m.cased };
}

function trailLayers(p: Palette, look: Look): LayerSpecification[] {
  const color: ExpressionSpecification = [
    "match", ["get", "difficulty"],
    "easy", p.trail.easy,
    "moderate", p.trail.moderate,
    "hard", p.trail.hard,
    p.trail.unrated,
  ];
  const width = trailWidth(1, 0, look.widen);
  const base = { source: "trails", "source-layer": "trail", minzoom: TRAIL_MIN_ZOOM } as const;
  // Every trail is dashed from zoom 13, where a solid line is a road. A theme that carries
  // difficulty in the dash keeps its own patterns at every zoom.
  const dash: ExpressionSpecification = look.dash ?? ["step", ["zoom"], ["literal", [1, 0]], DASH_ZOOM, ["literal", [3, 1.4]]];
  // A cased theme (Trip Report) puts every trail line on its casing, closed ones included, at every zoom.
  const casing: LayerSpecification = look.cased
    ? {
      id: "trail-casing", type: "line", ...base,
      filter: NAMED,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": p.casing, "line-width": trailWidth(1, 3, look.widen) },
    }
    : {
      id: "trail-casing", type: "line", ...base, minzoom: 12,
      filter: ["all", NAMED, ["!", CLOSED]],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": p.casing, "line-width": trailWidth(1, 2) },
    };
  // Butt caps: round ones would fill the gaps of a dashed line.
  return [
    casing,
    {
      id: "trail", type: "line", ...base,
      filter: ["all", NAMED, ["!", CLOSED], ["!", POOR]],
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": color, "line-width": width, "line-dasharray": dash },
    },
    // A faint trail draws thinner with a finer dash; a dashed theme keeps its difficulty dash.
    {
      id: "trail-faint", type: "line", ...base,
      filter: ["all", NAMED, ["!", CLOSED], POOR],
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": color, "line-width": trailWidth(0.6, 0, look.widen), "line-dasharray": look.dash ?? ["literal", [1.4, 1.8]] },
    },
    {
      id: "trail-closed", type: "line", ...base,
      filter: ["all", NAMED, CLOSED],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": p.trail.closed, "line-width": trailWidth(0.7), "line-dasharray": [0.1, 2.2] },
    },
  ];
}

// Trip Report's elevation bands start at these heights in metres. MapLibre 6.20 builds a
// color-relief ramp only from an interpolate expression (a step draws nothing), so each band
// edge is two stops a metre apart.
const BAND_EDGES = [0, 300, 700, 1200, 1800, 2500];

function bandsLayer(bands: string[]): LayerSpecification {
  const stops: Array<number | string> = [];
  BAND_EDGES.forEach((edge, i) => {
    if (i) stops.push(edge - 1, bands[i - 1]);
    stops.push(edge, bands[i]);
  });
  return {
    id: "elevation-bands", type: "color-relief", source: "terrain",
    paint: { "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...stops] as ExpressionSpecification },
  };
}

// Aurora and Liberty Cap: each index contour takes the next rainbow colour, level index modulo 6,
// and the lines between stay the theme's plain contour colour. The interval follows the zoom and
// units as contourOptions sets it (the tile's ele is already in display units), so zoom is the
// top-level step and each branch divides by its own index interval.
function rainbowContours(colors: string[], minor: string, h: HeightUnit): ExpressionSpecification {
  const thresholds = contourOptions(h).thresholds as Record<number, number[]>;
  const zooms = Object.keys(thresholds).map(Number).sort((a, b) => a - b);
  const byLevel = (interval: number): unknown[] => {
    const index = ["%", ["+", ["%", ["round", ["/", ["get", "ele"], interval]], 6], 6], 6];
    const hue = ["match", index, 0, colors[0], 1, colors[1], 2, colors[2], 3, colors[3], 4, colors[4], colors[5]];
    return ["case", ["==", ["get", "level"], 1], hue, minor];
  };
  const out: unknown[] = ["step", ["zoom"], byLevel(thresholds[zooms[0]][1])];
  for (const z of zooms.slice(1)) out.push(z, byLevel(thresholds[z][1]));
  return out as ExpressionSpecification;
}

function terrainLayers(p: Palette, withContours: boolean, look: Look, h: HeightUnit): LayerSpecification[] {
  const out: LayerSpecification[] = [
    // Trip Report's hillshade alphas are 0: its bands take the hillshade's place instead.
    look.bands ? bandsLayer(look.bands) : {
      id: "hillshade", type: "hillshade", source: "terrain",
      paint: {
        "hillshade-shadow-color": p.hillshade.shadow,
        "hillshade-highlight-color": p.hillshade.highlight,
        "hillshade-accent-color": p.hillshade.accent,
        "hillshade-exaggeration": 0.5,
      },
    },
  ];
  if (withContours) {
    const plain = {
      "line-color": ["match", ["get", "level"], 1, p.contour.index, p.contour.minor] as ExpressionSpecification,
      "line-width": ["match", ["get", "level"], 1, 0.9, 0.5] as ExpressionSpecification,
    };
    out.push({
      id: "contour", type: "line", source: "contours", "source-layer": "contours", minzoom: 11,
      paint: look.rainbow
        ? {
            // Faint, so the trails (drawn in the same hues, wider and opaque) stay the brightest
            // lines on the map.
            "line-color": rainbowContours(look.rainbow, p.contour.minor, h),
            "line-width": ["match", ["get", "level"], 1, 0.9, 0.5],
            "line-opacity": ["match", ["get", "level"], 1, 0.34, 0.6],
          }
        : look.bands
          ? { ...plain, "line-opacity": 0.55 }
          : plain,
    });
  }
  return out;
}

// Peak heights come in metres; contour lines already carry the units on screen (contourOptions).
const peakHeightText = (h: HeightUnit): ExpressionSpecification => [
  "concat", ["number-format", ["round", ["*", ["to-number", ["get", "ele"]], h.perMetre]], { locale: "en-US" }], h.label,
];

function labelLayers(p: Palette, withContours: boolean, h: HeightUnit): LayerSpecification[] {
  const text = { "text-color": p.label, "text-halo-color": p.halo, "text-halo-width": 1.4 };
  const unit = h.label;
  const height = peakHeightText(h);
  const out: LayerSpecification[] = [];
  if (withContours) {
    out.push({
      id: "contour-label", type: "symbol", source: "contours", "source-layer": "contours", minzoom: 14,
      filter: ["==", ["get", "level"], 1],
      layout: {
        "symbol-placement": "line",
        "text-field": ["concat", ["number-format", ["get", "ele"], { locale: "en-US" }], unit],
        "text-font": [FONTS.regular],
        "text-size": 10,
        "symbol-spacing": 320,
      },
      paint: text,
    });
  }
  out.push(
    {
      id: "trail-label", type: "symbol", source: "trails", "source-layer": "trail", minzoom: DASH_ZOOM,
      filter: ["any", ["has", "hike_name"], ["has", "name"]],
      layout: {
        "symbol-placement": "line",
        "text-field": ["coalesce", ["get", "hike_name"], ["get", "name"]],
        "text-font": [FONTS.regular],
        "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 16, 13],
        // Winding trails: a high bend limit and close repeats, so the name still finds room.
        "symbol-spacing": 160,
        "text-max-angle": 55,
      },
      paint: text,
    },
    {
      id: "poi-dot", type: "circle", source: "trails", "source-layer": "poi",
      filter: ["in", ["get", "kind"], ["literal", OWN_POI_KINDS]],
      minzoom: 12,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 2.2, 16, 4],
        "circle-color": ["case", ["in", ["get", "kind"], ["literal", WATER_KINDS]], p.water, p.label],
        "circle-stroke-color": p.halo,
        "circle-stroke-width": 1.2,
      },
    },
    {
      id: "poi-label", type: "symbol", source: "trails", "source-layer": "poi",
      filter: ["all", ["in", ["get", "kind"], ["literal", OWN_POI_KINDS.filter((k) => k !== "peak")]], ["has", "name"]],
      minzoom: 13,
      layout: {
        "text-field": ["get", "name"],
        "text-font": [FONTS.regular],
        "text-size": 11,
        "text-anchor": "top",
        "text-offset": [0, 0.5],
        "text-max-width": 9,
      },
      paint: { ...text, "text-color": ["case", ["in", ["get", "kind"], ["literal", WATER_KINDS]], p.water, p.label] },
    },
    peakLayer(text, height, false),
    hikeNameLayer(p, false),
  );
  return out;
}

// The basemap's POI labels, minus the kinds this style draws itself. Its text colour falls back
// to the land colour for kinds outside its lists, which hides the text; that fallback becomes
// the label colour.
function ownPois(layer: LayerSpecification, p: Palette): LayerSpecification {
  if (layer.type !== "symbol") return layer;
  const color = layer.paint?.["text-color"];
  const paint = { ...layer.paint };
  if (Array.isArray(color) && color[0] === "case") paint["text-color"] = [...color.slice(0, -1), p.label] as ExpressionSpecification;
  return {
    ...layer,
    filter: ["all", (layer.filter ?? true) as ExpressionSpecification, ["!", ["in", ["get", "kind"], ["literal", OWN_POI_KINDS]]]],
    paint,
  };
}

/** `a` moved a share `t` of the way to `b`, both #rrggbb. */
function blend(a: string, b: string, t: number): string {
  const at = (h: string, i: number) => parseInt(h.slice(1 + i, 3 + i), 16);
  return `#${[0, 2, 4].map((i) => Math.round(at(a, i) + (at(b, i) - at(a, i)) * t).toString(16).padStart(2, "0")).join("")}`;
}

/** Relative luminance of linear channels, as WCAG counts it. */
const lum = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const linear = (hex: string) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });

/**
 * The green parks are filled with: green, at the brightness of the flavor's own woods, so every
 * line and label that holds 7:1 on the woods holds it on a park too. A theme with no colour
 * (shapes) keeps its grey woods.
 */
export function parkColor(name: FlavorName): string {
  const m = name === "light" || name === "dark" ? null : THEME_MAPS[name];
  const scheme = flavorScheme(name);
  const woods = m ? m.forest : ((PALETTE[scheme].flavor.wood_a ?? namedFlavor(scheme).wood_a) as string);
  if (m?.shapes) return woods;
  const green = linear("#4cae58");
  // Dark woods are nearly black, too dim to show a hue, so a dark park sits a touch above them.
  const want = scheme === "dark" ? lum(linear(woods)) * 1.04 : lum(linear(woods)) * 1.01;
  const at = lum(green);
  // Toward white or black in linear light until the brightness matches.
  const mixed = want > at ? green.map((c) => c + (1 - c) * ((want - at) / (1 - at))) : green.map((c) => (c * want) / at);
  const srgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return `#${mixed.map((c) => Math.round(srgb(c) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function parkLayers(p: Palette, name: FlavorName): LayerSpecification[] {
  const base = { source: "trails", "source-layer": "park", minzoom: 6 } as const;
  const green = parkColor(name);
  return [
    {
      id: "park-fill", type: "fill", ...base,
      paint: { "fill-color": green, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 10, 1, 13, 0.5] },
    },
    {
      id: "park-line", type: "line", ...base,
      paint: { "line-color": blend(green, p.label, 0.35), "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 14, 1], "line-opacity": ["interpolate", ["linear"], ["zoom"], 11, 1, 14, 0.4] },
    },
  ];
}

/** Parks go under the hill shading. Trip Report's elevation bands are opaque, so there they go
 *  over the bands and fade out, giving the bands back close in. */
function withParks(terrain: LayerSpecification[], parks: LayerSpecification[], look: Look): LayerSpecification[] {
  if (!look.bands) return [...parks, ...terrain];
  const faded = parks.map((l) => (l.type === "fill" ? { ...l, paint: { ...l.paint, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 10, 1, 13, 0] } } : l)) as LayerSpecification[];
  return [terrain[0], ...faded, ...terrain.slice(1)];
}

// Where a hike's name may sit around its point, in ems, tried in this order.
const NAME_ANCHORS = [0.6, 2.2].flatMap((r) => [
  "top", [0, r], "bottom", [0, -r], "left", [r, 0], "right", [-r, 0],
  "top-left", [r, r], "top-right", [-r, r], "bottom-left", [r, -r], "bottom-right", [-r, -r],
]) as unknown as ExpressionSpecification;

/** Peak names, in two layers: below zoom 13 they sit under hike names and give way to them. */
function peakLayer(text: Record<string, unknown>, height: ExpressionSpecification, far: boolean): LayerSpecification {
  return {
    id: far ? "peak-label-far" : "peak-label", type: "symbol", source: "trails", "source-layer": "poi",
    // Further out than zoom 13, only peaks with a name: bare heights crowd out hike names.
    filter: far ? ["all", ["==", ["get", "kind"], "peak"], ["has", "name"]] : ["==", ["get", "kind"], "peak"],
    ...(far ? { minzoom: 12, maxzoom: DASH_ZOOM } : { minzoom: DASH_ZOOM }),
    layout: {
      "text-field": [
        "case",
        ["all", ["has", "name"], ["has", "ele"]], ["format", ["get", "name"], {}, "\n", {}, height, { "font-scale": 0.85 }],
        ["has", "name"], ["get", "name"],
        ["has", "ele"], height,
        "",
      ],
      "text-font": [FONTS.bold],
      "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10, 14, 12],
      "text-anchor": "top",
      "text-offset": [0, 0.45],
      "text-max-width": 8,
      "symbol-sort-key": ["-", 0, ["to-number", ["get", "ele"], 0]],
    },
    paint: text,
  };
}

/**
 * Names from the search file, so a hike reads before its line has room for one. Zoom 11 and 12
 * name each hike once, at its middle, and give way to park names; from 13 the trailhead is named
 * too. Curated hikes win a collision; from 13, longer ones next.
 */
function hikeNameLayer(p: Palette, far: boolean): LayerSpecification {
  return {
    id: far ? "hike-name-far" : "hike-name", type: "symbol", source: HIKE_NAMES,
    ...(far ? { minzoom: TRAIL_MIN_ZOOM, maxzoom: DASH_ZOOM, filter: ["==", ["get", "where"], "middle"] as ExpressionSpecification } : { minzoom: DASH_ZOOM }),
    layout: {
      "text-field": ["get", "name"],
      "text-font": [FONTS.bold],
      "text-size": ["interpolate", ["linear"], ["zoom"], 11, 11, 15, 13],
      // Close to the point first, then further out, so a crowded spot still finds room.
      "text-variable-anchor-offset": NAME_ANCHORS,
      "text-max-width": 9,
      // Zoom 11 is the most crowded view, so its names sit closer together.
      "text-padding": far ? ["step", ["zoom"], 0, 12, 2] : 4,
      // Far out, only curated hikes go first: ranking by length would always drop the short ones.
      "symbol-sort-key": far
        ? ["case", ["==", ["get", "curated"], true], 0, 1]
        : ["-", ["case", ["==", ["get", "curated"], true], 0, 10000], ["to-number", ["get", "km"], 0]],
    },
    paint: { "text-color": p.label, "text-halo-color": p.halo, "text-halo-width": 1.4 },
  };
}

/** Out to zoom 13 only cities and towns are named: a village's or hamlet's label would take a hike's. */
function ownPlaces(layer: LayerSpecification): LayerSpecification {
  if (layer.id !== "places_locality" || layer.type !== "symbol") return layer;
  const town: ExpressionSpecification = ["in", ["get", "kind_detail"], ["literal", ["city", "town"]]];
  return { ...layer, filter: ["all", ["==", ["get", "kind"], "locality"], ["step", ["zoom"], town, DASH_ZOOM, true]] };
}

function parkNameLayer(p: Palette): LayerSpecification {
  return {
    id: "park-name", type: "symbol", source: PARK_NAMES, minzoom: 8,
    layout: {
      "text-field": ["get", "name"],
      "text-font": [FONTS.italic],
      "text-size": ["interpolate", ["linear"], ["zoom"], 8, 10, 13, 13],
      "text-max-width": 9,
      "text-padding": 1,
      // Below the park's label point, leaving the point itself to a hike that starts or turns there.
      "text-offset": [0, 2.5],
      "symbol-sort-key": ["-", 0, ["to-number", ["get", "hikes"], 0]],
    },
    paint: { "text-color": p.label, "text-halo-color": p.halo, "text-halo-width": 1.4 },
  };
}

// Road widths by zoom, wider than any trail, so the two never read alike.
const ROAD_WIDTHS: Record<string, number[]> = {
  minor_service: [13, 1.5, 15, 4.5, 18, 12],
  minor: [11, 0.6, 13, 3.5, 15, 7.5, 18, 20],
  link: [13, 3, 15, 6.5, 18, 16],
  major: [7, 0.6, 11, 2, 13, 5, 15, 10, 18, 24],
  highway: [6, 0.9, 11, 3, 13, 6, 15, 11, 18, 26],
};
const ROAD_ID = /^roads_(?:bridges_)?(minor_service|minor|link|major|highway)(_casing(?:_early|_late)?)?$/;
// The basemap's own paths, which would put unnamed lines back on the map. Trails come from the
// trail tiles only.
const PATH_LAYERS = /^roads_(?:(?:tunnels|bridges)_)?other(?:_casing)?$|^roads_labels_minor$/;

/** A basemap road layer redrawn solid and neutral with an edge line, and paths taken out. */
function ownRoads(layer: LayerSpecification, p: Palette): LayerSpecification {
  if (PATH_LAYERS.test(layer.id) && "filter" in layer) {
    return { ...layer, filter: ["all", layer.filter, ["!=", "kind", "path"]] } as LayerSpecification;
  }
  const m = ROAD_ID.exec(layer.id);
  if (!m || layer.type !== "line") return layer;
  const [, kind, casing] = m;
  const stops = ROAD_WIDTHS[kind];
  const width = ["interpolate", ["exponential", 1.6], ["zoom"], ...stops] as unknown as ExpressionSpecification;
  const paint: Record<string, unknown> = { ...layer.paint };
  if (casing) {
    paint["line-color"] = p.road.edge;
    paint["line-gap-width"] = width;
    // No edge further out than zoom 11: hundreds of edged streets would bury the parks and towns.
    const from = Math.max(stops[0], 11);
    paint["line-width"] = ["interpolate", ["linear"], ["zoom"], from, 0, from + 1.5, 1, 17, 1.5];
  } else {
    paint["line-color"] = p.road.fill;
    paint["line-width"] = width;
  }
  return { ...layer, paint } as LayerSpecification;
}

/** Parks read as green from far out, also on a pack with no park layer of its own. */
function ownParks(layer: LayerSpecification): LayerSpecification {
  if (layer.id !== "landuse_park" || layer.type !== "fill") return layer;
  return { ...layer, paint: { ...layer.paint, "fill-opacity": 1 } };
}

const rgba = ([hex, alpha]: [string, number]) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

/** Light or dark: the Protomaps flavor and the sprite sheet a flavor builds on. */
export function flavorScheme(name: FlavorName): "light" | "dark" {
  return name === "light" || name === "dark" ? name : THEME_MAPS[name].scheme;
}

/** The colours a flavor draws with: Trailhead's PALETTE, or a named theme's from THEME_MAPS. */
export function palette(name: FlavorName): Palette {
  if (name === "light" || name === "dark") return PALETTE[name];
  const m = THEME_MAPS[name];
  return {
    flavor: {
      ...m.flavor,
      earth: m.land,
      park_a: parkColor(name),
      park_b: parkColor(name),
      wood_a: m.forest,
      wood_b: m.forest,
      scrub_a: m.forest,
      scrub_b: m.forest,
      water: m.water,
      ocean_label: m.waterInk,
      pois: m.pois as unknown as ProtomapsFlavor["pois"],
    },
    trail: { easy: m.easy, moderate: m.moderate, hard: m.hard, unrated: m.unrated, closed: m.closed },
    casing: m.cased ? m.casing : "rgba(0, 0, 0, 0)",
    road: { fill: m.road, edge: m.roadEdge },
    label: m.label,
    halo: m.halo,
    water: m.poiWater,
    contour: { minor: m.contour, index: m.contourIndex },
    hillshade: { shadow: rgba(m.shadow), highlight: rgba(m.highlight), accent: "rgba(0, 0, 0, 0)" },
  };
}

export function protomapsFlavor(name: FlavorName): ProtomapsFlavor {
  const base = namedFlavor(flavorScheme(name));
  const p = palette(name);
  return {
    ...base,
    ...FONTS,
    ...p.flavor,
    ...(name === "light" || name === "dark" ? { park_a: parkColor(name), park_b: parkColor(name) } : {}),
    pois: { ...base.pois!, ...p.flavor.pois },
    landcover: { ...base.landcover!, ...p.flavor.landcover },
  };
}

export function trailStyle(name: FlavorName, src: PackSources, heights: HeightUnit = FEET): StyleSpecification {
  const p = palette(name);
  const look = lookOf(name);
  const flavor = protomapsFlavor(name);
  const all = protomapsLayers("base", flavor, { lang: "en" });
  const labelIds = new Set(protomapsLayers("base", flavor, { lang: "en", labelsOnly: true }).map((l) => l.id));
  const basemap = all.filter((l) => !labelIds.has(l.id)).map((l) => ownParks(ownRoads(l, p)));
  const basemapLabels = all.filter((l) => labelIds.has(l.id)).map((l) => (l.id === "pois" ? ownPois(l, p) : ownPlaces(ownRoads(l, p))));
  // Park names go under town names, so a city wins the space when the two meet.
  const placesAt = basemapLabels.findIndex((l) => l.id.startsWith("places_"));
  // Later layers are placed first: far out, park names beat hike names.
  const [peaks, peakHeight] = [{ "text-color": p.label, "text-halo-color": p.halo, "text-halo-width": 1.4 }, peakHeightText(heights)];
  basemapLabels.splice(placesAt, 0, peakLayer(peaks, peakHeight, true), hikeNameLayer(p, true), parkNameLayer(p));
  // Hillshade and contours go under water and roads, over land cover.
  const waterAt = basemap.findIndex((l) => l.id === "water");
  const withContours = Boolean(src.contours);
  const sources: StyleSpecification["sources"] = {
    base: sourceSpec(src.base, {
      type: "vector",
      attribution: '<a href="https://protomaps.com">Protomaps</a> &copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    }) as StyleSpecification["sources"][string],
    trails: sourceSpec(src.trails, { type: "vector", minzoom: 6, maxzoom: 14 }) as StyleSpecification["sources"][string],
    terrain: sourceSpec(src.terrain, {
      type: "raster-dem",
      encoding: "terrarium",
      tileSize: 512,
      maxzoom: 12,
      attribution: '<a href="https://mapterhorn.com/attribution">&copy; Mapterhorn</a>',
    }) as StyleSpecification["sources"][string],
    [HIKE_NAMES]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    [PARK_NAMES]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
  };
  if (src.contours) sources.contours = sourceSpec(src.contours, { type: "vector", maxzoom: 15 }) as StyleSpecification["sources"][string];
  return {
    version: 8,
    glyphs: src.glyphs,
    sprite: src.sprite,
    sources,
    layers: [
      ...basemap.slice(0, waterAt),
      ...withParks(terrainLayers(p, withContours, look, heights), parkLayers(p, name), look),
      ...basemap.slice(waterAt),
      ...trailLayers(p, look),
      ...basemapLabels,
      ...labelLayers(p, withContours, heights),
    ],
  };
}
