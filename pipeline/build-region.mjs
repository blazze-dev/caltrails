#!/usr/bin/env node
// build-region: one command builds a CalTrails region pack.
//
//   node pipeline/build-region.mjs <id> <west,south,east,north> [options]
//
//   --only a,b          run only these steps (names below); `--only parks,manifest` rebuilds the
//                       park outlines and the manifest against an existing pack in a few seconds
//   --skip a,b          run every step except these
//   --basemap-build D   Protomaps daily build to cut from (YYYYMMDD); default is the newest
//   --max-age-days N    reuse a cached Geofabrik extract younger than N days (default 7)
//   --keep-canopy       keep the canopy height tiles the shade step downloads (250 to 700 MB each)
//
// Steps, in order: source, clip, basemap, terrain, graph, hikes, shade, parks, trails, places,
// style, manifest. `--only hikes` runs shade after it, since the hikes step writes the search file
// without shade.
// Downloads are cached in pipeline/.cache/, outputs go to pipeline/out/<id>/. Neither is ever
// committed (HANDOFF rule 2).
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { coverageByLand, loadIndex, missing, pickExtracts } from "./lib/geofabrik.mjs";
import { buildGraph, walkable, writeGraph } from "./lib/graph-build.mjs";
import { readGraph } from "./lib/graph.mjs";
import { landTest } from "./lib/land.mjs";
import { readAccessPoints, pointIndex } from "./lib/access.mjs";
import { attractionIndex, readAttractions } from "./lib/attractions.mjs";
import { fetchManagers, fetchProclamations, parkAlong, parkIndex } from "./lib/padus.mjs";
import { addParkFields, buildParks, decodePolyline } from "./lib/parks.mjs";
import { parkingFinder } from "./lib/parking.mjs";
import { buildPlaces } from "./lib/placesfile.mjs";
import { readPlaces } from "./lib/places.mjs";
import { readYaml } from "./lib/yaml.mjs";
import { curatedHikes } from "./lib/curated-join.mjs";
import { buildIndex, hikeTitle, writeSearch } from "./lib/hike-build.mjs";
import { collectHikes } from "./lib/hikes.mjs";
import { filterTrails, isTrailWay, mergeLines, readTrails, routeWays, toPositions, ROUTE_TYPES } from "./lib/osm.mjs";
import { Terrain } from "./lib/terrain.mjs";
import { CANOPY, shadeOf } from "./lib/canopy.mjs";
import { resample } from "./lib/hikes.mjs";
import { ageDays, download, fetchText, hashFile, log, mb, run, seconds } from "./lib/util.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, ".cache");
const OUT_ROOT = join(HERE, "out");

// Regions with sources and sizes pinned in docs/HANDOFF.md section 5. A size more than 25% off
// its figure stops the build. Any other id and box picks its extract from Geofabrik's index.
// NorCal's box reaches into Nevada, Oregon and, south of 35.79 N, the socal extract, so four
// extracts are merged before the clip (job 2.1; norcal alone covered 73.3% of the box). Every
// land point of the 41 x 41 grid is covered; the sea points left out hold no OSM trails.
const REGIONS = {
  norcal: {
    name: "Northern California",
    box: [-124.6, 35.7, -117.5, 42.1],
    extracts: ["norcal", "socal", "us/nevada", "us/oregon"],
    expect: { base: 362e6, terrain: 828e6 },
  },
};
const SIZE_TOLERANCE = 0.25;

const PROTOMAPS_BUILDS = "https://build-metadata.protomaps.dev/builds.json";
const PLANETILER = {
  version: "0.10.2",
  url: "https://github.com/onthegomap/planetiler/releases/download/v0.10.2/planetiler.jar",
  sha256: "f310bd0413e2e4512b27f4046d418664e8e1d3bf31603c2a70e23de06c167e4d",
};
// Planetiler needs Java 21. JAVA_HOME wins; on macOS, Android Studio's bundled runtime is 21.
const JAVA_CANDIDATES = [
  process.env.JAVA_HOME && join(process.env.JAVA_HOME, "bin", "java"),
  "/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/java",
  "java",
].filter(Boolean);
const BASEMAP_MAXZOOM = 14;
// Mapterhorn: Terrarium-encoded 512 px WebP tiles, z0 to z12 in the planet file.
const MAPTERHORN = {
  planet: "https://download.mapterhorn.com/planet.pmtiles",
  list: "https://download.mapterhorn.com/download_urls.json",
  maxzoom: 12,
};

function parseArgs(argv) {
  const [id, boxArg, ...rest] = argv;
  if (!id || !boxArg) {
    console.error("usage: node pipeline/build-region.mjs <id> <west,south,east,north> [--only a,b] [--skip a,b]");
    process.exit(2);
  }
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`region id "${id}" must be lowercase letters, digits and dashes`);
  const box = boxArg.split(",").map(Number);
  const [w, s, e, n] = box;
  if (box.length !== 4 || box.some((v) => !Number.isFinite(v)) || w >= e || s >= n || w < -180 || e > 180 || s < -85 || n > 85) {
    throw new Error(`bad box "${boxArg}": expected west,south,east,north in degrees`);
  }
  const opts = { id, box, only: null, skip: [], basemapBuild: null, maxAgeDays: 7, keepCanopy: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--keep-canopy") {
      opts.keepCanopy = true;
      continue;
    }
    const value = rest[++i];
    if (flag === "--only") opts.only = value.split(",");
    else if (flag === "--skip") opts.skip = value.split(",");
    else if (flag === "--basemap-build") opts.basemapBuild = value;
    else if (flag === "--max-age-days") opts.maxAgeDays = Number(value);
    else throw new Error(`unknown option ${flag}`);
  }
  return opts;
}

function sameBox(a, b) {
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
}

// Stop when a measured size is more than 25% off the figure HANDOFF section 5 gives for it.
function checkSize(ctx, key, bytes) {
  const expected = ctx.known?.expect?.[key];
  if (!expected) {
    log(`size check ${key}: no pinned figure for this region, ${mb(bytes)}`);
    return;
  }
  const off = (bytes - expected) / expected;
  const line = `size check ${key}: ${mb(bytes)} against ${mb(expected)}, ${(off * 100).toFixed(1)}% off`;
  if (Math.abs(off) > SIZE_TOLERANCE) throw new Error(`${line}, over the 25% stop line`);
  log(line);
}

// ---------------------------------------------------------------------------------------------
// One Geofabrik extract into the cache: reused while younger than --max-age-days (default 7),
// always checked against Geofabrik's md5. `force` downloads it again whatever its age.
async function fetchExtract(feature, maxAgeDays, force = false) {
  const props = feature.properties;
  const pbf = join(CACHE, "geofabrik", basename(props.urls.pbf));
  const md5File = `${pbf}.md5`;
  const fresh = !force && existsSync(pbf) && existsSync(md5File) && ageDays(pbf) <= maxAgeDays;
  if (!fresh) {
    const md5Line = await fetchText(`${props.urls.pbf}.md5`);
    await rm(pbf, { force: true });
    await download(props.urls.pbf, pbf);
    await writeFile(md5File, md5Line);
  } else {
    log(`cached ${basename(pbf)}, ${ageDays(pbf).toFixed(1)} days old`);
  }
  const want = (await readFile(md5File, "utf8")).trim().split(/\s+/)[0];
  const got = await hashFile(pbf, "md5");
  if (want !== got) {
    await rm(pbf, { force: true });
    throw new Error(`md5 mismatch for ${basename(pbf)}: expected ${want}, got ${got}. Deleted it; run again`);
  }
  const info = JSON.parse(await run("osmium", ["fileinfo", "-j", pbf], { capture: true }));
  const extract = {
    id: props.id,
    url: props.urls.pbf,
    pbf,
    bytes: statSync(pbf).size,
    md5: got,
    timestamp: info.header?.option?.osmosis_replication_timestamp ?? null,
  };
  log(`source ${basename(pbf)}: ${mb(extract.bytes)}, md5 ok, data as of ${extract.timestamp}`);
  return extract;
}

// Step: source. Pick the Geofabrik extracts for the box and download them into the cache.
// Merged extracts must come from one Geofabrik run: an object can sit in two of them, and two
// different versions of it would both survive the merge. A cached extract older than the
// others is downloaded again; if the runs still differ, the build stops.
async function stepSource(ctx) {
  const index = await loadIndex(CACHE);
  const pick = pickExtracts(index, ctx.box, ctx.known?.extracts);
  const ids = pick.features.map((f) => f.properties.id);
  log(`extracts ${ids.join(", ")} (${pick.how}), together cover ${(pick.coverage * 100).toFixed(1)}% of the box`);
  const gaps = pick.coverage < 1 ? missing(index, pick.features, ctx.box) : [];
  if (gaps.length) {
    const by = gaps.reduce((acc, g) => {
      const k = g.heldBy ?? "no extract (open sea)";
      return (acc[k] = (acc[k] ?? 0) + 1), acc;
    }, {});
    const lats = [...new Set(gaps.map((g) => g.point[1]))].sort((a, b) => a - b);
    log(`warning: ${gaps.length} of 1681 grid points (latitudes ${lats.join(", ")}) lie outside every extract and will have no trails; held by: ${JSON.stringify(by)}`);
  }

  let extracts = [];
  for (const f of pick.features) extracts.push(await fetchExtract(f, ctx.maxAgeDays));
  const newest = extracts.map((e) => e.timestamp).sort().at(-1);
  if (extracts.some((e) => e.timestamp !== newest)) {
    log(`extracts come from different Geofabrik runs; downloading the older ones again to match ${newest}`);
    extracts = await Promise.all(extracts.map((e, i) => (e.timestamp === newest ? e : fetchExtract(pick.features[i], ctx.maxAgeDays, true))));
    const runs = [...new Set(extracts.map((e) => e.timestamp))];
    if (runs.length > 1) throw new Error(`extracts still come from different Geofabrik runs (${runs.join(", ")}); Geofabrik may be mid-update, run again later`);
  }
  ctx.extracts = extracts;
  ctx.extractFeatures = pick.features;
  ctx.extract = { ids, how: pick.how, coverage: pick.coverage, missing: gaps.length, timestamp: newest };
}

// Step: clip. Merge the extracts (osmium merge writes an object found in several of them once),
// then cut to the box with osmium. "smart" keeps multipolygons whole.
async function stepClip(ctx) {
  if (!ctx.extracts?.length || ctx.extracts.some((e) => !existsSync(e.pbf))) throw new Error("clip needs the source step first");
  let input = ctx.extracts[0].pbf;
  if (ctx.extracts.length > 1) {
    input = join(ctx.work, `${ctx.id}-merged.osm.pbf`);
    const t = performance.now();
    await run("osmium", ["merge", ...ctx.extracts.map((e) => e.pbf), `--output-header=osmosis_replication_timestamp=${ctx.extract.timestamp}`, "--overwrite", "--no-progress", "-o", input]);
    log(`merge ${ctx.extracts.map((e) => basename(e.pbf)).join(" + ")} into ${basename(input)}: ${mb(statSync(input).size)}, ${seconds(t)}`);
  }
  const [w, s, e, n] = ctx.box;
  await run("osmium", ["extract", "--bbox", `${w},${s},${e},${n}`, "--strategy", "smart", "--set-bounds", "--output-header=osmosis_replication_timestamp!", "--overwrite", "--no-progress", "-o", ctx.files.osm, input]);
  if (input !== ctx.extracts[0].pbf) await rm(input, { force: true });
  log(`clip ${basename(ctx.files.osm)}: ${mb(statSync(ctx.files.osm).size)}`);
}

// Cut a remote PMTiles archive to the box: dry run, size check, extract, size check again.
async function extractArchive(ctx, key, url, dest, maxzoom) {
  const args = [url, dest, `--bbox=${ctx.box.join(",")}`, `--maxzoom=${maxzoom}`];
  const dry = await run("pmtiles", ["extract", ...args, "--dry-run"], { capture: true });
  const m = dry.match(/archive size of (\d+(?:\.\d+)?) (MB|GB|kB|B)\b/);
  if (!m) throw new Error(`could not read the dry-run size:\n${dry.slice(-800)}`);
  const unit = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9 }[m[2]];
  checkSize(ctx, key, Number(m[1]) * unit);
  await rm(dest, { force: true });
  await run("pmtiles", ["extract", ...args, "--quiet"]);
  const bytes = statSync(dest).size;
  checkSize(ctx, key, bytes);
  return bytes;
}

// Step: basemap. Cut the Protomaps daily build to the box, z0 to z14, after a dry run.
async function stepBasemap(ctx) {
  let key = ctx.basemapBuild ? `${ctx.basemapBuild}.pmtiles` : null;
  if (!key) {
    const builds = JSON.parse(await fetchText(PROTOMAPS_BUILDS));
    const recent = builds
      .filter((b) => /^\d{8}\.pmtiles$/.test(b.key) && Date.now() - Date.parse(b.uploaded) < 7 * 86_400_000)
      .sort((a, b) => a.key.localeCompare(b.key));
    if (!recent.length) throw new Error("no Protomaps build from the last 7 days in builds.json");
    key = recent.at(-1).key;
  }
  const url = `https://build.protomaps.com/${key}`;
  const bytes = await extractArchive(ctx, "base", url, ctx.files.base, BASEMAP_MAXZOOM);
  ctx.basemap = { build: key.replace(".pmtiles", ""), url };
  log(`basemap ${basename(ctx.files.base)} from build ${ctx.basemap.build}: ${bytes} bytes`);
}

// Step: terrain. Cut the Mapterhorn planet file to the box, z0 to z12, after a dry run.
async function stepTerrain(ctx) {
  const list = JSON.parse(await fetchText(MAPTERHORN.list));
  const planet = list.items.find((i) => i.name === "planet.pmtiles");
  if (!planet || planet.url !== MAPTERHORN.planet || planet.max_zoom !== MAPTERHORN.maxzoom) {
    throw new Error(`Mapterhorn planet file is no longer ${MAPTERHORN.planet} at z${MAPTERHORN.maxzoom}: ${JSON.stringify(planet)}`);
  }
  const bytes = await extractArchive(ctx, "terrain", MAPTERHORN.planet, ctx.files.terrain, MAPTERHORN.maxzoom);
  ctx.terrain = { version: list.version, url: MAPTERHORN.planet, md5: planet.md5sum };
  log(`terrain ${basename(ctx.files.terrain)} from Mapterhorn ${list.version}: ${bytes} bytes`);
}

async function ensurePlanetiler() {
  const jar = join(CACHE, `planetiler-${PLANETILER.version}.jar`);
  if (!existsSync(jar) || (await hashFile(jar)) !== PLANETILER.sha256) {
    await download(PLANETILER.url, jar);
    const got = await hashFile(jar);
    if (got !== PLANETILER.sha256) {
      await rm(jar, { force: true });
      throw new Error(`planetiler.jar sha256 ${got} does not match the pinned ${PLANETILER.sha256}`);
    }
  }
  for (const java of JAVA_CANDIDATES) {
    if (java !== "java" && !existsSync(java)) continue;
    const version = await run(java, ["-version"], { capture: true }).catch(() => "");
    const major = Number(version.match(/version "(\d+)/)?.[1] ?? 0);
    if (major >= 21) return { jar, java };
  }
  throw new Error("Planetiler needs Java 21 or newer: set JAVA_HOME");
}

// Trail ways and hiking route relations, read once and shared by the trails and hikes steps.
async function loadTrails(ctx) {
  if (ctx.trails) return ctx.trails;
  if (!existsSync(ctx.files.osm)) throw new Error("needs the clip step first");
  const t = performance.now();
  await filterTrails(ctx.files.osm, ctx.files.paths);
  ctx.trails = await readTrails(ctx.files.paths);
  log(`trail subset: ${ctx.trails.ways.size} ways, ${ctx.trails.relations.size} relations, read in ${seconds(t)}`);
  return ctx.trails;
}

// The difficulty a trail way is drawn with: the hike that uses it, a curated hike first, then a
// hike named like the way, then the shortest; sac_scale where no hike uses it (job 2.7). The
// same hike gives the way its hike_id and hike_name.
const SAC_BAND = { hiking: "easy", mountain_hiking: "moderate", demanding_mountain_hiking: "hard", alpine_hiking: "hard", demanding_alpine_hiking: "hard", difficult_alpine_hiking: "hard" };
function wayHikes(hikes, ways) {
  const best = new Map(); // way id -> { key, id, name, difficulty }
  for (const h of hikes) {
    if (h.kind !== "hike") continue;
    for (const id of h.ways ?? []) {
      const w = ways.get(id);
      const key = [h.difficulty ? 0 : 1, h.source === "curated" ? 0 : w && (w.tags.name === h.name || w.tags.names?.includes(h.name)) ? 1 : 2, h.lengthKm ?? h.distanceKm ?? 0];
      const prev = best.get(id);
      const d = prev ? key[0] - prev.key[0] || key[1] - prev.key[1] || key[2] - prev.key[2] : -1;
      if (d < 0) best.set(id, { key, id: h.id, name: h.source === "curated" ? hikeTitle(h.name) : h.name, difficulty: h.difficulty });
    }
  }
  return best;
}

// The park outlines as polygons for the trail tiles' `park` layer.
async function writeParkAreas(ctx) {
  const parks = existsSync(ctx.files.parks) ? JSON.parse(await readFile(ctx.files.parks, "utf8")).parks : [];
  if (!parks.length) log("warning: no parks file, so the trail tiles have no park layer");
  const lines = parks.map((p) => JSON.stringify({ type: "Feature", properties: { park_id: p.id, name: p.name }, geometry: { type: "MultiPolygon", coordinates: p.polys } }));
  await writeFile(ctx.files.parkareas, `${lines.join("\n")}\n`);
}

// Step: trails. Route relations and trail ways become lines, then Planetiler builds the trail
// tiles. Runs after the hikes step, so a way's colour is its hike's difficulty.
async function stepTrails(ctx) {
  const { ways, relations } = await loadTrails(ctx);
  const curatedFile = join(ctx.work, `${ctx.id}-curated-hikes.json`);
  const hikes = ctx.hikeRecords ?? [
    ...(existsSync(curatedFile) ? JSON.parse(await readFile(curatedFile, "utf8")) : []),
    ...(existsSync(ctx.files.hikes) ? JSON.parse(await readFile(ctx.files.hikes, "utf8")).hikes : []),
  ];
  if (!hikes.length) log("warning: no hike index yet, so trails take their colour from sac_scale alone");
  const diff = wayHikes(hikes, ways);
  const KEEP = ["name", "sac_scale", "trail_visibility", "surface", "foot", "access", "dog", "bicycle", "horse", "operator"];
  const tw = [];
  let fromHike = 0, fromSac = 0, unrated = 0;
  for (const w of ways.values()) {
    if (!isTrailWay(w.tags) || w.ids.length < 2) continue;
    const props = { highway: w.tags.highway, osm_id: w.id };
    for (const k of KEEP) if (w.tags[k] !== undefined) props[k] = w.tags[k];
    const hike = diff.get(w.id);
    if (hike) [props.hike_id, props.hike_name] = [hike.id, hike.name];
    if (!walkable(w.tags)) props.foot = "no"; // the style draws foot=no as closed
    // An unnamed way outside every hike gets no rating, so the map never draws it.
    const d = hike?.difficulty ?? (hike || w.tags.name ? SAC_BAND[w.tags.sac_scale] : null) ?? null;
    if (hike?.difficulty) fromHike++;
    else if (d) fromSac++;
    else unrated++;
    if (d) props.difficulty = d;
    tw.push(JSON.stringify({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: toPositions(w.coords) } }));
  }
  await writeFile(ctx.files.trailways, `${tw.join("\n")}\n`);
  log(`trail ways: ${tw.length}; colour from a hike ${fromHike}, from sac_scale ${fromSac}, unrated ${unrated}`);
  await writeParkAreas(ctx);
  const lines = [];
  let routes = 0;
  for (const rel of relations.values()) {
    if (!ROUTE_TYPES.has(rel.tags.route)) continue;
    const members = routeWays(rel, relations).map((id) => ways.get(id)).filter(Boolean);
    const merged = mergeLines(members);
    if (!merged.length) continue;
    routes++;
    const { name, ref, network, route } = rel.tags;
    lines.push(JSON.stringify({
      type: "Feature",
      properties: { osm_id: rel.id, name, ref, network, route },
      geometry: { type: "MultiLineString", coordinates: merged.map((l) => toPositions(l.coords)) },
    }));
  }
  await writeFile(ctx.files.routes, `${lines.join("\n")}\n`);
  log(`routes: ${routes} hiking route relations with geometry`);

  const { jar, java } = await ensurePlanetiler();
  const tmp = join(CACHE, "planetiler-tmp");
  await rm(ctx.files.trails, { force: true });
  await run(java, [
    "-Xmx8g", "-jar", jar, "generate-custom",
    `--schema=${join(HERE, "trails.yml")}`,
    `--osm_path=${ctx.files.osm}`,
    `--routes_path=${ctx.files.routes}`,
    `--trailways_path=${ctx.files.trailways}`,
    `--parks_path=${ctx.files.parkareas}`,
    `--output=${ctx.files.trails}`,
    `--bounds=${ctx.box.join(",")}`,
    `--tmpdir=${tmp}`,
    "--force",
  ], { capture: true }).then((out) => writeFile(join(ctx.work, "planetiler.log"), out));
  await rm(tmp, { recursive: true, force: true });
  ctx.planetiler = PLANETILER.version;
  log(`trails ${basename(ctx.files.trails)}: ${statSync(ctx.files.trails).size} bytes (log in work/planetiler.log)`);
}

// Step: hikes. The hike index (job 1.4, fixed in job 2.3: direction from the trailhead end,
// shape from the hike's own graph, long trails, time and difficulty), then the app's search and
// geometry files (FORMAT.md). Gain comes from the terrain pack sampled every 10 m.
async function stepHikes(ctx) {
  if (!existsSync(ctx.files.terrain)) throw new Error("hikes needs the terrain step first");
  const trails = await loadTrails(ctx);
  const { hikes: candidates, duplicates, closed } = collectHikes(trails);
  if (closed.length) log(`hikes: ${closed.length} routes not offered, half or more closed to walkers: ${closed.map((c) => `${c.id} ${c.name}`).join("; ")}`);
  const t = performance.now();
  const points = await readAccessPoints(ctx.files.osm, join(ctx.work, `${ctx.id}-access.osm.pbf`));
  log(`hikes: ${points.trailheads.length} trailheads and ${points.parking.length} public parking places for the start of each hike`);
  const near = { trailhead: pointIndex(points.trailheads), parking: pointIndex(points.parking) };
  const terrain = new Terrain(ctx.files.terrain, 12);
  let graph = null;
  if (existsSync(ctx.files.graph)) {
    const buf = await readFile(ctx.files.graph);
    graph = readGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  } else log("warning: no trail graph yet, so loops closed by other trails read as out-and-back");
  // Job 2.5: PAD-US units for the park and agency, OSM features for the attractions.
  const managers = [...(await fetchManagers(ctx.box, join(CACHE, "padus", `managers-${ctx.id}.json`))), ...(await fetchProclamations(ctx.box, join(CACHE, "padus", `proclamations-${ctx.id}.json`)))];
  await readPlaces(ctx.files.osm, ctx.work, ctx.id); // writes work/<id>-places.geojsonl once per clip
  const attractionList = await readAttractions(join(ctx.work, `${ctx.id}-places.geojsonl`));
  log(`hikes: ${managers.length} PAD-US units, ${attractionList.length} OSM attractions`);
  const parkAt = parkIndex(managers);
  const parkingFor = parkingFinder(graph, points.parking, near.parking);
  const extra = { parkAt, parkAlong: (pieces) => parkAlong(parkAt, pieces), attractionsNear: attractionIndex(attractionList), parkingFor };
  const { hikes, stats, longNames, merged } = await buildIndex(candidates, trails, terrain, near, graph, extra);
  // Curated hikes (job 2.4) join the app files; the index file keeps the index alone.
  const parksYmlPath = join(HERE, "curated", "parks.yml");
  const parksById = existsSync(parksYmlPath) ? new Map(readYaml(parksYmlPath).map((p) => [p.id, p])) : new Map();
  const curated = graph ? await curatedHikes(join(HERE, "curated", `${ctx.id}.yml`), { g: graph, terrain, ways: trails.ways, parksById, ...extra }) : { hikes: [], failed: [] };
  if (curated.hikes.length || curated.failed.length) log(`curated: ${curated.hikes.length} hikes routed again from their waypoints, ${curated.failed.length} failed ${JSON.stringify(curated.failed)}`);
  for (const h of curated.hikes) if (h.closedKm) log(`curated: ${h.id} "${h.name}" has ${h.closedKm} km closed to walkers`);
  await terrain.close();
  await writeFile(join(ctx.work, `${ctx.id}-merged.json`), JSON.stringify(merged, null, 1));
  log(`hikes: ${merged.length} groups of records merged into one hike each (list in work/${ctx.id}-merged.json)`);
  ctx.hikeRecords = [...curated.hikes, ...hikes];
  // Curated records beside the index, so `--only trails` colours their ways first as a full build does.
  await writeFile(join(ctx.work, `${ctx.id}-curated-hikes.json`), JSON.stringify(curated.hikes.map(({ profile, ...h }) => h)));
  const index = { region: ctx.id, built: new Date().toISOString(), count: hikes.length, hikes: hikes.map(({ profile, ...h }) => h) };
  await writeFile(ctx.files.hikes, JSON.stringify(index));
  const by = (k) => hikes.reduce((acc, h) => ((acc[h[k]] = (acc[h[k]] ?? 0) + 1), acc), {});
  log(`hikes: ${candidates.length} candidates, ${duplicates} name-only duplicates of a route dropped, ${stats.short} under 0.5 km dropped, ${stats.roads} streets closed to cars dropped`);
  log(`hikes: ${hikes.length} kept (${JSON.stringify(by("source"))}), ${JSON.stringify(by("kind"))}; long-trail names: ${longNames.length}`);
  log(`hikes: shapes ${JSON.stringify(stats.shapes)} (${stats.closedByGraph} loops closed by other trails, ${stats.through ?? 0} routes between two trailheads walked one way), walk follows the shape for ${stats.simple}, drawn as pieces for ${stats.fallback}; ${JSON.stringify(by("difficulty"))}; park from the walk for ${stats.parkFromWalk ?? 0}`);
  log(`hikes: ${stats.samples} terrain samples (${stats.missing} without terrain), ${seconds(t)}; ${basename(ctx.files.hikes)} ${statSync(ctx.files.hikes).size} bytes`);
  const parkUrls = new Map();
  const parksYml = join(HERE, "curated", "parks.yml");
  if (existsSync(parksYml)) for (const p of readYaml(parksYml)) for (const n of p.padus ?? []) if (!parkUrls.has(n)) parkUrls.set(n, p.url);
  const s = await writeSearch(ctx.id, [...curated.hikes, ...hikes], ctx.files, parkUrls);
  const count = (f) => hikes.filter(f).length;
  log(`attributes: park ${count((h) => h.park)}, agency ${count((h) => h.agency)}, trailhead ${count((h) => h.trailhead)}, parking ${count((h) => h.parking)}, attractions ${count((h) => h.attractions.length)}, parking near ${count((h) => h.parking?.via === "near")} and by trail ${count((h) => h.parking?.via === "trail")}, nearest lot only ${count((h) => h.nearestLot)}, dogs ${count((h) => h.dogs)}, wheelchair ${count((h) => h.wheelchair)} of ${hikes.length}`);
  log(`search: ${s.count} records (${s.hikes} hikes, ${s.parks} parks); ${basename(ctx.files.search)} ${statSync(ctx.files.search).size} bytes, ${basename(ctx.files.geometry)} ${statSync(ctx.files.geometry).size} bytes`);
}

// Step: shade. The share of each hike's walk under canopy 3 m or taller, from the Meta and WRI
// canopy height maps (lib/canopy.mjs), written as `shade` on each search record (FORMAT.md). Reads
// only the search and geometry files, so `--only shade,manifest` runs it against an existing pack.
// The height tiles are a pipeline download, deleted after use unless --keep-canopy is given; one
// number per hike is all that reaches the phone.
async function stepShade(ctx) {
  if (!existsSync(ctx.files.search) || !existsSync(ctx.files.geometry)) throw new Error("shade needs the hikes step first");
  const t = performance.now();
  const search = JSON.parse(await readFile(ctx.files.search, "utf8"));
  const fd = openSync(ctx.files.geometry, "r");
  const walks = search.hikes.map((h) => {
    const [offset, length] = h.detail;
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, offset);
    const points = [];
    for (const line of JSON.parse(buf.toString("utf8")).lines) {
      const flat = decodePolyline(line).flat();
      if (flat.length >= 4) points.push(...resample(flat, 10));
    }
    return points;
  });
  closeSync(fd);
  await mkdir(join(CACHE, "canopy-height"), { recursive: true });
  const { shares, tiles, missing } = await shadeOf(walks, join(CACHE, "canopy-height"), { keep: ctx.keepCanopy });
  search.hikes.forEach((h, i) => (h.shade = shares[i]));
  await writeAtomic(ctx.files.search, JSON.stringify(search));
  ctx.canopy = { name: CANOPY.name, licence: CANOPY.licence, tiles: tiles.map((x) => x.url) };
  const known = shares.filter((v) => v !== null);
  const fifths = [0, 1, 2, 3, 4].map((f) => known.filter((v) => Math.min(4, Math.floor(v * 5)) === f).length);
  log(`shade: ${known.length} of ${shares.length} hikes measured from ${tiles.length} canopy tiles${missing.length ? ` (${missing.length} not in the set)` : ""}, ${walks.reduce((a, p) => a + p.length / 2, 0)} points every 10 m; hikes by fifths of shade ${fifths.join(" / ")}, 60% or more: ${known.filter((v) => v >= 0.6).length}; ${seconds(t)}`);
}

// A file written whole beside its target and renamed over it, so a reader never sees half a file
// and a pack folder made of hard links to another copy is never changed in place.
async function writeAtomic(path, text) {
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, text);
  await rename(tmp, path);
}

// Step: parks. One outline per park in the search file (FORMAT.md, PARITY row 46), from the PAD-US
// units the hikes step named the park by, so the app can tell from a track which parks it
// entered. Reads only the search and geometry files, the PAD-US cache and parks.yml:
// `--only parks,manifest` runs it against an existing pack without the full build.
const PARK_SIMPLIFY_M = 20;
const PARK_MIN_AREA_M2 = 1e4; // 0.01 km2
async function stepParks(ctx) {
  if (!existsSync(ctx.files.search)) throw new Error("parks needs the hikes step first");
  const t = performance.now();
  const search = JSON.parse(await readFile(ctx.files.search, "utf8"));
  const features = [...(await fetchManagers(ctx.box, join(CACHE, "padus", `managers-${ctx.id}.json`))), ...(await fetchProclamations(ctx.box, join(CACHE, "padus", `proclamations-${ctx.id}.json`)))];
  const parksYml = join(HERE, "curated", "parks.yml");
  const rows = existsSync(parksYml) ? readYaml(parksYml) : [];
  // The walk of a hike whose start lies outside its park, from the geometry file's byte range.
  const fd = existsSync(ctx.files.geometry) ? openSync(ctx.files.geometry, "r") : null;
  const walkOf = fd === null ? null : (h) => {
    const [offset, length] = h.detail;
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, offset);
    return JSON.parse(buf.toString("utf8")).lines.flatMap(decodePolyline);
  };
  const { file, without, totals } = buildParks(ctx.id, search, features, rows, { tolM: PARK_SIMPLIFY_M, minAreaM2: PARK_MIN_AREA_M2, box: ctx.box }, walkOf);
  if (fd !== null) closeSync(fd);
  else log("warning: no geometry file, so small parcels a walk crosses outside its start are not kept");
  await writeAtomic(ctx.files.parks, JSON.stringify(file));
  // The search file's parks gain bbox, label and type from the outlines (FORMAT.md).
  addParkFields(search, file, features, rows);
  await writeAtomic(ctx.files.search, JSON.stringify(search));
  const points = file.parks.reduce((a, p) => a + p.polys.reduce((b, poly) => b + poly.reduce((c, r) => c + r.length, 0), 0), 0);
  log(`parks: ${file.parks.length} outlines of ${search.parks.length} parks, ${points} points from ${totals.rings} PAD-US rings (${totals.droppedSmall} under 0.01 km2, ${totals.droppedInside} inside another polygon of the park, ${totals.droppedOutside} outside the box, ${totals.droppedCollapsed} collapsed, ${totals.keptSmall} small ones kept for a hike's start or walk or a park with nothing bigger; ${totals.walksRead} walks read for starts outside their park), ${seconds(t)}; ${basename(ctx.files.parks)} ${statSync(ctx.files.parks).size} bytes`);
  if (without.length) log(`warning: ${without.length} parks without an outline: ${without.join(", ")}`);
}

// Step: graph. The routable trail graph (job 2.2): a vertex at every junction, foot and access
// rules applied, climb per edge from the terrain pack. Layout in lib/graph.mjs.
async function stepGraph(ctx) {
  if (!existsSync(ctx.files.terrain)) throw new Error("graph needs the terrain step first");
  const trails = await loadTrails(ctx);
  // Roads for the connectors, cut from the clip once.
  const roadsPbf = join(ctx.work, `${ctx.id}-roads.osm.pbf`);
  if (!existsSync(roadsPbf) || statSync(roadsPbf).mtimeMs < statSync(ctx.files.osm).mtimeMs) {
    await run("osmium", ["tags-filter", ctx.files.osm, "w/highway=residential,unclassified,service,living_street,pedestrian,tertiary,tertiary_link,secondary,secondary_link,primary,primary_link", "--overwrite", "--no-progress", "-o", roadsPbf]);
  }
  const terrain = new Terrain(ctx.files.terrain, 12);
  const result = await buildGraph(trails, terrain, { region: ctx.id, box: ctx.box, roadsPbf });
  await terrain.close();
  await writeGraph(ctx.files.graph, result);
  const s = result.stats;
  if (s.connectors) log(`graph: road connectors ${JSON.stringify(s.connectors)}`);
  log(`graph: ${s.trailWays} trail ways and ${s.routeRoads} route roads in, ${s.closed} closed to walkers left out (foot or access no or private), ${s.area} areas left out, ${s.footOverride} kept by foot=yes over access=no`);
  log(`graph: ${s.vertices} vertices, ${s.edges} edges, ${s.km} km, ${s.points} drawn points, ${s.samples} terrain samples, ${s.names} names, built in ${s.seconds.toFixed(1)} s; ${basename(ctx.files.graph)} ${statSync(ctx.files.graph).size} bytes`);
}

// Step: places. Towns and places for the app's place search (job 2.7, FORMAT.md).
async function stepPlaces(ctx) {
  if (!existsSync(ctx.files.osm)) throw new Error("places needs the clip step first");
  const r = await buildPlaces(ctx.files.osm, ctx.work, ctx.id, ctx.files.places, ctx.box);
  log(`places: ${r.count} towns and places ${JSON.stringify(r.byKind)}; ${basename(ctx.files.places)} ${statSync(ctx.files.places).size} bytes`);
}

// Step: style. The map style is the same for every region (app/style/style.ts); this step
// runs its contrast and style-spec check so a pack never ships beside a failing style.
async function stepStyle(ctx) {
  const out = await run(process.execPath, [join(HERE, "check-contrast.mjs")], { capture: true });
  await writeFile(join(ctx.work, "contrast.log"), out);
  const lines = out.trim().split("\n");
  log(`style: ${lines.at(-2)}; ${lines.at(-1)} (full table in work/contrast.log)`);
}

// Step: manifest. Sizes and SHA-256 of every file the app reads (`files`, what push-packs and the
// app's pack loader copy to the phone), and of the pipeline's own index (`pipelineFiles`, never
// sent to the phone).
const APP_KINDS = ["base", "trails", "terrain", "search", "places", "geometry", "graph", "parks"];
// Written by build-photos.mjs; kept in the manifest across rebuilds when they are there.
const PHOTO_KINDS = ["photos", "covers"];
async function stepManifest(ctx) {
  const files = [];
  const pipelineFiles = [];
  for (const [kind, path] of Object.entries(ctx.packFiles)) {
    if (!existsSync(path)) continue;
    ([...APP_KINDS, ...PHOTO_KINDS].includes(kind) ? files : pipelineFiles).push({ kind, name: basename(path), bytes: statSync(path).size, sha256: await hashFile(path) });
  }
  const rank = (k) => [...APP_KINDS, ...PHOTO_KINDS].indexOf(k);
  files.sort((a, b) => rank(a.kind) - rank(b.kind));
  const missingKinds = APP_KINDS.filter((k) => !files.some((f) => f.kind === k));
  if (missingKinds.length) log(`warning: the manifest lacks app files: ${missingKinds.join(", ")}`);
  const previous = existsSync(ctx.files.manifest) ? JSON.parse(await readFile(ctx.files.manifest, "utf8")) : {};
  // Coverage split into land and sea, read from the basemap's land polygons.
  let land = null;
  if (ctx.extractFeatures && existsSync(ctx.files.base)) {
    const split = coverageByLand(ctx.extractFeatures, ctx.box, landTest(ctx.files.base));
    land = {
      landPoints: split.land.total,
      landCovered: split.land.covered,
      seaPoints: split.sea.total,
      seaCovered: split.sea.covered,
      outside: split.outside,
    };
    log(`coverage: land ${split.land.covered} of ${split.land.total} grid points, sea ${split.sea.covered} of ${split.sea.total}; outside every extract: ${split.outside.filter((o) => o.kind === "land").length} land, ${split.outside.filter((o) => o.kind === "sea").length} sea`);
    if (split.outside.some((o) => o.kind === "land")) log(`warning: land outside every extract: ${JSON.stringify(split.outside.filter((o) => o.kind === "land").map((o) => o.point))}`);
  }
  const manifest = {
    id: ctx.id,
    name: ctx.known?.name ?? ctx.id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" "),
    box: ctx.box,
    built: new Date().toISOString(),
    sources: {
      ...previous.sources,
      ...(ctx.extracts && {
        osm: {
          extracts: ctx.extracts.map(({ id, url, bytes, md5 }) => ({ id, url, bytes, md5 })),
          timestamp: ctx.extract.timestamp,
          coverage: +ctx.extract.coverage.toFixed(3),
          gridPointsMissing: ctx.extract.missing,
          ...(land && { land }),
        },
      }),
      ...(ctx.basemap && { basemap: ctx.basemap }),
      ...(ctx.planetiler && { planetiler: ctx.planetiler }),
      ...(ctx.terrain && { terrain: ctx.terrain }),
      ...(ctx.canopy && { canopy: ctx.canopy }),
    },
    files,
    pipelineFiles,
  };
  await writeAtomic(ctx.files.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of files) log(`manifest ${f.name}: ${f.bytes} bytes, sha256 ${f.sha256.slice(0, 12)}`);
  log(`manifest: ${files.length} app files, ${files.reduce((a, f) => a + f.bytes, 0)} bytes; pipeline only: ${pipelineFiles.map((f) => f.name).join(", ") || "none"}`);
}

const STEPS = [
  ["source", stepSource],
  ["clip", stepClip],
  ["basemap", stepBasemap],
  ["terrain", stepTerrain],
  ["graph", stepGraph],
  ["hikes", stepHikes],
  ["shade", stepShade],
  ["parks", stepParks],
  ["trails", stepTrails],
  ["places", stepPlaces],
  ["style", stepStyle],
  ["manifest", stepManifest],
];

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const known = REGIONS[opts.id] && sameBox(REGIONS[opts.id].box, opts.box) ? REGIONS[opts.id] : null;
  const out = join(OUT_ROOT, opts.id);
  const work = join(out, "work");
  await mkdir(work, { recursive: true });
  await mkdir(CACHE, { recursive: true });
  const files = {
    osm: join(work, `${opts.id}.osm.pbf`),
    base: join(out, `${opts.id}-base.pmtiles`),
    trails: join(out, `${opts.id}-trails.pmtiles`),
    terrain: join(out, `${opts.id}-terrain.pmtiles`),
    hikes: join(out, `${opts.id}-hikes.json`),
    graph: join(out, `${opts.id}-graph.bin`),
    search: join(out, `${opts.id}-search.json`),
    geometry: join(out, `${opts.id}-geometry.jsonl`),
    places: join(out, `${opts.id}-places.json`),
    parks: join(out, `${opts.id}-parks.json`),
    paths: join(work, `${opts.id}-paths.osm.pbf`),
    routes: join(work, `${opts.id}-routes.geojsonl`),
    trailways: join(work, `${opts.id}-trailways.geojsonl`),
    parkareas: join(work, `${opts.id}-parkareas.geojsonl`),
    manifest: join(out, "manifest.json"),
  };
  const ctx = { ...opts, known, out, work, files, packFiles: { base: files.base, trails: files.trails, terrain: files.terrain, hikes: files.hikes, graph: files.graph, search: files.search, geometry: files.geometry, places: files.places, parks: files.parks, photos: join(out, `${opts.id}-photos.json`), covers: join(out, `${opts.id}-covers.bin`) } };
  log(`build-region ${opts.id} [${opts.box.join(", ")}]${known ? ` (${known.name}, pinned sources)` : ""}`);

  const t0 = performance.now();
  const timings = [];
  for (const [name, fn] of STEPS) {
    const implied = name === "shade" && opts.only?.includes("hikes"); // hikes rewrites the search file without shade
    if ((opts.only && !opts.only.includes(name) && !implied) || opts.skip.includes(name)) continue;
    if (name === "clip" && !ctx.extracts && opts.only) await stepSource(ctx); // clip needs the source paths
    const t = performance.now();
    log(`step ${name}`);
    await fn(ctx);
    timings.push(`${name} ${seconds(t)}`);
  }
  log(`done in ${seconds(t0)}: ${timings.join(", ")}`);
}

main().catch((err) => {
  console.error(`build-region failed: ${err.message}`);
  process.exit(1);
});
