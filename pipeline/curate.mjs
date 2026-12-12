#!/usr/bin/env node
// Job 2.4: merge the research files, route every candidate along the trail graph, and write
// pipeline/curated/norcal.yml with the hikes within 10% of the agency's figure and a miss list.
//   node pipeline/curate.mjs <research-dir> [--region norcal] [--write]
//   node pipeline/curate.mjs <research-dir> --sheet <group> [--out file.yml]
// <research-dir> holds A.yml to D.yml (candidates) and points-A.yml to points-D.yml (the pointing
// pass's overlay: points per candidate, preferred over name lookup; see curated/SCHEMA.md).
// --sheet lists, for one group, every candidate whose points do not resolve cleanly and why. It
// never routes and prints no distances, so the pointing pass stays blind to the gate.
// Needs build-region's clip and graph for the region (out/<id>/work/<id>.osm.pbf, <id>-graph.bin).
// Research files are read, never changed. Park extents come from PAD-US once and are kept in
// pipeline/curated/park-extents.json.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { curateOne, keyOf, resolve, slug, validate } from "./lib/curate.mjs";
import { readGraph } from "./lib/graph.mjs";
import { unitExtent } from "./lib/padus.mjs";
import { placeIndex, readPlaces } from "./lib/places.mjs";
import { log } from "./lib/util.mjs";
import { readYaml, yamlDocument } from "./lib/yaml.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const region = args.includes("--region") ? args[args.indexOf("--region") + 1] : "norcal";
const write = args.includes("--write");
const sheetGroup = args.includes("--sheet") ? args[args.indexOf("--sheet") + 1] : null;
const sheetOut = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
// --write --out <file>: write the curated file elsewhere (to compare runs) instead of curated/<id>.yml.
if (!dir) {
  console.error("usage: node pipeline/curate.mjs <research-dir> [--region norcal] [--write]");
  process.exit(2);
}
const BOX = { norcal: [-124.6, 35.7, -117.5, 42.1] }[region];
const out = join(HERE, "out", region);
const curated = join(HERE, "curated");

// Parks and their PAD-US extents.
const parks = readYaml(join(curated, "parks.yml"));
const parksById = new Map(parks.map((p) => [p.id, p]));
const extentsPath = join(curated, "park-extents.json");
const extents = existsSync(extentsPath) ? JSON.parse(readFileSync(extentsPath, "utf8")) : {};
let fetched = 0;
for (const p of parks) {
  if (extents[p.id] && JSON.stringify(extents[p.id].names) === JSON.stringify(p.padus)) continue;
  const e = await unitExtent(p.padus, BOX);
  extents[p.id] = e ? { names: p.padus, box: e.box, units: e.units } : { names: p.padus, box: null, units: [] };
  fetched++;
}
if (fetched) await writeFile(extentsPath, `${JSON.stringify(extents, null, 1)}\n`);
const noExtent = parks.filter((p) => !extents[p.id]?.box).map((p) => p.id);
log(`parks: ${parks.length}, PAD-US extents fetched ${fetched}, without an extent: ${noExtent.join(", ") || "none"}`);

// Research files.
const files = readdirSync(dir).filter((f) => /^[A-Z]\.ya?ml$/.test(f)).sort();
// Overlays from the pointing pass, keyed by park and name.
const overlays = new Map();
for (const f of readdirSync(dir).filter((x) => /^points-[A-Z]\.ya?ml$/.test(x)).sort()) {
  try {
    const doc = readYaml(join(dir, f));
    for (const o of doc?.points ?? []) overlays.set(keyOf(o.park, o.name), { ...o, file: f });
  } catch (err) {
    console.error(`overlay ${f} is not valid YAML: ${err.message}`);
  }
}
const candidates = [];
const skipped = [];
const invalid = [];
let alltrails = 0;
for (const f of files) {
  const path = join(dir, f);
  const text = readFileSync(path, "utf8");
  alltrails += (text.match(/alltrails/gi) ?? []).length;
  let doc;
  try {
    doc = readYaml(path);
  } catch (err) {
    invalid.push({ file: f, problem: err.message });
    continue;
  }
  const group = doc?.group ?? basename(f).replace(/\.ya?ml$/, "");
  for (const c of doc?.hikes ?? []) {
    if (typeof c.dogs === "boolean") c.dogs = c.dogs ? "yes" : "no"; // YAML 1.1 reads yes and no as booleans
    candidates.push({ ...c, group, file: f });
  }
  for (const s of doc?.skipped ?? []) skipped.push({ ...s, group });
}
log(`research: ${files.join(", ") || "no files"}; ${candidates.length} candidates, ${skipped.length} skipped by the researchers, ${invalid.length} files unreadable, ${overlays.size} overlay entries, ${alltrails} AllTrails mentions`);

const g = (() => {
  const buf = readFileSync(join(out, `${region}-graph.bin`));
  return readGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
})();
const places = placeIndex(await readPlaces(join(out, "work", `${region}.osm.pbf`), join(out, "work"), region));
log(`graph ${g.V} vertices, ${places.places.length} named places`);

// The sheet: resolution only, no routing and no distances.
if (sheetGroup) {
  const rows = [];
  let clean = 0;
  for (const c of candidates.filter((x) => x.group === sheetGroup)) {
    const { fatal } = validate(c, parksById, c.group);
    const overlay = overlays.get(keyOf(c.park, c.name)) ?? null;
    if (fatal.length) {
      rows.push({ name: c.name ?? null, park: c.park ?? null, url: c.url ?? null, unresolved: [{ part: "schema", note: fatal.join("; ") }] });
      continue;
    }
    const r = resolve(c, { g, places, parksById, extents }, overlay);
    if (r.ok && !r.issues.length) {
      clean++;
      continue;
    }
    rows.push({
      name: c.name,
      park: c.park,
      url: c.url,
      shape: c.shape,
      agencyWords: { trailhead: c.trailhead?.name ?? null, end: c.end ?? null, via: c.via ?? [], trails: c.trails ?? [] },
      overlay: overlay ? overlay.file : null,
      routable: r.ok,
      unresolved: r.issues,
      lookup: [c.trailhead?.name, c.end, ...(c.via ?? [])].filter(Boolean).map((q) => `node pipeline/curate-lookup.mjs ${JSON.stringify(q)} --park ${c.park}`),
    });
  }
  const doc = { group: sheetGroup, built: new Date().toISOString(), clean, needPoints: rows.length, candidates: rows };
  const text = yamlDocument(`Pointing sheet for group ${sheetGroup}, from pipeline/curate.mjs --sheet. No routing and no distances.\nFix a row by adding its points to points-${sheetGroup}.yml (format in pipeline/curated/SCHEMA.md).`, doc);
  if (sheetOut) await writeFile(sheetOut, text);
  else process.stdout.write(text);
  log(`sheet ${sheetGroup}: ${clean} candidates resolve cleanly, ${rows.length} need points${sheetOut ? `; written to ${sheetOut}` : ""}`);
  process.exit(0);
}

const hikes = [];
const missed = [];
const seen = new Set();
const t0 = performance.now();
for (const c of candidates) {
  const key = `${c.park}/${slug(c.name ?? "")}`;
  if (seen.has(key)) {
    invalid.push({ file: c.file, name: c.name, park: c.park, problem: "duplicate of an earlier candidate" });
    continue;
  }
  seen.add(key);
  const { fatal, minor } = validate(c, parksById, c.group);
  if (fatal.length) {
    invalid.push({ file: c.file, name: c.name ?? null, park: c.park ?? null, problem: fatal.join("; ") });
    continue;
  }
  if (minor.length) invalid.push({ file: c.file, name: c.name, park: c.park, problem: `minor, kept: ${minor.join("; ")}` });
  const r = curateOne(c, { g, places, parksById, extents }, overlays.get(key) ?? null);
  if (r.hike) hikes.push({ ...r.hike, group: c.group });
  else missed.push({ ...r.miss, group: c.group });
}
const reasons = {};
for (const m of missed) {
  const k = m.reason.startsWith("routed ") ? (Math.abs(m.offPct) <= 25 ? "routed distance 10 to 25% off" : "routed distance over 25% off") : m.reason.startsWith("route detours") ? "route detours" : m.reason.replace(/".*?"/g, '"..."').replace(/\(.*?\)/g, "").slice(0, 90);
  reasons[k] = (reasons[k] ?? 0) + 1;
}
const byGroup = {};
for (const h of hikes) byGroup[h.group] = (byGroup[h.group] ?? 0) + 1;
log(`routed ${candidates.length} candidates in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${hikes.length} within 10%, ${missed.length} missed, ${invalid.filter((i) => !i.problem.startsWith("minor")).length} invalid`);
log(`passing by group ${JSON.stringify(byGroup)}; misses ${JSON.stringify(reasons)}`);

if (write) {
  hikes.sort((a, b) => a.park.localeCompare(b.park) || a.name.localeCompare(b.name));
  const doc = {
    region,
    built: new Date().toISOString(),
    counts: { candidates: candidates.length, passed: hikes.length, missed: missed.length, invalid: invalid.length, skippedByResearch: skipped.length },
    hikes,
    missed,
    invalid,
    skipped,
  };
  const comment = [
    "Curated day hikes (job 2.4), written by pipeline/curate.mjs. Do not edit by hand: change the",
    "research or the tool and run it again.",
    "Facts come from each hike's agency page (url). Descriptions are written from those facts; a",
    "description with descriptionSource quotes the National Park Service (public domain).",
    "Never from any hiking or review site (HANDOFF rules 1 and 15).",
    "Each hike was routed along OpenStreetMap trails through its waypoints; routedKm is the walk",
    "(out-and-back counted both ways) and offPct its distance from the agency's figure on the",
    "agency's own basis. Only hikes within 10% are listed under hikes; the rest are under missed.",
  ].join("\n");
  const path = sheetOut ?? join(curated, `${region}.yml`);
  await writeFile(path, yamlDocument(comment, doc));
  const written = await readFile(path, "utf8");
  log(`wrote ${path}: ${written.length} bytes; AllTrails mentions in it: ${(written.match(/alltrails/gi) ?? []).length}`);
}
