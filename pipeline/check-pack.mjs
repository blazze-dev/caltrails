#!/usr/bin/env node
// Gate check for job 2.7: every app file is in manifest.json with the right size and SHA-256, and
// hikes read from norcal-geometry.jsonl by the byte range in norcal-search.json match their
// source (the hike index for index hikes, pipeline/curated/norcal.yml for curated ones), and every
// `shade` is null or 0 to 1.
//   node pipeline/check-pack.mjs [region=norcal] [--sample 25]
import { createHash } from "node:crypto";
import { createReadStream, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { readYaml } from "./lib/yaml.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const region = args.find((a) => !a.startsWith("--")) ?? "norcal";
const sample = Number(args.includes("--sample") ? args[args.indexOf("--sample") + 1] : 25);
const out = join(HERE, "out", region);
const APP_FILES = ["base", "trails", "terrain", "search", "places", "geometry", "graph", "parks"];

const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
let ok = true;
const files = [];
for (const kind of APP_FILES) {
  const f = manifest.files.find((x) => x.kind === kind);
  if (!f) {
    files.push({ kind, problem: "not in manifest.json" });
    ok = false;
    continue;
  }
  const path = join(out, f.name);
  if (!existsSync(path)) {
    files.push({ kind, name: f.name, problem: "missing on disk" });
    ok = false;
    continue;
  }
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  const sha = hash.digest("hex");
  const size = statSync(path).size;
  const good = sha === f.sha256 && size === f.bytes;
  if (!good) ok = false;
  files.push({ kind, name: f.name, bytes: size, sha256: good ? "matches" : `differs (${sha.slice(0, 12)} on disk, ${f.sha256.slice(0, 12)} listed)` });
}

// Byte-range reads against the source.
const search = JSON.parse(readFileSync(join(out, `${region}-search.json`), "utf8"));
const index = new Map(JSON.parse(readFileSync(join(out, `${region}-hikes.json`), "utf8")).hikes.map((h) => [h.id, h]));
const curatedPath = join(HERE, "curated", `${region}.yml`);
const curated = existsSync(curatedPath) ? new Map(readYaml(curatedPath).hikes.map((h) => [h.id, h])) : new Map();
const fd = openSync(join(out, `${region}-geometry.jsonl`), "r");
let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const picks = new Set([search.hikes.findIndex((h) => h.name === "Tennessee Valley Trail"), search.hikes.length - 1, 0]);
for (const [i, h] of search.hikes.entries()) if (h.curated && picks.size < sample / 2) picks.add(i);
while (picks.size < Math.min(sample, search.hikes.length)) picks.add(Math.floor(rnd() * search.hikes.length));
const checks = [];
for (const i of picks) {
  if (i < 0) continue;
  const h = search.hikes[i];
  const [offset, length] = h.detail;
  const buf = Buffer.alloc(length);
  readSync(fd, buf, 0, length, offset);
  let d;
  try {
    d = JSON.parse(buf.toString("utf8"));
  } catch {
    checks.push({ id: h.id, pass: false, problem: "the byte range is not one JSON record" });
    ok = false;
    continue;
  }
  const problems = [];
  if (d.id !== h.id) problems.push(`record id ${d.id}`);
  if (!h.curated) {
    const src = index.get(h.id);
    if (!src) problems.push("not in the hike index");
    else {
      if (JSON.stringify(d.lines) !== JSON.stringify(src.geometry)) problems.push("lines differ from the index");
      if (JSON.stringify(d.ways) !== JSON.stringify(src.ways)) problems.push("ways differ from the index");
      if (h.km !== src.distanceKm || h.climbM !== src.climbM) problems.push("km or climb differ from the index");
    }
  } else {
    const src = curated.get(h.id);
    if (!src) problems.push("not in pipeline/curated");
    else {
      if (Math.abs(h.km - src.routedKm) > 0.011) problems.push(`km ${h.km} differs from the curation run's ${src.routedKm}`);
      if (d.agencyUrl !== src.url) problems.push("agency url differs");
    }
  }
  if (!Array.isArray(d.lines) || !d.lines.length) problems.push("no lines");
  if (problems.length) ok = false;
  checks.push({ id: h.id, name: h.name, curated: !!h.curated, bytes: length, pass: !problems.length, ...(problems.length && { problems }) });
}
// Shade (Ask CalTrails): absent on older packs, else null or 0 to 1 with at most 2 decimals.
const shadeBad = search.hikes.filter((h) => "shade" in h && h.shade !== null && !(typeof h.shade === "number" && h.shade >= 0 && h.shade <= 1 && Math.abs(h.shade * 100 - Math.round(h.shade * 100)) < 1e-9));
const shadeKnown = search.hikes.filter((h) => typeof h.shade === "number").length;
if (shadeBad.length) ok = false;
console.log(JSON.stringify({ files }, null, 1));
console.log(JSON.stringify({ shade: { measured: shadeKnown, unknown: search.hikes.length - shadeKnown, outOfRange: shadeBad.slice(0, 5).map((h) => ({ id: h.id, shade: h.shade })) } }));
console.log(JSON.stringify({ hikesRead: checks.length, passed: checks.filter((c) => c.pass).length, curatedRead: checks.filter((c) => c.curated).length, failures: checks.filter((c) => !c.pass) }));
console.log(JSON.stringify({ sample: checks.find((c) => c.name === "Tennessee Valley Trail") ?? checks[0] }));
process.exit(ok ? 0 : 1);
