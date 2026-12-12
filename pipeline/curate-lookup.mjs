#!/usr/bin/env node
// Look up OpenStreetMap places for the job 2.4 pointing pass: which feature an agency means by
// "Happy Isles", "the Glen Alpine trailhead" or "the Snow Creek Trail junction".
//   node pipeline/curate-lookup.mjs "<query>" --park <id> [--region norcal] [--kind trailhead,parking] [--limit 25]
//   node pipeline/curate-lookup.mjs --batch <file> [--region norcal]
// A batch file holds one lookup per line, written as on the command line without the script:
//   "Happy Isles" --park yose --kind trailhead,parking
//   "Glacier Point" --park yose --limit 10
// Blank lines and lines starting with # are skipped. The graph and places load once for the batch.
// Searches inside the park's PAD-US extent and 2 km around it. Prints, for each candidate, a stable
// id (OSM type and id, or j:<lon>,<lat> for a junction of two named trails), its kind, name,
// coordinates, a few OSM tags and the parks whose extent holds it. It never routes and prints no
// distances, so a point is chosen from the agency's words alone (HANDOFF job 2.4, PARITY rule:
// a point is never picked by looking at a routed distance).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readGraph } from "./lib/graph.mjs";
import { normalize, placeIndex, readPlaces } from "./lib/places.mjs";
import { readYaml } from "./lib/yaml.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (args, name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const region = flag(argv, "--region", "norcal");
const batchFile = flag(argv, "--batch");

// Split one batch line like a shell would: quoted strings stay whole.
function tokens(line) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2] ?? m[3]);
  return out;
}
const parse = (args) => ({
  query: args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")),
  parkId: flag(args, "--park"),
  kinds: flag(args, "--kind")?.split(",") ?? null,
  limit: Number(flag(args, "--limit", 25)),
});
const jobs = [];
if (batchFile) {
  if (!existsSync(batchFile)) {
    console.error(`no batch file ${batchFile}`);
    process.exit(2);
  }
  readFileSync(batchFile, "utf8").split("\n").forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith("#")) return;
    jobs.push({ ...parse(tokens(line)), line: i + 1, text: line.trim() });
  });
} else jobs.push({ ...parse(argv), line: null, text: null });
if (!jobs.length || jobs.some((j) => !j.query || !j.parkId) && !batchFile) {
  console.error('usage: node pipeline/curate-lookup.mjs "<query>" --park <id> [--kind trailhead,parking] [--limit 25]\n       node pipeline/curate-lookup.mjs --batch <file>');
  process.exit(2);
}

const extents = JSON.parse(readFileSync(join(HERE, "curated", "park-extents.json"), "utf8"));
const parks = readYaml(join(HERE, "curated", "parks.yml"));
const places = placeIndex(await readPlaces(join(HERE, "out", region, "work", `${region}.osm.pbf`), join(HERE, "out", region, "work"), region));
const buf = readFileSync(join(HERE, "out", region, `${region}-graph.bin`));
const g = readGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const inBox = ([x, y], b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
const parksAt = (pt) => parks.filter((p) => extents[p.id]?.box && inBox(pt, extents[p.id].box)).map((p) => p.id);
const fmt = ([x, y]) => `[${x.toFixed(6)}, ${y.toFixed(6)}]`;
const STOP = new Set(["trail", "trailhead", "the", "of", "and", "to", "lot", "parking", "area", "road", "loop"]);
const vpt = (v) => [g.vertexLon[v] / 1e6, g.vertexLat[v] / 1e6];
const out = (p) => process.stdout.write(`${p}\n`);

function lookupOne({ query, parkId, kinds, limit, line, text }) {
  if (line !== null) out(`\n=== line ${line}: ${text}`);
  if (!query || !parkId) {
    out('  skipped: a line needs "<query>" and --park <id>');
    return;
  }
  const ext = extents[parkId]?.box;
  if (!ext) {
    out(`  skipped: park "${parkId}" has no extent; ids are the "id" fields in pipeline/curated/parks.yml`);
    return;
  }
  const box = [ext[0] - 0.02, ext[1] - 0.02, ext[2] + 0.02, ext[3] + 0.02];
  const q = normalize(query);
  const words = q.split(" ").filter((w) => w && !STOP.has(w));
  const allWords = q.split(" ").filter(Boolean);
  const rank = (norm) => {
    if (!norm) return 0;
    if (norm === q) return 3;
    if (` ${norm} `.includes(` ${q} `) || ` ${q} `.includes(` ${norm} `)) return 2;
    const have = new Set(norm.split(" "));
    const use = words.length ? words : allWords;
    return use.filter((w) => have.has(w)).length / Math.max(1, use.length);
  };
  out(`query "${query}" in ${parkId} (${parks.find((p) => p.id === parkId)?.name}), search box ${fmt([box[0], box[1]])} to ${fmt([box[2], box[3]])}`);

  // Places: named features, plus unnamed trailheads and parking when the query asks for them.
  const wantsAccess = /\b(parking|lot|trailhead|staging|pullout|turnout)\b/i.test(query) || kinds?.some((k) => k === "trailhead" || k === "parking");
  const hits = [];
  for (const p of places.places) {
    if (kinds && !kinds.includes(p.kind)) continue;
    const pts = p.points.filter((pt) => inBox(pt, box));
    if (!pts.length) continue;
    let r = rank(p.norm);
    if (!p.name && wantsAccess) r = 0.01; // unnamed access points come last
    if (r <= 0) continue;
    hits.push({ r, p, pt: pts[0], n: pts.length });
  }
  hits.sort((a, b) => b.r - a.r || (a.p.name ?? "~").localeCompare(b.p.name ?? "~"));
  out(`places (${hits.length} match, showing ${Math.min(limit, hits.length)}):`);
  for (const { p, pt, n } of hits.slice(0, limit)) {
    const tags = Object.entries(p.tags ?? {}).map(([k, v]) => `${k}=${v}`).join(" ");
    out(`  ${p.osm.padEnd(14)} ${p.kind.padEnd(12)} ${JSON.stringify(p.name ?? "(no name)")} ${fmt(pt)}${n > 1 ? ` (one of ${n} points on its outline or line)` : ""}  ${tags}  parks: ${parksAt(pt).join(", ") || "none"}`);
  }

  // Named trails and their junctions, from the trail graph (no lengths).
  const matchingNames = new Set();
  g.names.forEach((n, i) => {
    if (n && rank(normalize(n)) >= (words.length > 1 ? 0.5 : 1)) matchingNames.add(i);
  });
  const ways = new Map();
  const junctions = new Map();
  for (let e = 0; e < g.E; e++) {
    if (!matchingNames.has(g.edgeName[e])) continue;
    const a = vpt(g.edgeFrom[e]);
    const b = vpt(g.edgeTo[e]);
    if (!inBox(a, box) && !inBox(b, box)) continue;
    const id = `w${g.edgeWay[e]}`;
    if (!ways.has(id)) ways.set(id, { name: g.names[g.edgeName[e]], kind: g.header.kinds[g.edgeKind[e] & 7], ends: new Map() });
    const w = ways.get(id);
    for (const v of [g.edgeFrom[e], g.edgeTo[e]]) w.ends.set(v, (w.ends.get(v) ?? 0) + 1);
    for (const v of [g.edgeFrom[e], g.edgeTo[e]]) {
      const names = new Set();
      for (let i = g.adjStart[v]; i < g.adjStart[v + 1]; i++) {
        const n = g.names[g.edgeName[g.adj[i]]];
        if (n) names.add(n);
      }
      if (names.size >= 2) junctions.set(v, [...names].sort());
    }
  }
  out(`named trail ways (${ways.size}, showing ${Math.min(limit, ways.size)}):`);
  for (const [id, w] of [...ways].slice(0, limit)) {
    const ends = [...w.ends].filter(([, n]) => n === 1).map(([v]) => fmt(vpt(v)));
    out(`  ${id.padEnd(14)} ${w.kind.padEnd(12)} ${JSON.stringify(w.name)} ends ${ends.slice(0, 2).join(" and ") || "(closed)"}  parks: ${parksAt(vpt([...w.ends.keys()][0])).join(", ") || "none"}`);
  }
  out(`junctions of a matching trail with another named trail (${junctions.size}, showing ${Math.min(limit, junctions.size)}):`);
  for (const [v, names] of [...junctions].slice(0, limit)) {
    const pt = vpt(v);
    out(`  j:${pt[0].toFixed(6)},${pt[1].toFixed(6)}  ${names.map((n) => JSON.stringify(n)).join(" / ")}  ${fmt(pt)}  parks: ${parksAt(pt).join(", ") || "none"}`);
  }
}

for (const job of jobs) lookupOne(job);
