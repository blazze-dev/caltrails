// Trail and park photos from Wikimedia Commons, for one built region.
//
//   node pipeline/build-photos.mjs longridge
//   node pipeline/build-photos.mjs norcal [--box west,south,east,north]
//   node pipeline/build-photos.mjs norcal --review
//
// Reads the region's search, geometry and parks files. Lists the geotagged files of the map
// tiles the hikes cross (a full tile is split in four), asks Commons about the ones near a walk
// or inside a park, keeps openly licensed scenery (lib/scenery.mjs), and writes
// <region>-photos.json and <region>-covers.bin, both listed in the manifest (FORMAT.md).
// Every answer and thumbnail is cached in pipeline/.cache/commons, so a stopped run resumes and
// a second region reuses what the first one asked. One request a second, Bay Area first.
// pipeline/curated/photo-block.txt lists files never to show, one name a line, and
// photo-checked.txt the pictures somebody looked at and passed: a second or third picture is
// always one of those. --review writes no pack: it fetches the thumbnails of the
// pictures still waiting and lists them in .cache/commons/review.txt for check-covers.swift.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resample } from "./lib/hikes.mjs";
import { decodePolyline, inPolygon } from "./lib/parks.mjs";
import { judge, titleAllows, titleScore } from "./lib/scenery.mjs";
import { haversine } from "./lib/osm.mjs";

const args = process.argv.slice(2);
const boxArg = args.includes("--box") ? args.splice(args.indexOf("--box"), 2)[1].split(",").map(Number) : null;
const review = args.includes("--review") && Boolean(args.splice(args.indexOf("--review"), 1));
const region = args[0] || "longridge";
const dir = path.join(import.meta.dirname, "out", region);
const cache = path.join(import.meta.dirname, ".cache", "commons");
for (const d of ["tiles", "thumbs"]) fs.mkdirSync(path.join(cache, d), { recursive: true });

const API = "https://commons.wikimedia.org/w/api.php";
const UA = "CalTrails-pipeline/0.1 (trail photo lookup)";
const TILE = 0.08; // degrees
const MIN_TILE = 0.0025;
const NEAR_M = 250; // a photo this close to the walk belongs to the hike
const PER_HIKE = 3;
const PER_PARK = 3;
const ASK_HIKE = 30;
const ASK_PARK = 60;
const SAME_SPOT_M = 100; // two pictures by one author this close are the same view
const COVER = { w: 300, h: 200, q: 45 };
const BAY = [-122.2, 37.6];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
let requests = 0;
async function fetchSlow(url, init = {}) {
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(0, last + 1000 - Date.now()));
    last = Date.now();
    requests++;
    let res = null;
    try {
      res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...init.headers }, signal: AbortSignal.timeout(60_000) });
    } catch (err) {
      if (attempt >= 6) throw err;
    }
    if (res?.ok || res?.status === 404) return res;
    if (attempt >= 6) throw new Error(`Commons answered ${res?.status} for ${String(url).slice(0, 120)}`);
    const wait = Number(res?.headers.get("retry-after")) || 15 * (attempt + 1);
    console.log(`waiting ${wait} s (${res?.status ?? "no answer"})`);
    await sleep(wait * 1000);
  }
}

// ---- what to cover ---------------------------------------------------------------------------
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, `${region}-${name}`), "utf8"));
const search = read("search.json");
const parks = read("parks.json").parks;
const geometry = fs.readFileSync(path.join(dir, `${region}-geometry.jsonl`));
const inBox = ([x, y]) => !boxArg || (x >= boxArg[0] && x <= boxArg[2] && y >= boxArg[1] && y <= boxArg[3]);
const walks = search.hikes
  .filter((h) => h.kind === "hike" && inBox(h.start))
  .map((h) => {
    const [offset, length] = h.detail;
    const points = [];
    for (const line of JSON.parse(geometry.toString("utf8", offset, offset + length)).lines) {
      const flat = decodePolyline(line).flat();
      const r = flat.length >= 4 ? resample(flat, 100) : flat;
      for (let i = 0; i < r.length; i += 2) points.push([r[i], r[i + 1]]);
    }
    return { id: h.id, parkId: h.parkId, points };
  });

// ---- the files in the tiles the walks cross --------------------------------------------------
const margin = 0.004;
const covers = (t, points) => points.some(([x, y]) => x >= t[0] - margin && x <= t[0] + t[2] + margin && y >= t[1] - margin && y <= t[1] + t[2] + margin);
const tiles = new Map();
for (const w of walks) for (const [x, y] of w.points) {
  for (const dx of [-margin, margin]) for (const dy of [-margin, margin]) {
    const i = Math.floor((x + dx) / TILE), j = Math.floor((y + dy) / TILE);
    const key = `${i}/${j}`;
    if (!tiles.has(key)) tiles.set(key, { tile: [i * TILE, j * TILE, TILE], points: [] });
    tiles.get(key).points.push([x, y]);
  }
}
const fromBay = ([x, y]) => haversine(x, y, BAY[0], BAY[1]);
const order = [...tiles.values()].sort((a, b) => fromBay(a.tile) - fromBay(b.tile));
console.log(`${walks.length} hikes, ${order.length} tiles of ${TILE} degrees`);

const files = new Map(); // title -> [lon, lat]
async function listTile(tile, points) {
  const [w, s, d] = tile;
  const file = path.join(cache, "tiles", `${w.toFixed(4)}_${s.toFixed(4)}_${d}.json`);
  let found;
  if (fs.existsSync(file)) found = JSON.parse(fs.readFileSync(file, "utf8"));
  else {
    const q = new URLSearchParams({ action: "query", format: "json", formatversion: "2", list: "geosearch", gsbbox: `${(s + d).toFixed(5)}|${w.toFixed(5)}|${s.toFixed(5)}|${(w + d).toFixed(5)}`, gsnamespace: "6", gslimit: "500" });
    const body = await (await fetchSlow(`${API}?${q}`)).json();
    if (body.error) throw new Error(`Commons: ${JSON.stringify(body.error)}`);
    found = body.query.geosearch.map((g) => [g.title, g.lon, g.lat]);
    fs.writeFileSync(file, JSON.stringify(found));
  }
  if (found.length >= 500 && d / 2 >= MIN_TILE) {
    for (const dx of [0, d / 2]) for (const dy of [0, d / 2]) {
      const sub = [w + dx, s + dy, d / 2];
      const near = points.filter((p) => covers(sub, [p]));
      if (near.length) await listTile(sub, near);
    }
    return;
  }
  for (const [title, lon, lat] of found) files.set(title, [lon, lat]);
}
for (const [i, t] of order.entries()) {
  await listTile(t.tile, t.points);
  if ((i + 1) % 25 === 0) console.log(`tiles ${i + 1}/${order.length}, ${files.size} files, ${requests} requests`);
}
console.log(`${files.size} geotagged files listed`);

// ---- which of them each hike and park might show ----------------------------------------------
const CELL = 0.004;
const grid = new Map();
const names = (name) => {
  const file = path.join(import.meta.dirname, "curated", name);
  return new Set(fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : []);
};
const blocked = names("photo-block.txt");
const checked = names("photo-checked.txt");
for (const [title, point] of files) {
  if (!titleAllows(title) || blocked.has(title.replace(/^File:/, ""))) continue;
  const key = `${Math.floor(point[0] / CELL)}/${Math.floor(point[1] / CELL)}`;
  if (!grid.has(key)) grid.set(key, []);
  grid.get(key).push({ title, point, series: title.replace(/[0-9]+/g, "") });
}
function near(points) {
  const found = new Map(); // title -> { f, m }
  for (const [x, y] of points) {
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      for (const f of grid.get(`${a}/${b}`) ?? []) {
        const m = haversine(x, y, f.point[0], f.point[1]);
        if (m <= NEAR_M && !(found.get(f.title)?.m <= m)) found.set(f.title, { f, m: Math.round(m) });
      }
    }
  }
  return [...found.values()];
}
// At most three of one numbered series, so one walk of one photographer does not fill the list.
function spread(list, n) {
  const series = new Map();
  return list.filter(({ f }) => {
    series.set(f.series, (series.get(f.series) ?? 0) + 1);
    return series.get(f.series) <= 3;
  }).slice(0, n);
}
const byWalk = new Map(walks.map((w) => [w.id, near(w.points)]));
const byPark = new Map();
const parkIds = new Set(walks.map((w) => w.parkId).filter(Boolean));
for (const p of parks) {
  if (!parkIds.has(p.id)) continue;
  const [w, s, e, n] = p.bbox;
  const inside = [];
  for (let i = Math.floor(w / CELL); i <= Math.floor(e / CELL); i++) for (let j = Math.floor(s / CELL); j <= Math.floor(n / CELL); j++) {
    for (const f of grid.get(`${i}/${j}`) ?? []) if (p.polys.some((rings) => inPolygon(f.point[0], f.point[1], rings))) inside.push({ f });
  }
  byPark.set(p.id, inside);
}
const wanted = new Set();
for (const list of byWalk.values()) for (const { f } of spread(list.sort((a, b) => titleScore(b.f.title) - titleScore(a.f.title) || a.m - b.m), ASK_HIKE)) wanted.add(f.title);
for (const list of byPark.values()) for (const { f } of spread(list.sort((a, b) => titleScore(b.f.title) - titleScore(a.f.title) || a.f.title.localeCompare(b.f.title)), ASK_PARK)) wanted.add(f.title);

// ---- ask about them, fifty a request ----------------------------------------------------------
const infoFile = path.join(cache, "info.jsonl");
const info = new Map(); // title -> raw page, trimmed
if (fs.existsSync(infoFile)) for (const line of fs.readFileSync(infoFile, "utf8").split("\n")) {
  if (!line) continue;
  try {
    const p = JSON.parse(line);
    info.set(p.title, p);
  } catch {
    /* a line cut off by a stopped run */
  }
}
const ask = [...wanted].filter((t) => !info.has(t)).sort((a, b) => fromBay(files.get(a)) - fromBay(files.get(b)));
console.log(`${wanted.size} files near a walk or in a park, ${ask.length} to ask about`);
const META = "LicenseShortName|LicenseUrl|Artist|Credit|Categories|ImageDescription|DateTimeOriginal";
for (let i = 0; i < ask.length; i += 50) {
  const batch = ask.slice(i, i + 50);
  const got = new Map();
  let more = {};
  do {
    const body = new URLSearchParams({ action: "query", format: "json", formatversion: "2", titles: batch.join("|"), prop: "imageinfo", iiprop: "url|extmetadata|mime|size", iiurlwidth: "960", iiextmetadatafilter: META, ...more });
    const answer = await (await fetchSlow(API, { method: "POST", body })).json();
    if (answer.error) throw new Error(`Commons: ${JSON.stringify(answer.error)}`);
    for (const p of answer.query?.pages ?? []) if (p.imageinfo) got.set(p.title, { title: p.title, imageinfo: p.imageinfo });
    more = answer.continue ?? null;
  } while (more);
  const lines = batch.map((title) => got.get(title) ?? { title });
  for (const p of lines) info.set(p.title, p);
  fs.appendFileSync(infoFile, `${lines.map((p) => JSON.stringify(p)).join("\n")}\n`);
  if ((i / 50 + 1) % 20 === 0) console.log(`asked ${i + 50}/${ask.length}, ${requests} requests`);
}

// ---- covers ----------------------------------------------------------------------------------
const judged = new Map();
const judgeTitle = (title) => {
  if (!judged.has(title)) judged.set(title, info.has(title) ? judge(info.get(title)) : null);
  return judged.get(title);
};
const images = new Map(); // title -> Buffer | null
// A JPEG's own size, from its frame header: Commons rounds a height its own way, one pixel off ours.
function jpegSize(file) {
  const b = fs.readFileSync(file);
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; ) {
    const m = b[i + 1];
    if (m === 0xff) i++; // padding
    else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    else i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error("no JPEG frame");
}
const thumbName = (title) => createHash("sha1").update(title).digest("hex");
async function thumb(title, photo) {
  const jpg = path.join(cache, "thumbs", `${thumbName(title)}.jpg`);
  if (!fs.existsSync(jpg)) {
    const res = await fetchSlow(photo.thumb.replace(/\/\d+px-/, "/500px-"));
    if (res.ok) fs.writeFileSync(jpg, Buffer.from(await res.arrayBuffer()));
  }
  return jpg;
}
async function coverImage(title, photo) {
  if (images.has(title)) return images.get(title);
  const name = thumbName(title);
  const webp = path.join(cache, "thumbs", `${name}-${COVER.w}x${COVER.h}q${COVER.q}.webp`);
  let out = null;
  if (!fs.existsSync(webp)) {
    const jpg = await thumb(title, photo);
    if (fs.existsSync(jpg)) {
      const part = `${webp}.part`;
      try {
        const [w, h] = jpegSize(jpg);
        const cw = Math.min(w, Math.round((h * COVER.w) / COVER.h));
        const ch = Math.min(h, Math.round((w * COVER.h) / COVER.w));
        execFileSync("cwebp", ["-quiet", "-q", String(COVER.q), "-m", "6", "-metadata", "none", "-crop", String((w - cw) >> 1), String((h - ch) >> 1), String(cw), String(ch), "-resize", String(COVER.w), String(COVER.h), jpg, "-o", part]);
        fs.renameSync(part, webp); // cwebp leaves an empty file behind when it fails
      } catch {
        fs.rmSync(part, { force: true });
        console.log(`could not encode ${title}`);
      }
    }
  }
  if (fs.existsSync(webp) && !grey(webp)) out = fs.readFileSync(webp);
  images.set(title, out);
  return out;
}
// Old scans and black and white prints: hardly any colour in them.
function grey(webp) {
  const ppm = execFileSync("dwebp", [webp, "-quiet", "-ppm", "-o", "-"], { maxBuffer: 1 << 24 });
  let sum = 0, n = 0;
  for (let i = ppm.length - COVER.w * COVER.h * 3; i < ppm.length; i += 3 * 7) {
    sum += Math.max(ppm[i], ppm[i + 1], ppm[i + 2]) - Math.min(ppm[i], ppm[i + 1], ppm[i + 2]);
    n++;
  }
  return sum / n < 10;
}

const chunks = [];
const placed = new Map(); // title -> [offset, length]
let size = 0;
// The best candidates, the first of them with a cover in the pack.
async function pick(candidates, n) {
  const ranked = candidates
    .map((c) => ({ ...c, photo: judgeTitle(c.title) }))
    .filter((c) => c.photo)
    .sort((a, b) => b.photo.score - (b.m ?? 0) / 100 - (a.photo.score - (a.m ?? 0) / 100) || a.title.localeCompare(b.title));
  const out = [];
  const series = new Set();
  const spots = [];
  for (const c of ranked) {
    if (out.length >= n) break;
    const s = `${c.photo.author}|${c.title.replace(/[0-9]+/g, "")}`;
    if (series.has(s)) continue;
    const at = files.get(c.title);
    if (spots.some((o) => o.author === c.photo.author && haversine(at[0], at[1], o.at[0], o.at[1]) < SAME_SPOT_M)) continue;
    // Only a review looks past what has been passed already.
    if (out.length && !review && !checked.has(c.photo.file)) continue;
    const { score, w, h, ...photo } = c.photo;
    if (c.m !== undefined) photo.distM = c.m;
    if (!out.length) {
      const image = await coverImage(c.title, c.photo);
      if (!image) continue;
      if (!placed.has(c.title)) {
        placed.set(c.title, [size, image.length]);
        chunks.push(image);
        size += image.length;
      }
      photo.cover = placed.get(c.title);
    }
    series.add(s);
    spots.push({ author: c.photo.author, at });
    out.push(photo);
  }
  return out;
}

const hikes = {};
const parkPhotos = {};
for (const [id, list] of byPark) {
  const best = await pick(list.map(({ f }) => ({ title: f.title })), PER_PARK);
  if (best.length) parkPhotos[id] = best;
}
for (const [i, w] of walks.entries()) {
  const best = await pick(byWalk.get(w.id).map(({ f, m }) => ({ title: f.title, m })), PER_HIKE);
  if (best.length) hikes[w.id] = best;
  if ((i + 1) % 500 === 0) console.log(`covers ${i + 1}/${walks.length}, ${placed.size} images, ${requests} requests`);
}

// Every picture shown has been looked at (check-covers.swift, then by eye): the covers, and the
// second and third pictures named in photo-checked.txt. The rest wait for a review.
const seen = new Set([...checked, ...[...placed.keys()].map((t) => t.replace(/^File:/, ""))]);
const waiting = new Map();
for (const byId of [hikes, parkPhotos]) for (const list of Object.values(byId)) for (const p of list) if (!seen.has(p.file)) waiting.set(p.file, p);
console.log(`${waiting.size} second and third pictures wait for a review`);
if (review) {
  let got = 0;
  for (const [file, p] of waiting) {
    await thumb(`File:${file}`, p);
    if (++got % 100 === 0) console.log(`thumbnails ${got}/${waiting.size}`);
  }
  fs.writeFileSync(path.join(cache, "review.txt"), [...waiting.keys()].map((f) => `${f}\n`).join(""));
  process.exit(0);
}
for (const byId of [hikes, parkPhotos]) for (const id of Object.keys(byId)) byId[id] = byId[id].filter((p) => p.cover || seen.has(p.file));

// ---- write, and list both files in the manifest so the app copies them ---------------------------
const write = (kind, name, data) => {
  fs.writeFileSync(path.join(dir, `${name}.tmp`), data);
  fs.renameSync(path.join(dir, `${name}.tmp`), path.join(dir, name));
  return { kind, name, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
};
const json = Buffer.from(JSON.stringify({ format: 1, region, built: new Date().toISOString(), source: "Wikimedia Commons", radiusM: NEAR_M, hikes, parks: parkPhotos }));
const entries = [write("photos", `${region}-photos.json`, json), write("covers", `${region}-covers.bin`, Buffer.concat(chunks))];
const manifestPath = path.join(dir, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.files = [...manifest.files.filter((f) => f.kind !== "photos" && f.kind !== "covers"), ...entries];
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

const own = walks.filter((w) => hikes[w.id]).length;
const elsewhere = walks.filter((w) => !hikes[w.id] && parkPhotos[w.parkId]).length;
const pc = (n) => `${n} (${Math.round((100 * n) / walks.length)}%)`;
console.log(`hikes with their own photo ${pc(own)}, a park photo only ${pc(elsewhere)}, none ${pc(walks.length - own - elsewhere)}; parks with a photo ${Object.keys(parkPhotos).length} of ${byPark.size}`);
console.log(`covers: ${placed.size} images, ${(size / 1e6).toFixed(2)} MB, ${Math.round(size / Math.max(1, placed.size))} bytes each; photos.json ${(json.length / 1e6).toFixed(2)} MB; ${requests} requests`);
