#!/usr/bin/env node
// Unit checks for Phase 4's milestones (app/src/you/milestones.ts) and park stamps
// (app/src/you/stamps.ts), in Node, plus the stamp lookup on the pack's real park file: the
// Gerbode Valley loop, and 50 curated hikes timed.
//
//   node apps/caltrails/app/src/you/test/check-milestones.mjs [--parks <norcal-parks.json>]
//
// Node 22.18 or later runs the TypeScript modules directly (type stripping); a resolve hook below
// adds the ".ts" the app's own imports leave out. Exit code 1 when any check fails.
import { existsSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode } from "./fixtures.mjs";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (err) {
    if (!/^\\.\\.?\\//.test(spec) || /\\.[cm]?[jt]s$/.test(spec)) throw err;
    try { return await next(spec + ".ts", ctx); } catch { return next(spec + "/index.ts", ctx); }
  }
}`),
);

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "../../../..");
const args = process.argv.slice(2);
const PARKS = args.includes("--parks") ? args[args.indexOf("--parks") + 1] : join(APP, "pipeline/out/norcal/norcal-parks.json");
const { milestones, thresholds, inMetres, earnedAnything, EVEREST } = await import(join(HERE, "../milestones.ts"));
const { ParkIndex, collectStamps, stampSvg, outlinePath, MIN_METRES_INSIDE } = await import(join(HERE, "../stamps.ts"));
const { M_PER_MI, M_PER_FT } = await import(join(HERE, "../../shared/units.ts"));

let passed = 0;
let failed = 0;
const check = (ok, label, detail = "") => {
  ok ? passed++ : failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};
const day = (d) => Date.UTC(2026, 0, d, 16);
const hike = (id, d, o = {}) => ({ hikeId: id, startedAt: day(d), distanceM: 0, climbM: 0, highPointM: null, parks: [], ...o });

// ---- milestones -------------------------------------------------------------------------------
{
  check(JSON.stringify(thresholds("hikes", "imperial")) === "[1,5,10,25,50,100,250]", "hike counts 1, 5, 10, 25, 50, 100, 250");
  check(JSON.stringify(thresholds("distance", "metric")) === "[10,50,100,250,500,1000]", "distance 10 to 1,000 in the unit on screen");
  check(JSON.stringify(thresholds("climb", "imperial")) === "[1000,5000,10000,29032]" && JSON.stringify(thresholds("climb", "metric")) === "[1000,5000,8849,20000]", "climb steps end at Everest in feet, one past it in metres");
  check(EVEREST.imperial === 29032 && EVEREST.metric === 8849, "Everest is 29,032 ft and 8,849 m");
  check(JSON.stringify(thresholds("parks", "imperial")) === "[1,5,10,25]", "park stamps 1, 5, 10, 25");
  check(inMetres("distance", 10, "imperial") === 10 * M_PER_MI && inMetres("climb", 1000, "imperial") === 1000 * M_PER_FT && inMetres("climb", 1000, "metric") === 1000, "thresholds convert through units.ts");

  // Twelve one-mile hikes, given out of order.
  const twelve = Array.from({ length: 12 }, (_, i) => hike(`h${String(i + 1).padStart(2, "0")}`, i + 1, { distanceM: M_PER_MI, climbM: 100 }));
  const shuffled = [...twelve].reverse();
  const m = milestones(shuffled, "imperial");
  const crossed = (s) => m.series[s].earned.map((c) => `${c.n}@${c.hikeId}`).join(",");
  check(crossed("hikes") === "1@h01,5@h05,10@h10", "hike counts crossed by the 1st, 5th and 10th hike, whatever the input order", crossed("hikes"));
  check(crossed("distance") === "10@h10", "10 mi crossed by the hike that reached it", crossed("distance"));
  check(m.series.hikes.next.n === 25 && m.series.distance.next.n === 50 && m.series.hikes.value === 12, "next: 25 hikes and 50 mi", JSON.stringify({ hikes: m.series.hikes.next, distance: m.series.distance.next }));
  check(Math.abs(m.series.distance.value - 12 * M_PER_MI) < 1e-6, "distance adds up every hike", m.series.distance.value.toFixed(1));
  check(crossed("climb") === "1000@h04", "1,000 ft crossed on the 4th hike of 100 m (1,312 ft)", crossed("climb"));
  const mk = milestones(twelve, "metric");
  check(mk.series.distance.earned.map((c) => c.hikeId).join() === "h07", "10 km crossed on the 7th mile in metric", mk.series.distance.earned.map((c) => c.hikeId).join());
  check(mk.series.climb.earned.map((c) => `${c.n}@${c.hikeId}`).join() === "1000@h10", "1,000 m crossed on the 10th hike in metric");

  // One big first hike crosses several thresholds at once; nothing to beat, so no record.
  const big = milestones([hike("a", 1, { distanceM: 60 * M_PER_MI, climbM: 9000, highPointM: 2000 })], "imperial");
  const e = big.earned.get("a");
  check(e.milestones.map((c) => `${c.series}:${c.n}`).join() === "hikes:1,distance:10,distance:50,climb:1000,climb:5000,climb:10000,climb:29032", "one hike can cross several thresholds", e.milestones.map((c) => `${c.series}:${c.n}`).join());
  check(e.records.length === 0 && big.records.length === 3, "the first hike holds every record but set none (no earlier hike)");

  // Records: beaten only by more, ties do not count; high point skips hikes without one.
  const r = milestones(
    [
      hike("r1", 1, { distanceM: 5000, climbM: 310 }),
      hike("r2", 2, { distanceM: 5000, climbM: 200, highPointM: 400 }),
      hike("r3", 3, { distanceM: 8000, climbM: 250, highPointM: 380 }),
      hike("r4", 4, { distanceM: 1000, climbM: 500, highPointM: 900 }),
    ],
    "imperial",
  );
  const recs = (id) => r.earned.get(id).records.map((x) => `${x.kind}>${x.before.hikeId}`).join();
  check(recs("r2") === "", "a tie is not a record, and the first high point has no earlier one to beat", recs("r2"));
  check(recs("r3") === "distance>r1", "a longer hike sets the distance record, naming the one it beat", recs("r3"));
  check(recs("r4") === "climb>r1,high>r2", "most climb and highest point set by the same hike", recs("r4"));
  check(r.records.map((x) => `${x.kind}:${x.hikeId}`).join() === "distance:r3,climb:r4,high:r4", "record holders now", r.records.map((x) => `${x.kind}:${x.hikeId}`).join());
  check(!earnedAnything(r.earned.get("r2")) && earnedAnything(r.earned.get("r3")), "a hike that earned nothing says so");

  // Park stamps: distinct parks; the first visit earns the stamp, a return earns nothing.
  const p = milestones([hike("p1", 1, { parks: ["x", "y"] }), hike("p2", 2, { parks: ["x"] }), hike("p3", 3, { parks: ["z", "y", "w", "v"] })], "imperial");
  check(p.earned.get("p1").stamps.join() === "x,y" && p.earned.get("p2").stamps.length === 0 && p.earned.get("p3").stamps.join() === "z,w,v", "a stamp is earned on the first visit only");
  check(p.series.parks.earned.map((c) => `${c.n}@${c.hikeId}`).join() === "1@p1,5@p3" && p.series.parks.value === 5, "park stamp milestones count distinct parks", p.series.parks.earned.map((c) => `${c.n}@${c.hikeId}`).join());

  // A hike without facts yet counts as a hike and nothing more; everything earned leaves no next.
  const many = Array.from({ length: 260 }, (_, i) => hike(`m${i}`, i + 1, { distanceM: 4 * M_PER_MI, climbM: 40 }));
  const mm = milestones([...many, hike("nofacts", 400)], "imperial");
  check(mm.series.hikes.next === null && mm.series.hikes.value === 261 && mm.series.hikes.earned.length === 7, "250 hikes earned leaves no next hike count");
  check(mm.series.distance.next === null && mm.series.distance.earned.at(-1).n === 1000, "1,000 mi earned leaves no next distance");
  check(mm.earned.get("nofacts").milestones.length === 0, "a hike without facts earns nothing but still counts");
}

// ---- stamps on fixture outlines -----------------------------------------------------------------
{
  // Park A: a 0.01 degree square with a hole in the middle; park B far away.
  const sq = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  const file = {
    format: 1,
    region: "test",
    built: "2026-11-29T00:00:00Z",
    parks: [
      { id: "p-a", name: "Park A", agency: "Agency A", bbox: [-122, 37, -121.99, 37.01], polys: [[sq(-122, 37, -121.99, 37.01), sq(-121.996, 37.004, -121.994, 37.006)]] },
      { id: "p-b", name: "Park B", agency: null, bbox: [-120, 38, -119.99, 38.01], polys: [[sq(-120, 38, -119.99, 38.01)]] },
      { id: "p-c", name: "Park C <&>", agency: "C", bbox: [-122.02, 36.98, -121.998, 37.0095], polys: [[sq(-122.02, 36.98, -122.019, 36.981)], [sq(-121.999, 37.009, -121.998, 37.0095)]] },
    ],
  };
  const idx = new ParkIndex(file);
  check(idx.size === 3 && idx.sig === "test:2026-11-29T00:00:00Z:3", "index reads the file and signs it", idx.sig);
  const ids = (pts) => idx.stampsFor(pts).map((h) => h.id).join();
  check(ids([[-121.995, 37.0015], [-121.995, 37.0016], [-121.995, 37.0017]]) === "p-a", "3 good fixes inside stamp a park");
  check(ids([[-122.0005, 37.0015], [-121.9995, 37.0015], [-121.9994, 37.0015], [-122.001, 37.0015]]) === "", "2 fixes inside, about 100 m in from the edge and out again, do not");
  check(ids([[-121.995, 37.0015], [-121.995, 37.0016], [-121.98, 37.0016]]) === "p-a", "a long step out of the park counts up to the outline (2 fixes, 455 m inside)");
  check(ids([[-121.995, 37.005], [-121.9951, 37.005], [-121.9952, 37.005]]) === "", "fixes in a hole are outside");
  check(ids([[-121.9999, 37.0002], [-121.9999, 37.0022]]) === "p-a", `${MIN_METRES_INSIDE} m inside with only 2 fixes stamps a park (222 m)`);
  check(ids([[-121.9999, 37.0002], [-121.9999, 37.0016]]) === "", "155 m with 2 fixes does not");
  check(ids([[-121.9985, 37.0092], [-121.9984, 37.0092], [-121.9983, 37.0092]]).split(",").sort().join() === "p-a,p-c", "a park in several pieces stamps from any piece, beside another park");
  check(ids([[-118, 36], [-118, 36.001], [-118, 36.002]]) === "", "a track nowhere near a park stamps nothing");

  const stamps = collectStamps([
    { hikeId: "h2", startedAt: day(5), parks: [{ id: "p-a", name: "Park A", agency: "Agency A" }] },
    { hikeId: "h1", startedAt: day(1), parks: [{ id: "p-a", name: "Park A", agency: "Agency A" }] },
    { hikeId: "h3", startedAt: day(9), parks: [{ id: "p-b", name: "Park B", agency: null }] },
  ]);
  check(stamps.map((s) => `${s.id}:${s.visits}:${s.hikes.join("+")}`).join() === "p-b:1:h3,p-a:2:h1+h2" && stamps[1].firstVisit === day(1), "stamps: newest first visit first, visits and hikes in order");
  const svg = stampSvg({ id: "p-c", park: idx.get("p-c"), size: 64, label: 'Park C <&> "stamp"' });
  const ring = /stroke-dasharray="([\d. ]+)"/.exec(svg)[1].split(" ").map(Number);
  check(Math.abs(ring.reduce((a, b) => a + b, 0) - 2 * Math.PI * 46) < 0.2 && stampSvg({ id: "p-c", park: idx.get("p-c"), size: 64 }).match(/stroke-dasharray="[^"]+"/)[0] === `stroke-dasharray="${ring.join(" ")}"`, "the heavy ring breaks in the same places for a park every time, and goes all the way round");
  check(/^<svg[^>]+viewBox="0 0 100 100"/.test(svg) && svg.includes("&lt;&amp;&gt; &quot;stamp&quot;") && /<path d="M[\d. ]+L/.test(svg), "stampSvg draws the outline and escapes its label");
  check(stampSvg({ id: "x", size: 48, empty: true }).includes('stroke-dasharray="7 6"') && stampSvg({ id: "x", size: 48 }).includes("M25 65"), "an empty stamp is a dashed ring; one without an outline gets the peaks");
  const d = outlinePath(idx.get("p-a"), 50, 50, 29);
  const nums = d.match(/-?[\d.]+/g).map(Number);
  check(nums.every((v) => v >= 50 - 29 - 0.1 && v <= 50 + 29 + 0.1), "the outline stays inside its circle");
}

// ---- the real park file -----------------------------------------------------------------------
if (!existsSync(PARKS)) {
  check(false, "the pack's park file is there", `${PARKS} is missing`);
} else {
  const t0 = performance.now();
  const text = readFileSync(PARKS, "utf8");
  const idx = ParkIndex.parse(text);
  const parseMs = performance.now() - t0;
  console.log(`note  ${PARKS}: ${idx.size} parks, ${(text.length / 1e6).toFixed(1)} MB, read and indexed in ${parseMs.toFixed(0)} ms (${idx.sig})`);

  const search = JSON.parse(readFileSync(join(APP, "pipeline/out/norcal/norcal-search.json"), "utf8"));
  const geometry = readFileSync(join(APP, "pipeline/out/norcal/norcal-geometry.jsonl"));
  const lineOf = (h) => JSON.parse(geometry.subarray(h.detail[0], h.detail[0] + h.detail[1]).toString("utf8")).lines.flatMap(decode);
  const searchIds = new Set(search.parks.map((p) => p.id));
  const missing = [...searchIds].filter((id) => !idx.get(id));
  check(missing.length === 0 || missing.length < searchIds.size * 0.05, "park ids match norcal-search.json parks[].id", `${searchIds.size - missing.length} of ${searchIds.size} have an outline${missing.length ? `; none for ${missing.slice(0, 3).join(", ")}` : ""}`);

  // Points every 4 m along a line, like good fixes on a walk.
  const R = 6371008.8;
  const RAD = Math.PI / 180;
  const walkPoints = (line) => {
    const out = [line[0]];
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const m = 2 * R * Math.asin(Math.sqrt(Math.sin(((b[1] - a[1]) * RAD) / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(((b[0] - a[0]) * RAD) / 2) ** 2));
      const n = Math.max(1, Math.round(m / 4));
      for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    return out;
  };

  const gerbode = search.hikes.find((h) => h.id === "c-goga-gerbode-valley-loop-trail");
  const gPts = walkPoints(lineOf(gerbode));
  const g = idx.stampsFor(gPts);
  check(g.some((p) => p.id === "p-golden-gate-national-recreation-area"), "the Gerbode Valley loop stamps Golden Gate National Recreation Area", g.map((p) => `${p.name} (${p.agency})`).join("; "));

  // 50 curated hikes, each its own park's.
  const fifty = search.hikes.filter((h) => h.kind === "hike" && h.curated && h.parkId && idx.get(h.parkId)).slice(0, 50);
  const tracks = fifty.map((h) => ({ h, pts: walkPoints(lineOf(h)) }));
  const times = [];
  let own = 0;
  let stamped = 0;
  let hits = 0;
  const misses = [];
  for (const { h, pts } of tracks) {
    const t = performance.now();
    const got = idx.stampsFor(pts);
    times.push(performance.now() - t);
    if (got.length) stamped++;
    hits += got.length;
    if (got.some((p) => p.id === h.parkId)) own++;
    else misses.push(`${h.name} (${h.park})`);
  }
  const sum = times.reduce((a, b) => a + b, 0);
  const points = tracks.reduce((a, t) => a + t.pts.length, 0);
  console.log(`note  stamp lookup over ${tracks.length} tracks (${points.toLocaleString("en-US")} points): ${sum.toFixed(1)} ms in all, ${(sum / tracks.length).toFixed(2)} ms mean, ${Math.max(...times).toFixed(2)} ms longest; ${stamped} tracks stamped ${hits} parks`);
  check(tracks.length === 50, "50 curated hikes to time", String(tracks.length));
  check(own >= 47, "a curated hike stamps the park the search file gives it", `${own} of ${tracks.length}${misses.length ? `; not: ${misses.slice(0, 3).join(", ")}` : ""}`);
  check(sum / tracks.length < 20, "the lookup takes under 20 ms a track on this Mac", `${(sum / tracks.length).toFixed(2)} ms`);
}

console.log(`check-milestones: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
