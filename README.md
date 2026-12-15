# CalTrails

[![CI](https://github.com/jsabutis/caltrails/actions/workflows/ci.yml/badge.svg)](https://github.com/jsabutis/caltrails/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An offline hiking app for Android. Topo maps, trail search, live position on the trail and a hike recorder all run on the phone, so nothing breaks when the signal does.

<p align="center">
  <img src="docs/screenshots/explore.png" alt="Explore tab listing curated hikes with distance, climb, time and difficulty" width="230">
  <img src="docs/screenshots/map.jpg" alt="Map tab showing Mount Tamalpais with contour lines, hill shading and trails colored by difficulty" width="230">
  <img src="docs/screenshots/you.png" alt="You tab in dark mode with weekly distance bars and hiking milestones" width="230">
</p>

The screenshots come from the web build running on the Marin region pack with sample hikes.

## What it does

1. **Explore.** Search the hikes, parks and places in a region, about 21,700 of them in Northern California. Filter by distance, climb, difficulty and dogs. Hikes marked curated carry figures taken from the managing agency's own page, such as the National Park Service.
2. **Map.** A topo map with contour lines, hill shading and trails colored by difficulty. Every tile is read from a file on the phone.
3. **Trail page.** An elevation profile you can drag, sun times, a "back by" line that compares your finish time to sunset, and the National Weather Service forecast when you have signal.
4. **Live.** Your position on the trail, the next junction, spoken off-route alerts and an arrival estimate. It reads trail junctions from the region's trail graph, so it needs no network.
5. **Record.** A native Kotlin foreground service records the hike with the screen off. GPX and KML files import.
6. **You.** Totals by week, month, year and all time, weekly distance bars, milestones, park stamps worked out from your track, and a page for each hike with splits and pace.
7. **Recap links.** Share a finished hike as a web page with its map, stats and photos. The phone builds the page and uploads it to a small Cloudflare Worker you run yourself.
8. **Twelve themes.** From a quiet monotone to a loud psychedelic one. Every theme holds 7:1 contrast on text, icons and trail lines, and a script fails the build if one slips.

CalTrails is in active development. It targets Android first and has been tested mostly on a Pixel 8 Pro. Expect rough edges.

## How it works

The app is a web app in a Capacitor shell. Maps and data come from region packs, a set of files built by the pipeline in this repo and copied onto the phone.

1. **Pipeline** (`pipeline/`). `build-region.mjs` turns an OpenStreetMap extract, a Protomaps basemap, Mapterhorn terrain, PAD-US park outlines and canopy heights into one pack: vector tiles as PMTiles, a search index, a trail graph and a park file.
2. **App** (`app/`). TypeScript on MapLibre GL JS. It reads the pack with byte-range requests, so a 1.4 GB region never loads into memory.
3. **Recorder** (`native/switchback-recorder/`). A Capacitor plugin in Kotlin: the recording service, navigation, voice cues and the track library.
4. **Recap** (`recap/` and `worker/`). The recap page and the Worker that stores recaps in R2. The phone holds the share secret, and recaps live at unguessable addresses.

The original codename was Switchback, so a few identifiers, such as the Android package `com.reductivist.switchback`, keep the old name on purpose. Renaming them would orphan existing installs.

## Run it in a browser

You need Node 22.18 or newer. The browser build uses a stand-in for the phone plugin, so the You and Record tabs show sample hikes.

```sh
git clone https://github.com/jsabutis/caltrails.git
cd caltrails
npm install
```

The app needs a region pack before the maps draw. Build the small Marin pack, about 60 MB, with these tools on your PATH: Java 21 or newer, [osmium-tool](https://osmcode.org/osmium-tool/) and the [pmtiles CLI](https://docs.protomaps.com/pmtiles/cli).

```sh
node pipeline/build-region.mjs marin -122.75,37.82,-122.45,38.05
npm run dev
```

The dev server serves `pipeline/out/marin/` as the pack. Add `?phone=0` to the address to turn the sample-hike stand-in off, or `?phone=reset` to start with fresh samples. Downloads are cached in `pipeline/.cache/` and neither folder is ever committed.

Curated hikes exist for Northern California only. A pack built for another region still has the full OpenStreetMap hike index but no curated hikes.

## Build the Android app

Install Android Studio and its SDK, plug in a phone with USB debugging on, then run these commands.

```sh
npm run android
```

That builds the web app, syncs it into the Capacitor project and installs it. Copy a built pack to the phone with `node app/test/push-packs.mjs pipeline/out/<region>`. The app finds packs in its own folder under `Android/data/com.reductivist.switchback/files/packs`.

## Check your work

```sh
npm run typecheck   # tsc
npm test            # the checks that need no phone, pack or recorded tracks
npm run build       # typecheck and production build
```

The gates in `app/test/` and `native/` drive the real app in a headless browser or on a phone. They need a built pack, and some need [Playwright](https://playwright.dev). Set `PLAYWRIGHT_DIR` to the folder holding it, or install it in `node_modules`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Repository map

1. `app/` is the web app: tabs, map styles, themes, search and the You screens.
2. `android/` and `native/` hold the Capacitor project, the Kotlin recorder plugin and the phone gates.
3. `pipeline/` builds region packs and curates hikes from agency pages. `pipeline/FORMAT.md` documents every pack file.
4. `recap/` and `worker/` are the shared recap page and its Worker. `recap/FORMAT.md` is the contract between phone, Worker and page.
5. `docs/themes/` holds the theme definitions and the 7:1 contrast gate.

## Data and attribution

No map data is stored in this repository. The pipeline downloads it at build time and the app shows the required credits on every map.

1. Trails and places: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the ODbL.
2. Basemap: [Protomaps](https://protomaps.com), built from OpenStreetMap data.
3. Terrain: [Mapterhorn](https://mapterhorn.com).
4. Park outlines and managers: the USGS Protected Areas Database of the United States (PAD-US).
5. Curated hike figures: written by hand from each agency's own trail pages. Every entry cites its page. Nothing is copied from hiking sites or review sites.
6. Shade along each hike: the [High Resolution Canopy Height Maps](https://registry.opendata.aws/dataforgood-fb-forests/) by Meta and the World Resources Institute (2024), under CC BY 4.0. Source imagery © 2016 Maxar. Only one number per hike reaches the phone.
7. Forecasts: the National Weather Service, fetched only when you open a trail page.

If you build and distribute your own packs, you take on these licenses. The ODbL asks you to credit OpenStreetMap and to share alike any database you derive from it.

## Contributing

Bug reports, fixes and new region packs are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security problem, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## License

[MIT](LICENSE). Fonts in `app/public/fonts` are under the SIL Open Font License, each with its license file beside it.

CalTrails is not affiliated with AllTrails, CalTopo or any park agency.
