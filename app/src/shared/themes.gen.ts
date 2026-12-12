// Generated from docs/themes/themes.json by app/style/build-themes.mjs. Do not edit by hand.
// The eleven named themes, quiet to loud, as Settings lists them after Same as the phone, Light
// and Dark. Swatches are ground, button colour and route colour.

export const NAMED_THEME_IDS = ["pencil","moonless","quadrangle","granite","slickrock","blaze","alpenglow","wayside","aurora","libertycap","tripreport"] as const;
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
export const TRAILHEAD_SWATCHES: { light: [string, string, string]; dark: [string, string, string] } = {"light":["#ffffff","#1f4a31","#4f1078"],"dark":["#1c211e","#a9d9b8","#e7c6ef"]};

export const NAMED_THEMES: readonly NamedTheme[] = [
  {
    "id": "pencil",
    "name": "Pencil",
    "scheme": "light",
    "swatch": [
      "#ffffff",
      "#141414",
      "#000000"
    ],
    "shapes": true,
    "gradient": false,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "moonless",
    "name": "Moonless",
    "scheme": "dark",
    "swatch": [
      "#000000",
      "#f0f0f0",
      "#ffffff"
    ],
    "shapes": true,
    "gradient": false,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "quadrangle",
    "name": "Quadrangle",
    "scheme": "light",
    "swatch": [
      "#fbfaf4",
      "#6b3a1a",
      "#861810"
    ],
    "shapes": false,
    "gradient": false,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "granite",
    "name": "Granite",
    "scheme": "dark",
    "swatch": [
      "#1b2127",
      "#cfe36b",
      "#d9ef72"
    ],
    "shapes": false,
    "gradient": false,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "slickrock",
    "name": "Slickrock",
    "scheme": "light",
    "swatch": [
      "#f6e3cf",
      "#8a2c12",
      "#4a1466"
    ],
    "shapes": false,
    "gradient": false,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "blaze",
    "name": "Blaze",
    "scheme": "dark",
    "swatch": [
      "#0d0d0d",
      "#ff7a1a",
      "#ff8a2e"
    ],
    "shapes": false,
    "gradient": false,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "alpenglow",
    "name": "Alpenglow",
    "scheme": "light",
    "swatch": [
      "#ffe6d8",
      "#8c1d5c",
      "#5e0f3c"
    ],
    "shapes": false,
    "gradient": true,
    "motion": null,
    "stripes": false,
    "edge": null
  },
  {
    "id": "wayside",
    "name": "Wayside",
    "scheme": "light",
    "swatch": [
      "#f6d98e",
      "#7a3410",
      "#5e1206"
    ],
    "shapes": false,
    "gradient": false,
    "motion": null,
    "stripes": true,
    "edge": null
  },
  {
    "id": "aurora",
    "name": "Aurora",
    "scheme": "dark",
    "swatch": [
      "#060b16",
      "#6fffc4",
      "#d4b0ff"
    ],
    "shapes": false,
    "gradient": true,
    "motion": "drift",
    "stripes": false,
    "edge": null
  },
  {
    "id": "libertycap",
    "name": "Liberty Cap",
    "scheme": "dark",
    "swatch": [
      "#2a0b3d",
      "#ffe066",
      "#ffe066"
    ],
    "shapes": false,
    "gradient": true,
    "motion": "drift",
    "stripes": false,
    "edge": "ring"
  },
  {
    "id": "tripreport",
    "name": "Trip Report",
    "scheme": "light",
    "swatch": [
      "#ffb3d9",
      "#000000",
      "#9c004f"
    ],
    "shapes": false,
    "gradient": true,
    "motion": null,
    "stripes": false,
    "edge": "solid"
  }
] satisfies readonly NamedTheme[];
