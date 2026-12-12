#!/usr/bin/env node
// Node checks for the pure parts of the share module (app/src/share/format.ts): track thinning,
// tile lists, the path rules the Worker enforces and hike.json. Node 22.18 or later runs the
// TypeScript directly (type stripping).
//
//   node apps/caltrails/recap/test/check-share.mjs
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("../..", import.meta.url));
const f = await import(join(APP, "app/src/share/format.ts"));
const { computeStats } = await import(join(APP, "app/src/shared/stats.ts"));

let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};

// A straight walk north with a hill in the middle, one fix every 2 s at 1.4 m/s.
const fixes = [];
for (let i = 0; i < 12000; i++) fixes.push({ t: 1_764_000_000_000 + i * 2000, lat: 37.8 + (i * 2.8) / 111_195, lon: -122.5, acc: 5 });
const terrain = (lat) => 100 + 400 * Math.exp(-(((lat - 37.95) / 0.03) ** 2));
const stats = computeStats(fixes, { terrainAt: (lat) => terrain(lat) });

// Thinning.
const thin = f.thinTrack(stats.series);
const highIdx = stats.series.reduce((b, p, i, a) => (p.e > a[b].e ? i : b), 0);
check(thin.length <= f.MAX_TRACK_POINTS && thin.length > 4900, "thinTrack keeps at most 5,000 points", `${stats.series.length} to ${thin.length}`);
check(thin[0] === stats.series[0] && thin[thin.length - 1] === stats.series[stats.series.length - 1], "thinTrack keeps the first and last point");
check(thin.includes(stats.series[highIdx]), "thinTrack keeps the high point");
const gaps = thin.slice(1).map((p, i) => p.d - thin[i].d);
// Even steps along the track, each landing on a recorded point: at most a step plus two fixes apart.
const rawGap = Math.max(...stats.series.slice(1).map((p, i) => p.d - stats.series[i].d));
const even = stats.distanceM / (f.MAX_TRACK_POINTS - 3);
check(Math.max(...gaps) <= even + 2 * rawGap, "thinTrack spreads points evenly by distance", `largest gap ${Math.max(...gaps).toFixed(1)} m, even step ${even.toFixed(1)} m, fixes ${rawGap.toFixed(1)} m apart`);
check(f.thinTrack(stats.series.slice(0, 300)).length === 300, "thinTrack keeps every point of a short track");

// Bounds and tiles.
const b = [-122.52, 37.83, -122.49, 37.86];
const g = f.growBounds(b, 2000);
const dy = (37.83 - g[1]) * 111_195;
check(Math.abs(dy - 2000) < 5, "growBounds grows by 2 km", `${dy.toFixed(1)} m south`);
const tiles = f.tilePaths(g);
const z14 = tiles.base.filter((p) => p.startsWith("base/14/")).length;
check(tiles.base.some((p) => p === "base/0/0/0.mvt") && tiles.terrain.every((p) => /^terrain\/(\d|1[0-2])\//.test(p)), "tiles run z0 to z14 for base, z0 to z12 for terrain", `${tiles.base.length} base, ${tiles.terrain.length} terrain, ${z14} at z14`);
check(tiles.base.every((p) => f.fileRule(p)?.kind === "base") && tiles.terrain.every((p) => f.fileRule(p)?.kind === "terrain"), "every listed tile passes the Worker's path rule");

// The tile plan (review finding 2): the whole box for a small hike, the corridor within 2 km of
// a long track, refused past the hard cap.
const lineBetween = (from, to, km) => Array.from({ length: km * 10 + 1 }, (_, i) => ({ lon: from[0] + ((to[0] - from[0]) * i) / (km * 10), lat: from[1] + ((to[1] - from[1]) * i) / (km * 10) }));
const boxOf = (l) => [Math.min(...l.map((q) => q.lon)), Math.min(...l.map((q) => q.lat)), Math.max(...l.map((q) => q.lon)), Math.max(...l.map((q) => q.lat))];
const loop = Array.from({ length: 400 }, (_, i) => ({ lon: -122.505 + 0.012 * Math.cos((i / 400) * 2 * Math.PI), lat: 37.845 + 0.01 * Math.sin((i / 400) * 2 * Math.PI) }));
const small = f.planTiles(loop, boxOf(loop));
check(small.area === "box" && small.base.length + small.terrain.length <= f.TILE_BOX_MAX, "a 7 km loop carries its whole box", `${small.base.length} + ${small.terrain.length} tiles`);
const p2p = lineBetween([-122.5, 37.7], [-122.02, 38.08], 60);
const boxCount = Object.values(f.tilePaths(f.growBounds(boxOf(p2p), 2000))).flat().length;
const plan = f.planTiles(p2p, boxOf(p2p));
const total = plan.base.length + plan.terrain.length;
check(plan.area === "corridor" && total <= f.TILE_HARD_MAX && total < boxCount / 2, "a 60 km point-to-point carries the 2 km corridor", `${plan.base.length} base + ${plan.terrain.length} terrain = ${total} tiles, the box would need ${boxCount}`);
// Every point 1.9 km off the track, either side, sits in a carried z14 and z12 tile.
const z14set = new Set(plan.base.filter((q) => q.startsWith("base/14/")));
const z12set = new Set(plan.terrain.filter((q) => q.startsWith("terrain/12/")));
const tileOf = (lon, lat, z) => {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
};
let uncovered = 0;
const kx = Math.cos((37.9 * Math.PI) / 180) * 111_195;
const [perpX, perpY] = [(38.08 - 37.7) * 111_195, -(-122.02 + 122.5) * kx]; // perpendicular to the line, in metres
const perpLen = Math.hypot(perpX, perpY);
for (const q of p2p.filter((_, i) => i % 5 === 0))
  for (const side of [-1, 1]) {
    const lon = q.lon + (side * 1900 * perpX) / perpLen / kx;
    const lat = q.lat + (side * 1900 * perpY) / perpLen / 111_195;
    const [x14, y14] = tileOf(lon, lat, 14);
    const [x12, y12] = tileOf(lon, lat, 12);
    if (!z14set.has(`base/14/${x14}/${y14}.mvt`) || !z12set.has(`terrain/12/${x12}/${y12}.webp`)) uncovered++;
  }
check(uncovered === 0, "the corridor covers every point 1.9 km off the track", `${uncovered} points outside`);
let refused = null;
try {
  const far = lineBetween([-122.5, 37.7], [-119.6, 39.9], 350);
  f.planTiles(far, boxOf(far));
} catch (err) {
  refused = err;
}
check(refused instanceof f.TooLargeError && refused.tiles > f.TILE_HARD_MAX && /too much ground/.test(refused.message), `a 350 km track is refused past ${f.TILE_HARD_MAX} tiles`, refused ? `${refused.tiles} tiles: "${refused.message}"` : "not refused");

// Path rules (the Worker's 400s).
const ok = ["hike.json", "og.png", "done", "photos/1.jpg", "photos/40.jpg", "base/0/0/0.mvt", "base/14/16383/16383.mvt", "terrain/12/4095/0.webp"];
const bad = ["photos/0.jpg", "photos/41.jpg", "photos/01.jpg", "base/15/0/0.mvt", "base/14/16384/0.mvt", "base/01/0/0.mvt", "terrain/13/0/0.webp", "base/1/0/0.webp", "../hike.json", "hike.json/", "r/x/done", "HIKE.json"];
check(ok.every((p) => f.fileRule(p)) && bad.every((p) => !f.fileRule(p)), "fileRule accepts the format's paths and nothing else", bad.filter((p) => f.fileRule(p)).join(", "));
check(f.ID_RE.test(f.newRecapId()) && f.newRecapId() !== f.newRecapId(), "newRecapId is 32 lower-case hex, fresh each time");
check(f.recapUrl("https://x.example/", "a".repeat(32)) === `https://x.example/r/${"a".repeat(32)}/`, "recapUrl joins without a double slash");

// hike.json.
const t = (i) => fixes[i].t;
const h = f.buildHikeJson({
  id: "f".repeat(32),
  sharedAt: 1,
  title: "Test",
  activity: "hike",
  timeZone: "America/Los_Angeles",
  units: "imperial",
  match: null,
  stats,
  photos: [{ name: "Photo 1", t: t(3000), lat: fixes[3000].lat, lon: fixes[3000].lon, w: 1600, h: 1200 }],
  waypoints: [{ name: "Waypoint 1", t: t(6000), lat: fixes[6000].lat, lon: fixes[6000].lon }],
  tiles: { base: 1, terrain: 2, area: "box" },
});
const json = JSON.stringify(h);
check(h.track.length <= 5000 && h.track[0][3] === 0 && h.track.every((r) => r.length === 5), "track rows are [lon, lat, e, s, d], s from startedAt", `${h.track.length} rows`);
check(h.photos[0].file === "photos/1.jpg" && Math.abs(h.photos[0].d - stats.series[3000].d) < 1 && h.photos[0].t === 6000, "photo d is the track's distance at its time, t in seconds", `d ${h.photos[0].d}, t ${h.photos[0].t}`);
check(h.stats.distanceM === stats.distanceM && h.stats.climbM === stats.climbM && h.splits.mi.length === stats.splits.mi.length, "stats and splits are the phone's own numbers");
check(new Blob([json]).size < f.LIMITS.hike, "hike.json for a 33 km track stays under 2 MB", `${(json.length / 1024).toFixed(0)} KB`);
check(!/hikeId|\/storage\/|device/.test(json), "hike.json holds no track id, path or device");

console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
