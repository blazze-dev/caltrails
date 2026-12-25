# Region pack format

Every file the app reads from a region pack, as `build-region` writes it to `pipeline/out/<id>/`. Region id `norcal` in the examples. Lane D owns this file. A job that changes a file's format changes this document in the same commit and says so in its report.

Conventions for every file below:

- Coordinates are `[lon, lat]` in WGS84 degrees, in that order, unless a field says otherwise.
- Units are metric and named in the field: `Km`, `M` (metres), `H` (hours). The app converts for display (job 2.14).
- `null` means unknown. Unknown stays unknown: the pipeline never fills a guess, and the app shows nothing or "unknown", never a default.
- Every JSON file has a top-level `format` (integer, 1 today). The app refuses a file whose `format` it does not know.
- Text is UTF-8.

## Files

| Kind | File | Read how | Job |
|---|---|---|---|
| manifest | `manifest.json` | whole, first | 1.1 |
| base | `norcal-base.pmtiles` | PMTiles `FileSource` | 0.2 |
| trails | `norcal-trails.pmtiles` | PMTiles `FileSource` | 1.2, rebuilt in 2.7 |
| terrain | `norcal-terrain.pmtiles` | PMTiles `FileSource` | 1.3 |
| search | `norcal-search.json` | whole, at start | 2.3 (first), 2.7 |
| places | `norcal-places.json` | whole, at start | 2.7 |
| geometry | `norcal-geometry.jsonl` | one record at a time, `File.slice` with the byte range from `norcal-search.json` | 2.7 |
| graph | `norcal-graph.bin` | whole, as an `ArrayBuffer`, read with `pipeline/lib/graph.mjs` | 2.2 |
| parks | `norcal-parks.json` | whole, when the app works out park stamps from a track | 4 (park stamps) |
| photos | `norcal-photos.json` | whole, on first use; optional | photos |
| covers | `norcal-covers.bin` | `File.slice` with a photo's `cover` range; optional | photos |
| hikes | `norcal-hikes.json` | not read by the app: the pipeline's own index, kept for checks; listed under `pipelineFiles`, never in `files` | 1.4 |

## manifest.json

```json
{
  "id": "norcal",
  "name": "Northern California",
  "box": [-124.6, 35.7, -117.5, 42.1],
  "built": "2026-11-28T23:10:00.000Z",
  "sources": { "osm": { ... }, "basemap": { ... }, "planetiler": "0.10.2", "terrain": { ... } },
  "files": [{ "kind": "search", "name": "norcal-search.json", "bytes": 7340032, "sha256": "64 hex chars" }]
}
```

| Field | Type | Notes |
|---|---|---|
| `id` | string | region id, lowercase letters, digits and dashes |
| `name` | string | for display |
| `box` | `[west, south, east, north]` | degrees |
| `built` | string | ISO 8601 UTC |
| `sources` | object | provenance only; the app shows the attribution on every map, not these fields |
| `files[]` | array | one entry per file the app reads, in the order base, trails, terrain, search, places, geometry, graph, parks; `kind` from the table above. `app/test/push-packs.mjs` and the app's pack loader copy exactly these |
| `pipelineFiles[]` | array | the same shape, for files only the pipeline uses (the hike index); never sent to the phone |
| `files[].bytes` | integer | exact size |
| `files[].sha256` | string | lowercase hex of the whole file; the pack loader checks it after copying into OPFS |

## norcal-base.pmtiles, norcal-trails.pmtiles, norcal-terrain.pmtiles

- **base:** Protomaps basemap, `@protomaps/basemaps` 5.7.2 layer schema, MVT, z0 to z14.
- **terrain:** Mapterhorn, 512 px WebP tiles, Terrarium encoding (`metres = R * 256 + G + B / 256 - 32768`), z0 to z12.
- **trails:** own MVT, z6 to z14, four layers, drawn by `app/style/style.ts`. Zooms 6 to 8 hold the `park` layer alone; packs built before 2026-12-23 start at z9 and have no `park` layer, `hike_id` or `hike_name`:

| Layer | Geometry | Attributes |
|---|---|---|
| `trail` | line | `kind` (OSM highway: path, footway, track, bridleway, steps, cycleway where walkers are allowed, or service, unclassified, residential or living_street when closed to cars), `name`, `sac_scale`, `difficulty` (easy, moderate or hard; absent when unrated, and always on a way with no name and no `hike_id`, whatever its `sac_scale`, so the map never draws it), `trail_visibility`, `surface`, `foot`, `access`, `dog`, `bicycle`, `horse`, `operator`, `hike_id` (the search record's `id`), `hike_name`. The last two sit on every way a hike of kind `hike` uses, unnamed links included; several hikes on one way: the one whose difficulty colours it (curated, then named like the way, then shortest) |
| `park` | polygon | `park_id` (`parks[].id`), `name`; from `<region>-parks.json`, z6 to z14 |
| `route` | line | `name`, `ref`, `network`, `route`, `osm_id` (hiking and foot route relations) |
| `poi` | point | `kind` (trailhead, peak, spring, drinking_water, camp_site, viewpoint, waterfall), `name`, `ele` (peaks, metres) |

Job 2.7 rebuilds `trail` so `difficulty` comes from the hike that uses the way (search record `difficulty`), with `sac_scale` as the fallback. The attribute names stay the same.

## norcal-search.json

One summary record per hike, curated and indexed, with no geometry. The app loads it whole at start (section 7 item 3: under 300 ms on the phone).

```json
{
  "format": 1,
  "region": "norcal",
  "built": "2026-11-28T23:10:00.000Z",
  "count": 21000,
  "parks": [{ "id": "p12", "name": "Mount Tamalpais State Park", "agency": "California State Parks", "url": "https://www.parks.ca.gov/?page_id=471", "centre": [-122.596, 37.906], "hikes": 41, "bbox": [-122.6596, 37.8672, -122.5538, 37.9391], "label": [-122.601, 37.904], "type": "State park" }],
  "hikes": [{
    "id": "c-tennessee-valley",
    "name": "Tennessee Valley Trail",
    "kind": "hike",
    "source": "curated",
    "curated": true,
    "parkId": "p7",
    "park": "Golden Gate National Recreation Area",
    "agency": "National Park Service",
    "start": [-122.5368, 37.8606],
    "centre": [-122.5503, 37.8550],
    "bbox": [-122.5765, 37.8473, -122.5361, 37.8612],
    "km": 5.5,
    "climbM": 120,
    "timeH": 1.3,
    "difficulty": "easy",
    "shape": "out-and-back",
    "attractions": ["beach"],
    "dogs": "no",
    "wheelchair": null,
    "pavedShare": 0.0,
    "shade": 0.13,
    "trailhead": { "name": "Tennessee Valley Trailhead", "point": [-122.5368, 37.8606] },
    "parking": { "name": null, "point": [-122.5372, 37.8609], "distM": 40, "via": "near" },
    "nearestLot": null,
    "detail": [0, 4821]
  }]
}
```

`parks[]`, one entry per park that holds at least one hike:

| Field | Type | Null | Notes |
|---|---|---|---|
| `id` | string | no | stable within one build; hikes point at it with `parkId` |
| `name` | string | no | as the agency writes it (PAD-US unit name) |
| `agency` | string | yes | managing agency, spelled out ("National Park Service", "USDA Forest Service", "California State Parks", "East Bay Regional Park District") |
| `url` | string | yes | the agency's hike list for the park, from `pipeline/curated/parks.yml` when the park is listed there |
| `centre` | `[lon, lat]` | no | the start of the park's first hike: a point in or at the edge of the park (not inside it when that hike's park came from its walk or from parks.yml), for the map and for "distance from you" on a park result |
| `hikes` | integer | no | hikes (not long trails) whose start lies in the park |
| `bbox` | `[west, south, east, north]` | yes | around the park's outline; added by the `parks` step, as are `label` and `type`; null when the park has no outline; absent in older packs |
| `label` | `[lon, lat]` | yes | a point inside the park's largest polygon, for its name on the map |
| `type` | string | yes | "State park", "National recreation area", "Open space preserve" and the like, from the unit's name, else its PAD-US designation code; null when neither says |

`hikes[]`:

| Field | Type | Null | Notes |
|---|---|---|---|
| `id` | string | no | stable across builds for curated hikes (`c-` plus a slug); index hikes are `r<relation id>` (OSM route) or `w<way id>` (named trail, its lowest way id), stable while OSM keeps the id |
| `name` | string | no | curated: as the agency writes it; index: the OSM name |
| `kind` | `"hike"` or `"long-trail"` | no | long trails (over 50 km, or members of long-distance networks such as the Pacific Crest, John Muir and Tahoe Rim trails) are searchable by name but are not hikes: Explore's list, sorts and filters show `"hike"` only |
| `source` | `"curated"`, `"route"` or `"trail"` | no | curated from an agency page (job 2.4), an OSM hiking route relation, or OSM ways merged by name |
| `curated` | boolean | no | `source === "curated"`; curated hikes list first |
| `parkId` | string | yes | `parks[].id` of the PAD-US unit holding `start` (job 2.5): fee land before designations and easements (a wilderness inside a national park is the park), then the smallest unit; when no unit holds the start (a trailhead on a private easement at the forest edge), the unit holding most of the walk, sampled every 250 m, with national forest proclamation boundaries as the last tier; null when the walk never enters public land. A curated hike takes the park its agency page belongs to (`pipeline/curated/parks.yml`) when the unit at its start is not one of that park's units |
| `park` | string | yes | that unit's PAD-US name, repeated so a card needs no lookup |
| `agency` | string | yes | its manager: federal and state agencies by their usual names ("USDA Forest Service", "California State Parks"), others by PAD-US's local manager name ("East Bay Regional Park District"); null when PAD-US does not name one |
| `start` | `[lon, lat]` | no | where the walk starts: the first point of `lines`, on the trail (the trailhead or parking near it is in `trailhead` and `parking`); "distance from you" and the distance sort measure to this |
| `centre` | `[lon, lat]` | no | middle of the line, for map labels |
| `bbox` | `[west, south, east, north]` | no | the line's bounds, for "Search this area" and fitting the map |
| `km` | number | no | distance as walked, 2 decimals: out-and-back counts both ways, a loop or lollipop once round, point-to-point one way |
| `climbM` | integer | yes | total climb as walked, metres, from the terrain pack (10 m samples, 3 m threshold); out-and-back adds the climb back; null only where no terrain covers the line |
| `timeH` | number | yes | `km / 5 + climbM / 600`, 1 decimal; null when `climbM` is |
| `difficulty` | `"easy"`, `"moderate"` or `"hard"` | yes | from `timeH` and `climbM`: easy under 2 h with under 300 m of climb, hard over 5 h or over 900 m, moderate otherwise |
| `shape` | `"loop"`, `"lollipop"`, `"out-and-back"` or `"point-to-point"` | no | read from the trail graph (job 2.3); point-to-point when an OSM route says roundtrip=no, or when a route relation's two ends, at least 1 km apart, each reach a trailhead, parking or a road (a through route, walked one way); curated hikes take the agency's shape |
| `attractions` | string array | no | any of `waterfall`, `viewpoint`, `peak`, `lake`, `river`, `beach`, `cave`, `hot_spring`, found in OSM within 150 m of the walk (job 2.5); point features count named or not, lakes and rivers only when named; empty when none were found, which does not prove there are none |
| `dogs` | `"yes"`, `"leashed"`, `"no"` | yes | curated: the agency page; otherwise OSM `dog` on the hike's ways, strictest wins (any `no` makes it no, then any `leashed`; `yes` needs half the length tagged yes); null when unknown |
| `wheelchair` | `"yes"`, `"limited"`, `"no"` | yes | OSM `wheelchair` on the hike's ways, strictest wins (`yes` needs 80% of the length tagged yes); null when unknown |
| `pavedShare` | number 0 to 1 | yes | share of the line's length with a paved OSM `surface` (asphalt, concrete, paving_stones, paved, sett, concrete:plates); null when under half the length carries a `surface` tag |
| `shade` | number 0 to 1 | yes | share of the walk under canopy 3 m or taller, 2 decimals (Ask CalTrails, 2026-12-15): points every 10 m along `lines` (the way out only for out-and-back), each shaded when half or more of the 7 x 7 pixels around it (about 7 m square) reach 3 m in the Meta and WRI High Resolution Canopy Height Maps (2024, global v6, about 1 m, CC BY 4.0); null when the canopy set has no tile under the walk. Trees only, at no particular hour: terrain shadow is not counted. Packs built before this field have no `shade`, which the app reads as null |
| `trailhead` | `{ name, point }` | yes | index hikes: OSM `highway=trailhead` within 500 m of the start; curated hikes: the agency's trailhead as the curation resolved it (the agency's printed point, the curator's pin or the OSM place); `name` may be null |
| `parking` | `{ name, point, distM, via }` | yes | public OSM `amenity=parking`: not private, permit, restricted or staff lots and the like, and an `access=destination` lot only when its name says trailhead. `via` `"near"`: within 500 m of the start (point inside an area), `distM` in a straight line. `via` `"trail"`: up to 3 km away as walked along the trail graph, the shortest such walk, `distM` that walk; it is not at the trailhead, and the app says how far it is. `name` may be null. Packs built before 2026-12-23 have `name` and `point` alone |
| `nearestLot` | `{ name, point, distM }` | yes | only when `parking` is null: the nearest mapped public lot in a straight line, up to 10 km, with no known walk from it |
| `closedKm` | number | absent | km of the hike's ways closed to walkers (`walkable` in `pipeline/lib/graph-build.mjs`: `foot` or `access` of no, private, restricted, police, employees, staff, military, delivery or agricultural, and `access=official`; `foot` overrides `access`). A route relation with half or more of its length closed is not offered at all; the build log lists those. Closed ways are written to the trail tiles with `foot=no`, so the map draws them closed |
| `mergedIds` | string array | absent | ids of the records merged into this one (below); saved lists and completed hikes that hold one resolve to this record |
| `detail` | `[byteOffset, byteLength]` | no | where this hike's record sits in `norcal-geometry.jsonl` |

The kids and stroller filters are rules the app applies to these fields (job 2.9). The pipeline gives the inputs (`km`, `climbM`, `pavedShare`) and no verdict. The same holds for shade: the app's "Mostly shaded" filter and Ask CalTrails draw the line at 0.6.

`shade` is additive, so the format stays 1. It is written by the build's `shade` step after `hikes`; `--only shade,manifest` adds it to an existing pack. ESA WorldCover 2021 was tried first and dropped: it files Marin's coastal scrub and chaparral as tree cover, so open trails such as Alta and Bobcat read 74 to 87% shaded against 4 to 12% from canopy height.

A semicolon in an OSM `name` means the way has several names, and no hike or label carries one. Such a way is part of each of those trails that other ways carry alone; when none does, it is a trail under the names joined with " / ". Tiles, the graph and route names show the joined form.

Records in one park whose names differ only by "Trail" or "Loop" (or not at all) and whose lines touch (a shared node, or a way end within 15 m) are one hike (`pipeline/lib/merge.mjs`): shape, distance, climb and time are worked out from all their ways. A route relation keeps its id and name; otherwise the id is the lowest way id and the name that of the longest. Long trails and curated hikes are never merged. The build lists every merge in `work/<region>-merged.json`; `node pipeline/check-merge.mjs` is the unit check for this and for parking.

Since job 2.5 every index hike carries `parkId`, `park`, `agency`, `attractions`, `dogs` and `wheelchair` where the data gives them, and `parks` lists every park that holds a hike's start. Curated hikes join in job 2.7, with dogs from their agency pages.

## norcal-parks.json

The outline of every park in the search file's `parks[]`, for park stamps: a park is visited when a point of a track lies inside its outline. Built from the PAD-US units that name the park on its hikes (job 2.5), by the `parks` step after the hikes step. `node pipeline/build-region.mjs norcal -124.6,35.7,-117.5,42.1 --only parks,manifest` rebuilds it and the manifest against an existing pack in a few seconds; `node pipeline/check-parks.mjs` is its gate.

```json
{ "format": 1, "region": "norcal", "built": "2026-11-30T05:38:54.129Z",
  "parks": [{ "id": "p-mount-tamalpais-state-park", "name": "Mount Tamalpais State Park", "agency": "California State Parks",
    "bbox": [-122.65955, 37.86723, -122.55384, 37.93912],
    "polys": [[[[-122.65655, 37.93691], [-122.65813, 37.93908], [-122.65848, 37.93912], "...", [-122.65655, 37.93691]], ["hole..."]]] }] }
```

| Field | Type | Null | Notes |
|---|---|---|---|
| `id` | string | no | the search file's `parks[].id` from the same build; one entry per search park, in the same order |
| `name` | string | no | as in the search file |
| `agency` | string | yes | as in the search file |
| `bbox` | `[west, south, east, north]` | no | around every polygon; test it before any polygon |
| `polys` | array | no | a MultiPolygon, `[[outer, hole, ...], ...]`, largest polygon first. Each ring is closed (first point repeated last), at least 4 points of `[lon, lat]` at 5 decimals; outer rings run counter-clockwise, holes clockwise (RFC 7946). Polygons of one park may overlap: a point is in the park when it is inside any polygon's outer ring and outside that polygon's holes |

What a park's outline holds:

- Its units: every PAD-US feature whose unit name and agency are the park's, at every tier the hikes step ranks (fee land, designations, easements, marine and other areas, proclamation boundaries), since a hike that starts on any of them takes the park. A park that is a row of `pipeline/curated/parks.yml` also takes the units in the row's `padus` list (a curated hike takes its row's park when the unit at its start is not one of them).
- Simplified to 20 m (Douglas-Peucker in local metres), from PAD-US the feature service already generalizes to about 30 m. Outer rings and holes under 0.01 km2 (islets, slivers) are dropped, unless one holds the start of one of the park's hikes, or the walk of one whose start lies outside the park, or the park has nothing bigger.
- A polygon wholly inside a bigger polygon of the same park is dropped (a wilderness inside its forest, fee land inside its proclamation boundary), and so is one wholly outside the region's box (PAD-US joins a unit's parts in other states into one feature).
- Other parks are not cut out: a state park inside a national forest's proclamation boundary is inside both outlines, so one point of a track can stamp several parks. A hike still has one `parkId`, the unit at its start.

`pipeline/lib/parks.mjs` `parksAt(parks, lon, lat)` is the test as the app should run it (park bbox, then each polygon's own box, then the polygon); it is a plain ES module the app can copy. In Node on the Mac it takes 64 us a point for NorCal (3,000 hike starts in 191 ms).

## norcal-photos.json and norcal-covers.bin

Openly licensed photos from Wikimedia Commons (CC0, public domain, CC BY, CC BY-SA). `node pipeline/build-photos.mjs norcal` writes both after `build-region` and lists them in the manifest; `build-region` keeps them listed when it rewrites the manifest. A pack without them is complete, and the app shows no picture. `--box west,south,east,north` limits a run to the hikes starting there. Answers and thumbnails are cached in `pipeline/.cache/commons`, so a stopped run resumes; requests go one a second.

```json
{ "format": 1, "region": "norcal", "built": "2026-12-23T23:10:00.000Z", "source": "Wikimedia Commons", "radiusM": 250,
  "hikes": { "w8919915": [{ "file": "Ridge view.jpg", "thumb": "https://upload.wikimedia.org/...", "page": "https://commons.wikimedia.org/wiki/File:Ridge_view.jpg", "author": "A. Hiker", "license": "CC BY-SA 4.0", "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0", "distM": 40, "cover": [0, 9712] }] },
  "parks": { "p-long-ridge-open-space-preserve": [{ "...": "as above, without distM" }] } }
```

| Field | Type | Null | Notes |
|---|---|---|---|
| `hikes` | object | no | hike id to up to 3 photos taken within 250 m of the walk, best first; a hike with none has no entry |
| `parks` | object | absent in older packs | park id to up to 3 photos taken inside the outline, for a hike with none of its own, shown as "Elsewhere in <park>" |
| `file`, `thumb`, `page` | string | no | Commons file name, a 960 px copy (needs a connection) and the file's page |
| `author`, `license` | string | no | shown with every picture |
| `licenseUrl` | string | yes | |
| `distM` | integer | absent on park photos | metres from the walk |
| `cover` | `[offset, length]` | absent but on the first photo of each list | its small image in `norcal-covers.bin`: WebP, 300 x 200, cropped from the middle; images sit end to end and one may serve many hikes |

A second or third picture is always one somebody looked at and named in `pipeline/curated/photo-checked.txt`, and never the same view as another (one author, within 100 m). `build-photos norcal --review` writes no pack; it fetches the pictures still waiting, and `swift pipeline/check-covers.swift --review` prints the ones to block. Look at the rest, add the good names to `photo-checked.txt`, and build again.

Which pictures qualify is `pipeline/lib/scenery.mjs` (scenery from the title, categories and description; species close-ups, scans, maps, signs, buildings and documents out), with grey pictures dropped. `pipeline/curated/photo-block.txt` lists files the filters let through that are not pictures of a hike. `swift pipeline/check-covers.swift norcal` (macOS; Apple's Vision labels the cached thumbnails on the machine) prints covers that are not an outdoor scene, to add to that list before running `build-photos` again from its cache.

## norcal-places.json

Towns and places for place search ("Mill Valley", "Yosemite Valley"), from OSM `place=*` nodes in the box.

```json
{ "format": 1, "region": "norcal", "count": 4200,
  "places": [{ "name": "Mill Valley", "kind": "town", "point": [-122.5450, 37.9060], "population": 14231 }] }
```

| Field | Type | Null | Notes |
|---|---|---|---|
| `name` | string | no | OSM `name` |
| `kind` | string | no | OSM `place`: city, town, village, hamlet, suburb, neighbourhood, locality, island, islet; or `valley` (a named natural=valley). Parks are not here: they are `parks[]` in the search file |
| `point` | `[lon, lat]` | no | the place node; a place mapped only as an area or a line gets a point from its outline or its middle. A place mapped as both a node and an area is listed once |
| `population` | integer | yes | OSM `population`, for ranking places that share a prefix |

## norcal-geometry.jsonl

One JSON object per line, one line per hike, in the same order as `hikes[]`. Every line ends with `\n`. The app reads one hike without loading the file:

```js
const [offset, length] = hike.detail;
const text = await file.slice(offset, offset + length).text();
const record = JSON.parse(text);
```

`length` covers the JSON object and excludes the trailing newline. Offsets are byte offsets into the UTF-8 file, not character offsets.

```json
{"format":1,"id":"c-tennessee-valley","lines":["polyline..."],"profile":{"stepM":20,"elevM":[61,61,62]},"highM":72,"lowM":3,"description":"...","descriptionSource":null,"agencyUrl":"https://www.nps.gov/goga/planyourvisit/tennessee-valley.htm","agencyKm":5.5,"distanceBasis":"round trip","attractions":[{"kind":"beach","name":"Tennessee Beach","point":[-122.5747,37.8472],"atKm":2.7}],"ways":[123456789]}
```

| Field | Type | Null | Notes |
|---|---|---|---|
| `format` | integer | no | 1 |
| `id` | string | no | same as the search record |
| `lines` | string array | no | the walk as Google encoded polylines (precision 5, latitude first, as `pipeline/lib/hikes.mjs` `encodePolyline` writes them), simplified to 5 m, starting at `start`. One string when the walk follows the hike's shape: out-and-back and point-to-point store the way out, a loop goes round once (through the connecting trail when other trails close it), a lollipop goes up the stick and round the loop. Several strings when an index hike is a network the walk cannot follow in one line: each piece once, the main piece first |
| `profile` | `{ stepM, elevM }` | yes | elevation along `lines` (pieces end to end with nothing counted between them, the way out only for out-and-back) every `stepM` metres from the start, integers in metres, from the terrain pack; `elevM[i]` sits at `i * stepM` along `lines`, so the dot on the map and the chart agree; a sample without terrain takes its neighbours' values; null only when no sample has terrain |
| `highM`, `lowM` | integer | yes | highest and lowest point of `profile` |
| `description` | string | yes | curated hikes: two or three sentences written from the agency's facts; NPS text quoted with attribution is allowed (public domain); null for index hikes |
| `descriptionSource` | string | yes | set only when `description` quotes agency text, for example `"National Park Service"`; the trail page shows it as the credit |
| `agencyUrl` | string | yes | curated hikes: the agency page the hike comes from |
| `agencyKm` | number | yes | the agency's stated distance, in km |
| `distanceBasis` | `"one way"`, `"round trip"`, `"loop"` | yes | how the agency states `agencyKm` |
| `attractions` | array | no | every attraction behind the search record's `attractions`, in walking order: `kind`, `name` (null when OSM has none), `osm` (its OSM id), `point`, `atKm` (distance along the walk where it comes closest); one entry per named place. A curated hike drops a kind its agency facts rule out ("no beach access") |
| `dogsSource` | string | absent | curated hikes with a dogs value: the agency page and the exact sentence that states it, `"<url>: <sentence>"` |
| `ways` | integer array | no | OSM way ids the hike uses, for "You did" matching and trail colour (job 2.7) |

## norcal-graph.bin

The routable trail graph (job 2.2), one binary file read whole into an `ArrayBuffer`. `pipeline/lib/graph.mjs` is the reader and the router: a plain ES module with no Node imports, so the app can copy it as it is. Its own header comment is the layout of record. In short:

| Bytes | Content |
|---|---|
| 0 to 3 | ASCII `SBG1` |
| 4 to 7 | uint32 little endian `H`, length of the JSON header |
| 8 to 8 + H | UTF-8 JSON header: `version` (1), `region`, `built`, `box`, `vertices` (V), `edges` (E), `names` (string array, index 0 is the empty name), `kinds` (highway names by code), `sections` (`name: [byteOffset, byteLength]`) |
| sections | each starts on an 8-byte boundary, little endian |

| Section | Type | Count | Meaning |
|---|---|---|---|
| `vertexLon`, `vertexLat` | Int32 | V | microdegrees (1e-6 degree, about 0.1 m) |
| `edgeFrom`, `edgeTo` | Uint32 | E | vertex indexes; every edge can be walked both ways |
| `edgeLength` | Float32 | E | metres, measured on the full OSM geometry |
| `edgeWay` | Uint32 | E | OSM way id; 0 for a link from a trail end to a road node (no OSM way) |
| `edgeName` | Uint32 | E | index into the header's `names` |
| `edgeGeom` | Uint32 | E + 1 | byte offsets into `geometry`; edge `e` is `geometry[edgeGeom[e] .. edgeGeom[e + 1])` |
| `edgeUp`, `edgeDown` | Uint16 | E | decimetres of climb and descent walking from `from` to `to`; walking backwards swaps them |
| `edgeKind` | Uint8 | E | bits 0 to 2: highway code (`kinds`: 1 path, 2 footway and walkable cycleway, 3 track and road closed to cars, 4 bridleway, 5 steps, 6 any other road on a hiking route, 7 road connector or link); bit 3: OSM `informal=yes`; bits 4 to 6: `sac_scale` (0 unknown, 1 hiking, up to 6 difficult_alpine_hiking) |
| `geometry` | bytes | | the points between an edge's two vertexes, simplified to 2 m: per point, two zigzag varints (lon delta then lat delta, microdegrees) from the previous point, starting at the `from` vertex |

What is in it: OSM paths, footways (not sidewalks or crossings), tracks, bridleways, steps, walkable cycleways (foot yes, designated, permissive or official; kind code 2 like a footway) and roads closed to cars (service, unclassified, residential or living streets with motor_vehicle, motorcar or vehicle set to no, or access=no with walkers allowed; never driveways; kind code 3 like a track), plus roads that belong to a hiking route, plus road connectors (kind 7): the stretches of low-traffic road (residential, unclassified, service but not driveways, living_street, pedestrian; bigger roads only with foot=yes or a sidewalk) on a shortest road walk of at most 800 m between two separate trail pieces, and links from a trail end to a road node within 30 m. A route should charge connectors more than their length (the curation router uses 1.5) so trails win ties. A vertex sits at every junction and every way end. Ways tagged `foot=no` or `foot=private` are left out. So are ways tagged `access=no` or `access=private`, unless `foot` says yes, designated, permissive, official or destination (OSM access rules: `foot` overrides `access`). Other roads are not in the graph, so a trail that meets one ends there unless a connector joins it to the next piece. The reader's `components()` gives each vertex its connected piece, and `routeBetween()` snaps both ends onto a piece they share.

Reader functions: `readGraph(buffer)`, `edgeCoords(g, e)`, `components(g)`, `snaps(g, lon, lat, maxM)`, `nearest(g, lon, lat, maxM)`, `route(g, fromSnap, toSnap)`, `routeBetween(g, {lon, lat}, {lon, lat}, maxM)`. A route result is `{ coords, distanceM, upM, downM, edges, from, to }`, with `coords` as flat `[lon, lat, lon, lat, ...]`. The first `snaps()` call builds a grid index over every edge (0.97 s in Node on the Mac for NorCal, several seconds on a phone), so call it once at load, in a worker, not on the main thread.
