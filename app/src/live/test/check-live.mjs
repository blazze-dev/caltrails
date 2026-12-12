#!/usr/bin/env node
// Unit checks for the live hike's pure modules: app/src/live/eta.ts (time back at the car,
// turn-around time) and route.ts (joining a hike's lines, out-and-back doubling, the way back,
// climb left). Exit code 1 when any check fails.
//
//   node app/src/live/test/check-live.mjs
import "./ts-resolve.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { eta, isDark, paceFactor, positionAfter, ruleHours, secondsFor } = await import(join(HERE, "../eta.ts"));
const { joinLines, hikeLine, wayBackLine, lengthOf, endsAtStart, climbToEach, indexAt } = await import(join(HERE, "../route.ts"));
const { dist, nearestOn, cumulative, simplify } = await import(join(HERE, "../geo.ts"));

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ---- eta ----------------------------------------------------------------------------------
// positionAfter: flat 10 km route is 2 h by the rule (1 km is 12 min).
{
  const d = [0, 5000, 10000];
  const flat = [100, 100, 100];
  check(near(positionAfter(d, flat, 0, 3600, 1), 5000, 1e-6), "position: 1 h on the flat is 5 km");
  check(near(positionAfter(d, flat, 2000, 1800, 1), 4500, 1e-6), "position: half an hour on from 2 km is 4.5 km");
  check(near(positionAfter(d, flat, 0, 3600, 2), 2500, 1e-6), "position: a pace factor of 2 halves the distance");
  check(positionAfter(d, flat, 0, 8000, 1) === null, "position: null when the route ends first");
  check(positionAfter(d, flat, 3000, 0, 1) === 3000, "position: no time, no movement");
  // 600 m of climb in the first 5 km: that half takes 1 h + 1 h = 2 h, so 1 h in is 2.5 km.
  check(near(positionAfter(d, [0, 600, 600], 0, 3600, 1), 2500, 1e-6), "position: climb slows the walk by the rule (600 m per hour)");
}
check(near(ruleHours(10_000, 600), 3, 1e-9), "rule: 10 km with 600 m of climb is 3 h");
check(paceFactor({ distanceM: 400, movingS: 9999, climbM: 0 }) === 1, "pace: under 500 m walked, the rule's own pace");
// 2 km and no climb by the rule is 24 min; walked in 36 min, your factor is 1.5.
check(near(paceFactor({ distanceM: 2000, movingS: 2160, climbM: 0 }), 1.5, 1e-9), "pace: 2 km in 36 min against the rule's 24 min is 1.5");
check(paceFactor({ distanceM: 2000, movingS: 60, climbM: 0 }) === 0.3 && paceFactor({ distanceM: 2000, movingS: 99999, climbM: 0 }) === 4, "pace: held between 0.3 and 4");
// 10 km by bike in 25 min is 24 km/h, factor 0.21: kept, where on foot it would stop at 0.3.
check(near(paceFactor({ distanceM: 10_000, movingS: 1500, climbM: 0, activity: "bike" }), 1500 / 7200, 1e-9) && paceFactor({ distanceM: 10_000, movingS: 1500, climbM: 0, activity: "run" }) === 0.3, "pace: a bike's wheel speed is kept; on foot it stops at 0.3");
check(paceFactor({ distanceM: 10_000, movingS: 60, climbM: 0, activity: "ride" }) === 0.08, "pace: on wheels or a horse, held at 0.08 at most");
check(near(secondsFor(5000, 300, 1.5), (1 + 0.5) * 3600 * 1.5, 1e-6), "seconds: 5 km and 300 m at 1.5 is 2.25 h");

const now = Date.UTC(2026, 10, 29, 20, 0, 0); // 12:00 Pacific
const hour = 3600_000;
// No route: back the way you came. 4 km out with 200 m down so far at the rule's pace (factor 1).
const walked = { distanceM: 4000, movingS: ruleHours(4000, 300) * 3600, climbM: 300, descentM: 200 };
const a = eta({ nowMs: now, ...walked, route: null, sunsetMs: now + 4 * hour });
const back = ruleHours(4000, 200) * 3600;
check(near(a.factor, 1, 1e-9) && near(a.backS, back, 1e-6), `no route: back the way you came, ${Math.round(back / 60)} min`);
check(a.turn?.kind === "by" && near(a.turn.atMs, now + ((4 * 3600 - back) / 2) * 1000, 1), "turn round by now plus half the time to spare before sunset");
// Following a route that ends at the car: the rest of the route at your pace.
const b = eta({ nowMs: now, ...walked, route: { remainingM: 6000, climbLeftM: 450 }, sunsetMs: now + 4 * hour });
check(near(b.backS, ruleHours(6000, 450) * 3600, 1e-6) && near(b.retraceS, back, 1e-6), "route: back at the car over the rest of the route; turn-around still the way you came");
// Sunset too close: head back now.
const c = eta({ nowMs: now, ...walked, route: null, sunsetMs: now + 0.5 * hour });
check(c.turn?.kind === "now", "sunset closer than the way back: turn round now");
check(eta({ nowMs: now, ...walked, route: null, sunsetMs: now - hour }).turn?.kind === "now", "after sunset: turn round now");
check(eta({ nowMs: now, ...walked, route: null, sunsetMs: null }).turn === null, "no sunset (polar day): no turn-around time");

// Dark hours: a 1 am hike is after sunset, not hours before the coming evening's.
const rise = Date.UTC(2026, 10, 29, 15, 10); // 7:10 am Pacific
const set = Date.UTC(2026, 10, 30, 0, 52); // 4:52 pm Pacific
check(isDark(Date.UTC(2026, 10, 29, 9, 0), rise, set) && isDark(Date.UTC(2026, 10, 30, 2, 0), rise, set) && !isDark(Date.UTC(2026, 10, 29, 20, 0), rise, set), "dark from sunset to the next sunrise: 1 am and 6 pm are dark, noon is not");
check(eta({ nowMs: now, ...walked, route: null, sunsetMs: null, activity: "skate" }).factor === 1 || Number.isFinite(eta({ nowMs: now, ...walked, route: null, sunsetMs: null, activity: "skate" }).backAtMs), "an activity the app does not know never makes the time back NaN");

// ---- routes --------------------------------------------------------------------------------
const A = [[-122.5, 37.8], [-122.499, 37.8]];
const B = [[-122.497, 37.8], [-122.498, 37.8]]; // drawn backwards, its far end touches A's end
const C = [[-122.496, 37.8], [-122.495, 37.8]];
const joined = joinLines([A, C, B]);
check(joined.length === 6 && joined[2][0] === -122.498 && joined[3][0] === -122.497 && joined[5][0] === -122.495, "join: next line by nearest end, turned round when drawn backwards");
const ob = hikeLine([A], "out-and-back");
check(ob.length === 3 && ob[2][0] === A[0][0] && near(lengthOf(ob), 2 * lengthOf(A), 1e-6) && endsAtStart(ob), "out-and-back: walked there and back, ends at the car");
check(!endsAtStart(hikeLine([[[-122.5, 37.8], [-122.49, 37.8]]], "point-to-point")), "point-to-point: the end is not the car");
const track = Array.from({ length: 200 }, (_, i) => ({ lon: -122.5 + i * 1e-5, lat: 37.8 + Math.sin(i / 20) * 1e-5 }));
const wb = wayBackLine(track);
check(wb[0][0] === track[199].lon && wb[wb.length - 1][0] === track[0].lon && wb.length < track.length, `way back: starts where you are, ends where you started, ${track.length} fixes to ${wb.length} points`);
const cum = cumulative(wb);
check(track.every((p) => nearestOn(wb, cum, [p.lon, p.lat]).offM <= 5.01), "way back: every fix within 5 m of the simplified line");
check(simplify([[0, 0], [0.00001, 0.000001], [0.00002, 0]], 5).length === 2, "simplify: a 10 cm bump goes");

// climb left: a profile up 100 m, down 50 m, up 30 m with 2 m noise.
const e = [0, 1, 0, 50, 100, 99, 100, 50, 52, 50, 80];
const climbTo = climbToEach(e);
check(near(climbTo[climbTo.length - 1], 130, 1e-9), `climb counted past 3 m: ${climbTo[climbTo.length - 1]} m (100 + 30; the 2 m rise is noise)`);
check(indexAt([0, 10, 20, 30], 25) === 2 && indexAt([0, 10, 20, 30], -5) === 0 && indexAt([0, 10, 20, 30], 99) === 3, "profile index at a distance");
check(near(dist([-122.5, 37.8], [-122.5, 37.8001]), 11.12, 0.01), "dist: 0.0001 degree of latitude is 11.12 m");

console.log(failed ? `${failed} checks failed` : "all live checks pass");
process.exit(failed ? 1 : 0);
