// Test data for the You tab's headless gate and matcher check. Nothing here is committed output:
// it is made fresh on each run from files already on this Mac.
//
// - Hike lines: a few Marin hikes from the pipeline's own index (pipeline/out/norcal/
//   norcal-hikes.json), written as a search file and a byte-indexed geometry file in the shape
//   pipeline/FORMAT.md gives for job 2.7, so the app's real reader reads them.
// - Tracks: walks along those lines with GPS noise, stops, barometer readings from the terrain
//   pack, written in the recorder's own line format. Plus the owner's track 20261128-120158 when
//   it has been pulled into native/tracks/ (read only; never copied into git).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("../../../../", import.meta.url));
export const OWNER_TRACK = join(APP, "native/tracks/20261128-120158.jsonl");

const PICK = [
  { id: "w12172874", park: "Golden Gate National Recreation Area" }, // Tennessee Valley Trail
  { id: "r19110403", park: "Mount Tamalpais State Park" }, // Dipsea Trail (route)
  { id: "w125871919", park: "Mount Tamalpais State Park" }, // Dipsea Trail (a piece of it)
  { id: "r19109035", park: "Mount Tamalpais State Park" }, // Matt Davis Trail
  { id: "r19110405", park: "Mount Tamalpais State Park" }, // Steep Ravine Trail
];

export function decode(s) {
  const out = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let b;
    do {
      b = s.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < s.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}

const R = 6371008.8;
const RAD = Math.PI / 180;
const hav = (a, b) => {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** The search and geometry files, FORMAT.md shape, with byte offsets that count UTF-8 bytes. */
export function hikeFiles() {
  const index = JSON.parse(readFileSync(join(APP, "pipeline/out/norcal/norcal-hikes.json"), "utf8"));
  const byId = new Map(index.hikes.map((h) => [h.id, h]));
  const lines = [];
  const hikes = [];
  let offset = 0;
  for (const { id, park } of PICK) {
    const h = byId.get(id);
    if (!h) throw new Error(`hike ${id} is not in norcal-hikes.json`);
    const rec = JSON.stringify({ format: 1, id: h.id, lines: h.geometry, profile: null, highM: h.highM, lowM: h.lowM, description: null, descriptionSource: null, agencyUrl: null, agencyKm: null, distanceBasis: null, attractions: [], ways: h.ways });
    const bytes = Buffer.byteLength(rec);
    hikes.push({
      id: h.id, name: h.name, kind: "hike", source: h.source, curated: false, parkId: null, park, agency: null,
      start: h.centre, centre: h.centre, bbox: h.bounds, km: h.distanceKm, climbM: h.climbM, timeH: null, difficulty: h.difficulty ?? null,
      shape: h.shape, attractions: [], dogs: null, wheelchair: null, pavedShare: null, trailhead: null, parking: null, detail: [offset, bytes],
    });
    lines.push(rec);
    offset += bytes + 1;
  }
  // A record with a multi-byte name, so offsets that counted characters would break the reader.
  const extra = { format: 1, id: "t-test", lines: ["_p~iF~ps|U_ulLnnqC"], profile: null, highM: null, lowM: null, description: "Año Nuevo test line", descriptionSource: null, agencyUrl: null, agencyKm: null, distanceBasis: null, attractions: [], ways: [] };
  const extraText = JSON.stringify(extra);
  hikes.unshift({ id: "t-test", name: "Año Nuevo test line", kind: "long-trail", source: "trail", curated: false, parkId: null, park: null, agency: null, start: [-120.2, 38.5], centre: [-120.95, 40.0], bbox: [-126.5, 38.5, -120.2, 43.3], km: 900, climbM: null, timeH: null, difficulty: null, shape: "point-to-point", attractions: [], dogs: null, wheelchair: null, pavedShare: null, trailhead: null, parking: null, detail: [offset, Buffer.byteLength(extraText)] });
  lines.push(extraText);
  const search = { format: 1, region: "test", built: new Date().toISOString(), count: hikes.length, parks: [], hikes };
  return { search: JSON.stringify(search), geometry: lines.join("\n") + "\n", byId, decode };
}

/** Seeded noise, so every run draws the same tracks. */
function rng(seed) {
  let s = seed >>> 0;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  return { u, g: () => Math.sqrt(-2 * Math.log(u() || 1e-9)) * Math.cos(2 * Math.PI * u()) };
}

/**
 * A walk along `coords` ([lon, lat]) at about 1.2 m/s, a fix every 2 s, with GPS noise, a stop
 * of `stopS` at the far end, and pressure from the terrain heights `elevAt` (metres).
 */
export function walk(coords, startMs, { outAndBack = false, stopS = 180, seed = 1, elevAt }) {
  const path = outAndBack ? [...coords, ...coords.slice(0, -1).reverse()] : coords;
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + hav(path[i - 1], path[i]));
  const total = cum[cum.length - 1];
  const turnAt = outAndBack ? cum[coords.length - 1] : total;
  const r = rng(seed);
  const lines = [];
  let d = 0;
  let t = startMs;
  let seg = 1;
  let stopped = 0;
  const weather = r.g() * 0.4;
  // GPS error drifts slowly rather than jumping fix to fix: an AR(1) walk of about 3 m.
  let ex = 0;
  let ey = 0;
  const alpha = 0.98;
  const kick = Math.sqrt(1 - alpha * alpha) * 3;
  while (d <= total) {
    while (seg < path.length - 1 && cum[seg] < d) seg++;
    const a = path[seg - 1];
    const b = path[seg];
    const f = cum[seg] > cum[seg - 1] ? (d - cum[seg - 1]) / (cum[seg] - cum[seg - 1]) : 0;
    const lon = a[0] + f * (b[0] - a[0]);
    const lat = a[1] + f * (b[1] - a[1]);
    const acc = 3.5 + Math.abs(r.g()) * 3;
    ex = alpha * ex + kick * r.g();
    ey = alpha * ey + kick * r.g();
    const nLat = ey / 111_320;
    const nLon = ex / (111_320 * Math.cos(lat * RAD));
    const h = elevAt(lon, lat) ?? 100;
    const hPa = 1013.25 * Math.pow(1 - (h + 2) / 44330.77, 1 / 0.190263) + weather + r.g() * 0.04 + ((t - startMs) / 3.6e6) * 0.25;
    lines.push(
      JSON.stringify({ t, lat: +(lat + nLat).toFixed(7), lon: +(lon + nLon).toFixed(7), alt: +(h - 32 + r.g() * 6).toFixed(1), acc: +acc.toFixed(1), spd: 1.2, brg: null, hPa: +hPa.toFixed(2) }),
    );
    t += 2000;
    if (Math.abs(d - turnAt) < 2 && stopped < stopS) {
      stopped += 2;
      continue;
    }
    d += 2.2 + r.u() * 0.6; // about 1.3 m/s
  }
  return { text: lines.join("\n") + "\n", fixes: lines.length, start: startMs, stop: t - 2000 };
}

/** Writes search.json, geometry.jsonl and tracks.json into `dir`; returns what it wrote. */
export async function makeFixtures(dir, terrain) {
  mkdirSync(dir, { recursive: true });
  const files = hikeFiles();
  writeFileSync(join(dir, "search.json"), files.search);
  writeFileSync(join(dir, "geometry.jsonl"), files.geometry);

  const lineOf = (id) => files.byId.get(id).geometry.flatMap(decode);
  const allCoords = PICK.flatMap((p) => lineOf(p.id));
  await terrain.loadAll(new Set(allCoords.map(([lon, lat]) => terrain.tileOf(lon, lat))));
  const elevAt = (lon, lat) => terrain.sampleLoaded(lon, lat);
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 12).getTime();

  const tracks = [];
  const add = (hikeId, summary, w) =>
    tracks.push({ summary: { hikeId, source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, startedAt: w.start - 1300, stoppedAt: w.stop + 900, fixes: w.fixes, bytes: Buffer.byteLength(w.text), recording: false, intervalMs: 2000, barometer: "ICP20100 Pressure Sensor", ...summary }, text: w.text });
  add("20261126-091012", {}, walk(lineOf("w12172874"), at(2026, 11, 26, 9, 10), { outAndBack: true, seed: 3, elevAt }));
  add("20261108-075530", { title: "Dipsea to Stinson Beach", notes: "Fog until the top of Cardiac, then clear all the way down." }, walk(lineOf("r19110403"), at(2026, 11, 8, 7, 55), { seed: 5, elevAt }));
  const matt = walk(lineOf("r19110405"), at(2026, 10, 12, 8, 30), { seed: 9, elevAt });
  add("i20261012-083012", { source: "import", title: "Steep Ravine Trail", importFile: "Steep Ravine Trail.gpx", importFormat: "gpx", barometer: null }, {
    ...matt,
    // An import carries no accuracy or pressure (GPX has neither).
    text: matt.text.trim().split("\n").map((l) => { const f = JSON.parse(l); return JSON.stringify({ t: f.t, lat: f.lat, lon: f.lon, alt: f.alt, acc: null, spd: null, brg: null, hPa: null }); }).join("\n") + "\n",
  });
  if (existsSync(OWNER_TRACK)) {
    const text = readFileSync(OWNER_TRACK, "utf8");
    const meta = JSON.parse(readFileSync(OWNER_TRACK.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    tracks.push({ summary: { ...meta, hikeId: "20261128-120158", source: "recorded", title: null, notes: null, trimStart: null, trimEnd: null, bytes: Buffer.byteLength(text), recording: false }, text });
  }
  tracks.sort((a, b) => b.summary.startedAt - a.summary.startedAt);
  writeFileSync(join(dir, "tracks.json"), JSON.stringify({ tracks }));
  return { tracks, files };
}
