# Themes

CalTrails ships twelve themes, from Pencil (monotone) to Trip Report (psychedelic). Each one restyles the map, Explore and the live hike screen. Trailhead is the default, with a light and a dark variant.

- `themes.json`: every theme's screen and map colors, typeface and motion. This is the source for the app's theme tokens.
- `contrast.js`: checks every text, icon and trail-line pair at 7:1, including map lines against land and woods under full hill shading.
- `check.mjs`: the contrast gate. Run it with `node docs/themes/check.mjs`. Any theme with a pair under 7:1 fails.
- Map rules: roads are neutral greys (`map.road`, `map.roadEdge`), and on a dark map "hard" is never white. `pipeline/check-contrast.mjs` also keeps trail colors apart from roads.
- `derive.mjs`: derives the shared tokens from `themes.json`.

To add a theme, add an entry to `themes.json` and run the gate. A theme that fails contrast does not ship.
