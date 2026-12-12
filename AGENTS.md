# CalTrails

An offline hiking app for Android. Web app in a Capacitor shell, MapLibre maps read from PMTiles region packs, a Kotlin recorder plugin, and a recap Worker. Read `README.md` for the layout and `CONTRIBUTING.md` for the rules.

Commands: `npm run typecheck`, `npm test`, `npm run build`, `npm run dev` (needs a pack in `pipeline/out/marin`, built with `node pipeline/build-region.mjs marin -122.75,37.82,-122.45,38.05`).

Rules:

1. No map data, packs, recorded tracks, keys or `.env` files in git.
2. Never fetch or copy content from alltrails.com or any hiking or review site. Curated hike figures come from the managing agency's own page.
3. Unknown stays unknown: `null`, never a guessed default.
4. Text and trail lines hold 7:1 contrast in every theme. Run `npm run check:themes` after touching `docs/themes/themes.json`.
5. A change to a pack file updates `pipeline/FORMAT.md` in the same commit.
6. The Android package `com.reductivist.switchback` keeps the old codename on purpose.
