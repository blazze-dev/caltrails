// Trail photos from Wikimedia Commons, for one built region.
//
//   node pipeline/build-photos.mjs marin
//
// Reads out/<region>/<region>-hikes.json, asks Commons for geotagged files near each
// hike's parking, trailhead, start, centre and named attractions, keeps openly licensed
// photos (CC0, public domain, CC BY, CC BY-SA), and writes out/<region>/<region>-photos.json:
// { region, built, source, hikes: { <hikeId>: [ { file, thumb, page, author, license, licenseUrl, distM } ] } }.
// Each photo must be shown with its author and license. Responses are cached per point
// in out/<region>/.photos-cache so a rerun only asks for points it has not seen.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const region = process.argv[2] || "marin";
const dir = path.join(import.meta.dirname, "out", region);
const cacheDir = path.join(dir, ".photos-cache");
const RADIUS_M = 300;
const PER_HIKE = 3;
const API = "https://commons.wikimedia.org/w/api.php";
const UA = "CalTrails-pipeline/0.1 (trail photo lookup)";
const OK_LICENSE = /^(cc0|pd|public domain|cc by(-sa)? [\d.]+)/i;
const NOT_PHOTO = /\b(map|karte|carte|diagram|logo|sign ?board|plan|chart|svg)\b/i;

const pack = JSON.parse(fs.readFileSync(path.join(dir, `${region}-hikes.json`), "utf8"));
fs.mkdirSync(cacheDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (s) => (s ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
const metres = ([lon1, lat1], [lon2, lat2]) => {
  const r = Math.PI / 180, x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r), y = (lat2 - lat1) * r;
  return Math.round(Math.hypot(x, y) * 6371000);
};

async function near([lon, lat]) {
  const key = `${lat.toFixed(4)}_${lon.toFixed(4)}`;
  const file = path.join(cacheDir, `${key}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  const q = new URLSearchParams({
    action: "query", format: "json", formatversion: "2",
    generator: "geosearch", ggscoord: `${lat}|${lon}`, ggsradius: String(RADIUS_M), ggsnamespace: "6", ggslimit: "30",
    prop: "imageinfo|coordinates", iiprop: "url|extmetadata|mime|size", iiurlwidth: "1200",
  });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}?${q}`, { headers: { "User-Agent": UA } });
    if (res.ok) {
      const body = await res.json();
      const pages = body.query?.pages ?? [];
      fs.writeFileSync(file, JSON.stringify(pages));
      await sleep(1000);
      return pages;
    }
    if (attempt >= 6) throw new Error(`Commons answered ${res.status} for ${key}`);
    await sleep(1000 * (Number(res.headers.get("retry-after")) || 15 * (attempt + 1)));
  }
}

function photo(p) {
  const ii = p.imageinfo?.[0];
  if (!ii || ii.mime !== "image/jpeg" || ii.width < 800) return null;
  if (NOT_PHOTO.test(p.title)) return null;
  const m = ii.extmetadata ?? {};
  const license = strip(m.LicenseShortName?.value);
  if (!OK_LICENSE.test(license)) return null;
  const c = p.coordinates?.[0];
  return {
    file: p.title.replace(/^File:/, ""),
    thumb: ii.thumburl ?? ii.url,
    page: ii.descriptionurl,
    author: strip(m.Artist?.value) || "Unknown author",
    license,
    licenseUrl: m.LicenseUrl?.value ?? null,
    point: c ? [c.lon, c.lat] : null,
  };
}

const out = {};
let withPhotos = 0;
for (const [i, h] of pack.hikes.entries()) {
  const points = [h.parking?.point, h.trailhead?.point, h.start, h.centre, ...h.attractions.map((a) => a.point)].filter(Boolean);
  const seen = new Map();
  for (const pt of points) {
    for (const p of await near(pt)) {
      const ph = photo(p);
      if (!ph || seen.has(ph.file)) continue;
      ph.distM = ph.point ? Math.min(...points.map((q) => metres(q, ph.point))) : RADIUS_M;
      seen.set(ph.file, ph);
    }
  }
  const best = [...seen.values()].sort((a, b) => a.distM - b.distM).slice(0, PER_HIKE).map(({ point, ...rest }) => rest);
  if (best.length) { out[h.id] = best; withPhotos++; }
  if ((i + 1) % 50 === 0) console.log(`${i + 1}/${pack.hikes.length} hikes, ${withPhotos} with photos`);
}

const name = `${region}-photos.json`;
const text = JSON.stringify({ region, built: new Date().toISOString(), source: "Wikimedia Commons", radiusM: RADIUS_M, hikes: out });
fs.writeFileSync(path.join(dir, name), text);

// List the file in the pack manifest as kind "photos", so the app copies it with the rest.
// The file holds only links and credits; the images load from Commons when the phone is online.
const manifestPath = path.join(dir, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const entry = { kind: "photos", name, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };
manifest.files = [...manifest.files.filter((f) => f.kind !== "photos"), entry];
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`${withPhotos} of ${pack.hikes.length} hikes have at least one photo (${Math.round((100 * withPhotos) / pack.hikes.length)}%).`);
