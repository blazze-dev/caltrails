# Contributing to CalTrails

Thanks for wanting to help. CalTrails is a small project run by one maintainer, so a short, focused pull request gets reviewed fastest.

## Before you start

1. Search the [open issues](https://github.com/jsabutis/caltrails/issues) first. Issues labeled `good first issue` are a gentle way in.
2. For anything bigger than a bug fix, open an issue and describe the change before you write it. That saves you from building something that does not fit.
3. Read the [Code of Conduct](CODE_OF_CONDUCT.md). It applies to every issue, pull request and discussion.

## What fits the project

CalTrails is an offline-first hiking app for one hiker. These principles decide most questions:

1. **Offline first.** A feature that needs the network must still behave sensibly without it, and must say plainly when it is stale.
2. **No accounts, ads or tracking.** No request may carry anything about the person. The only network calls today are map pack downloads, the National Weather Service forecast and the recap upload, which the user starts.
3. **Unknown stays unknown.** The pipeline never fills a guess. A missing value is `null`, and the app shows nothing or "unknown", never a default.
4. **Source data fairly.** Curated hike figures come from the managing agency's own page and cite it. Never copy content from AllTrails, other hiking sites, review sites or blogs, and never scrape them.
5. **Readable first.** Text and trail lines hold 7:1 contrast in every theme.

## Set up

You need Node 22.18 or newer. The [README](README.md) covers the full setup, including building a region pack.

```sh
npm install
node pipeline/build-region.mjs marin -122.75,37.82,-122.45,38.05
npm run dev
```

## Check your change

Run these before you open a pull request. CI runs the same ones.

```sh
npm run typecheck
npm test
npm run build
```

`npm test` runs the checks that need no phone, pack or recorded tracks. If your change touches a screen, also run the gate that covers it. The gates live in `app/test/` and `native/`, and each file begins with a comment saying what it drives and how to run it. Most need a built pack and [Playwright](https://playwright.dev), found through `PLAYWRIGHT_DIR` or `node_modules`. The phone gates need an Android device with USB debugging, and they never touch your own hike data: they save it first and restore it after.

If you cannot run a gate, say so in the pull request and the maintainer will run it.

## Common changes

**A new theme.** Add an entry to `docs/themes/themes.json`, run `node docs/themes/derive.mjs` to fill the derived tokens, then `npm run check:themes`. A theme with any pair under 7:1 does not ship.

**A curated hike.** Entries live in `pipeline/curated/`. Read `pipeline/curated/SCHEMA.md` first. Each entry needs the agency page it came from, and only agency pages count as sources.

**A new region.** Run `build-region.mjs` with a name and a bounding box. If a region needs a pinned size or extra extracts, add it to `REGIONS` in `pipeline/build-region.mjs`.

**A pack file change.** Update `pipeline/FORMAT.md` in the same pull request. The app refuses a file whose `format` it does not know.

## Pull requests

1. Branch from `main` and keep the change to one idea. Unrelated cleanups go in a separate pull request.
2. Write commit messages as `area: what changed`, such as `explore: fold abbreviations in search`. Keep the subject under 72 characters.
3. Never commit map data, packs, recorded tracks, keys, `.env` files or keystores. The `.gitignore` covers most of them, and you are the last check.
4. Add or update a check when you fix a bug, so it stays fixed.
5. For a visible change, add a screenshot to the pull request, in light and dark.

## Licensing

CalTrails is MIT licensed. By opening a pull request you agree that your contribution is licensed the same way.
