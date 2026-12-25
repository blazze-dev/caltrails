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
const { HeadingTracker, courseAlong, carLines, pathFacts, routeAhead, eta, isDark, paceFactor, positionAfter, ruleHours, secondsFor } = await import(join(HERE, "../eta.ts"));
const { joinLines, hikeLine, isOutAndBack, wayBackLine, lengthOf, endsAtStart, climbToEach, indexAt } = await import(join(HERE, "../route.ts"));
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
check(paceFactor({ distanceM: 2000, movingS: 60, climbM: 0 }) === 0.7 && paceFactor({ distanceM: 2000, movingS: 99999, climbM: 0 }) === 4, "pace: on foot held between 0.7 and 4, so GPS noise cannot make a walker look fast");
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
check(a.turn?.kind === "by" && near(a.turn.atMs, now + ((3.5 * 3600 - back) / 2) * 1000, 1) && a.turn.carByMs === now + 3.5 * hour, "recommended turnaround: now plus half the time to spare before the margin; at the car 30 min before sunset");
// Following a route that ends at the car: the rest of the route at your pace.
const b = eta({ nowMs: now, ...walked, route: { lengthM: 10000, progressM: 4000, climbToEndM: 450, climbToStartM: 200, closed: false, fixed: true, walkFromStartM: 0, walkFromEndM: 0, offM: 0, heading: 1, carKnown: true, wayBack: false }, sunsetMs: now + 4 * hour });
check(near(b.backS, ruleHours(6000, 450) * 3600, 1e-6) && near(b.retraceS, back, 1e-6) && !b.advise, "route: the time shown is for the way being walked, with no advice while that is in good time");
// Sunset too close: head back now.
const c = eta({ nowMs: now, ...walked, route: null, sunsetMs: now + 0.5 * hour });
check(c.turn?.kind === "now", "sunset closer than the way back: turn round now");
check(eta({ nowMs: now, ...walked, route: null, sunsetMs: now - hour }).turn?.kind === "now", "after sunset: turn round now");
check(eta({ nowMs: now, ...walked, route: null, sunsetMs: now + (back / 3600 + 0.25) * hour }).turn?.kind === "now", "inside the 30 min margin: the recommended time has passed");
// The first hike, 23 December 2026 at Long Ridge: at 15:50 (and some seconds), 16 min from the
// car, sunset 16:55:47. Turning back now reaches the car 16:06; the recommended turnaround is
// 16:00, at the car by 16:25. Clock times drop seconds, as formatClock does.
{
  const { sunTimes } = await import(join(HERE, "../../trail/sun.ts"));
  const at = Date.parse("2026-12-23T15:50:30-08:00");
  const sunsetMs = sunTimes(new Date(at), 37.28, -122.16).sunset.getTime();
  const hhmm = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/Los_Angeles" });
  // 16 minutes back at the rule's pace with no climb: 1,333 m at 5 km/h.
  const e = eta({ nowMs: at, distanceM: 4000 / 3, movingS: 960, climbM: 0, descentM: 0, route: null, sunsetMs });
  const got = [e.backAtMs, e.turn?.atMs, e.turn?.carByMs].map((t) => hhmm.format(t));
  check(got.join(" ") === "16:06 16:00 16:25", `first hike: at the car 16:06, turnaround 16:00, at the car by 16:25 (got ${got.join(" ")}, sunset ${hhmm.format(sunsetMs)})`);
}
check(eta({ nowMs: now, ...walked, route: null, sunsetMs: null }).turn === null, "no sunset (polar day): no turn-around time");

// Dark hours: a 1 am hike is after sunset, not hours before the coming evening's.
const rise = Date.UTC(2026, 10, 29, 15, 10); // 7:10 am Pacific
const set = Date.UTC(2026, 10, 30, 0, 52); // 4:52 pm Pacific
check(isDark(Date.UTC(2026, 10, 29, 9, 0), rise, set) && isDark(Date.UTC(2026, 10, 30, 2, 0), rise, set) && !isDark(Date.UTC(2026, 10, 29, 20, 0), rise, set), "dark from sunset to the next sunrise: 1 am and 6 pm are dark, noon is not");
check(paceFactor({ distanceM: 2000, movingS: 60, climbM: 0, activity: "skate" }) === 0.7, "an activity the app does not know is paced as a walk");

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
{
  // Made-up lines near 37, -122: 0.001 of latitude is 111 m.
  const out = Array.from({ length: 21 }, (_, k) => [-122 + Math.sin(k / 3) / 2000, 37 + k / 1000]);
  const ring = Array.from({ length: 41 }, (_, k) => [-122 + Math.sin((k * Math.PI) / 20) / 100, 37.02 + (1 - Math.cos((k * Math.PI) / 20)) / 100]);
  const wobbly = (l) => l.map(([x, y], k) => [x + ((k * 7) % 5 - 2) / 20000, y + ((k * 3) % 5 - 2) / 20000]);
  check(isOutAndBack(hikeLine([out], "out-and-back")) && isOutAndBack(wobbly(hikeLine([out], "out-and-back"))), "out and back: seen, also with GPS noise");
  check(!isOutAndBack(ring) && !isOutAndBack(out) && !isOutAndBack([...out, ...ring, ...[...out].reverse()]), "a loop, a point to point and a lollipop are not an out and back");
}
const e = [0, 1, 0, 50, 100, 99, 100, 50, 52, 50, 80];
const climbTo = climbToEach(e);
check(near(climbTo[climbTo.length - 1], 130, 1e-9), `climb counted past 3 m: ${climbTo[climbTo.length - 1]} m (100 + 30; the 2 m rise is noise)`);
check(indexAt([0, 10, 20, 30], 25) === 2 && indexAt([0, 10, 20, 30], -5) === 0 && indexAt([0, 10, 20, 30], 99) === 3, "profile index at a distance");
check(near(dist([-122.5, 37.8], [-122.5, 37.8001]), 11.12, 0.01), "dist: 0.0001 degree of latitude is 11.12 m");

// ---- the lines about the car ----------------------------------------------------------------
// 5 km/h on the flat (factor 1, 12 min a km). Times are minutes from now; "!" is the warning colour.
{
  const min = 60_000;
  // at: progress and length in metres; heading 1 on towards the end, -1 towards the start, 0 unknown.
  const route = ({ p, length = 8000, heading = 1, closed = true, endWalk = 0, startWalk = 0, offM = 0, carKnown = true, climbToEndM = 0, climbToStartM = 0, wayBack = false, turned = false, outAndBack = false }) =>
    ({ lengthM: length, progressM: p, heading, closed, walkFromEndM: endWalk, walkFromStartM: startWalk, offM, carKnown, fixed: true, climbToEndM, climbToStartM, wayBack, turned, outAndBack });
  const read = ({ moving = null, walked, retrace = null, r = null, sunset = 40, dark = false, was = false, at = now, climb = 0, descent = 0 }) => {
    const sunsetMs = sunset === null || dark ? null : at + sunset * min;
    const e = eta({ nowMs: at, distanceM: walked, movingS: moving ?? walked * 0.72, climbM: climb, descentM: descent, retraceM: retrace, route: r, sunsetMs, dark, was });
    const clock = (ms) => `+${Math.round((ms - at) / min)}`;
    const gap = (t, set) => `${Math.round((set - t) / min)} min to sunset`;
    const lines = carLines(e, { nowMs: at, route: !!r, sunsetMs, dark, clock, gap });
    return { e, text: lines.map((l) => `${l.problem ? "!" : ""}${l.label}${l.value ? ` ${l.value}` : ""}`) };
  };
  const expect = (what, input, want) => {
    const got = read(input).text;
    check(got.join(" / ") === want.join(" / "), `${what}: ${got.join(" / ")}`);
  };
  const loop = (walked, sun, more = {}) => ({ walked, sunset: sun, r: route({ p: walked, ...more }) });
  const outBack = (walked, sun) => loop(walked, sun, { outAndBack: true });

  expect("1 the first report: 5 km walked, 1 km left, sunset in 40", { walked: 5000, r: route({ p: 5000, length: 6000 }) }, ["!Back at the car +12", "!28 min to sunset"]);
  // A loop is finished, not turned round on: its time against sunset and no turnaround.
  expect("2 loop 5%, sunset 40", loop(400, 40), ["!Back at the car +91", "!-51 min to sunset"]);
  expect("2 loop 45%, sunset 40", loop(3600, 40), ["!Back at the car +53", "!-13 min to sunset"]);
  // Going on would take 91 min and sunset is in 40, so this one is right to say turn back.
  expect("2 out and back 5%, sunset 40", outBack(400, 40), ["If you turn back now +5", "!If you carry on +91", "!-51 min to sunset", "Recommended turnaround +3", "At the car by +10"]);
  expect("2 loop 5%, sunset 400", loop(400, 400), ["Back at the car +91", "309 min to sunset"]);
  expect("2 out and back 45%, sunset 40", outBack(3600, 40), ["!Turnaround time has passed", "Turn back now: at the car +43", "!If you carry on +53", "!-13 min to sunset"]);
  expect("2 loop 45%, sunset 400", loop(3600, 400), ["Back at the car +53", "347 min to sunset"]);
  expect("2 loop 55%, sunset 40", loop(4400, 40), ["!Back at the car +43", "!-3 min to sunset"]);
  expect("2 loop 55%, sunset 400", loop(4400, 400), ["Back at the car +43", "357 min to sunset"]);
  expect("2 loop 95%, sunset 40", loop(7600, 40), ["Back at the car +5", "35 min to sunset"]);
  expect("2 loop 95%, sunset 400", loop(7600, 400), ["Back at the car +5", "395 min to sunset"]);
  expect("3 out and back before the turn", outBack(2500, 80), ["If you turn back now +30", "!If you carry on +66", "!14 min to sunset", "Recommended turnaround +10", "At the car by +50"]);
  expect("3 out and back after the turn", outBack(5500, 80), ["Back at the car +30", "50 min to sunset"]);
  // 4: a route ending 150 m, 250 m and 5 km from the car. No cliff: the walk is counted.
  expect("4 ends 150 m from the car", { walked: 7600, r: route({ p: 7600, closed: false, endWalk: 210 }) }, ["Back at the car +7", "33 min to sunset"]);
  expect("4 ends 250 m from the car", { walked: 7600, r: route({ p: 7600, closed: false, endWalk: 350 }) }, ["Back at the car +9", "31 min to sunset"]);
  expect("4 ends 5 km from the car", { walked: 7600, r: route({ p: 7600, closed: false, endWalk: 7000 }) }, ["!Back at the car +89", "!-49 min to sunset"]);
  expect("5 recording began 1 km in", { walked: 6600, r: route({ p: 7600, carKnown: false }) }, ["!Where you started recording +79", "!-39 min to sunset", "Start of the route +5", "35 min to sunset"]);
  expect("6 the loop the other way round, 95% walked", { walked: 7600, sunset: 100, r: route({ p: 400, heading: -1 }) }, ["Back at the car +5", "95 min to sunset"]);
  expect("6 the other way round, 100 m of climb", { walked: 7600, sunset: 100, climb: 100, r: route({ p: 400, heading: -1, climbToStartM: 0, climbToEndM: 100 }) }, ["Back at the car +4", "96 min to sunset"]);
  for (const p of [3990, 3995, 4005, 4010]) {
    const got = read({ walked: 4000, sunset: 60, r: route({ p, heading: 0 }) });
    check(!got.e.advise && got.text.length === 2 && got.text[0].includes("Shortest way back"), `7 half way, ${p} m: ${got.text.join(" / ")}`);
  }
  expect("8 no fix yet, sunset far", { walked: 0, sunset: 400, r: { ...route({ p: 0, heading: 0 }), fixed: false } }, []);
  expect("8 no fix yet, sunset 40", { walked: 0, sunset: 40, r: { ...route({ p: 0, heading: 0 }), fixed: false } }, []);
  expect("8 no sunset", { walked: 5000, sunset: null, r: route({ p: 5000, length: 6000 }) }, ["Back at the car +12"]);
  expect("8 dark, finishing shorter", { walked: 5000, dark: true, r: route({ p: 5000, length: 6000 }) }, ["!Back at the car +12", "!After sunset"]);
  expect("8 dark, retracing shorter", { walked: 1000, dark: true, r: route({ p: 1000, length: 6000, outAndBack: true }) }, ["Turn back now: at the car +12", "!If you carry on +60", "!After sunset"]);
  // 9: 2 km off a route with progress frozen 800 m from its end.
  expect("9 2 km off the route", { walked: 9000, sunset: 45, r: route({ p: 7200, offM: 2000 }) }, ["!Back at the car +43", "!2 min to sunset"]);
  // Ten to midnight, Pacific: dark, and the times run into the next day.
  const night = Date.UTC(2026, 10, 30, 7, 50);
  check(isDark(night, Date.UTC(2026, 10, 29, 15, 10), Date.UTC(2026, 10, 30, 0, 52)) && isDark(night + 20 * min, Date.UTC(2026, 10, 30, 15, 11), Date.UTC(2026, 10, 31, 0, 51)), "dark at 23:50 and at 00:10 the next day");
  expect("across midnight, retracing shorter", { walked: 1200, dark: true, at: night, r: route({ p: 1200, length: 6000, outAndBack: true }) }, ["Turn back now: at the car +14", "!If you carry on +58", "!After sunset"]);
  expect("point to point", { walked: 2000, sunset: 150, r: route({ p: 2000, length: 6000, closed: false, endWalk: 7000 }) }, ["!Back at the car +132", "!18 min to sunset"]);
  expect("no route", { walked: 2000, sunset: 90 }, ["If you turn back now +24", "66 min to sunset", "Recommended turnaround +18", "At the car by +60"]);
  // Going back over your own path: no advice, and the time is the way back.
  expect("turned round as advised", { walked: 5000, sunset: 60, was: true, retrace: 2000, r: route({ p: 2000, heading: -1, outAndBack: true }) }, ["Back at the car +24", "36 min to sunset"]);
  expect("turned round without a route", { walked: 5000, sunset: 90, retrace: 2000 }, ["Back at the car +24", "66 min to sunset"]);
  expect("way back, recording began away from the trailhead", { walked: 3000, sunset: 90, r: route({ p: 1000, length: 3000, closed: false, carKnown: false, wayBack: true }) }, ["Where you started recording +24", "66 min to sunset"]);
  {
    const back = routeAhead([[-122.5, 37.8], [-122.49, 37.81]], [-122.49, 37.81], { lengthM: 1000, progressM: 0, climbToEndM: 0, climbToStartM: 0, offM: 0, heading: 1, wayBack: true, startedAway: true });
    check(!back.carKnown && back.fixed, "way back: the car is not known when recording began away from the trailhead");
  }
  // GPS noise, a fix every 5 s at 1.2 m/s, out and then back over the same ground.
  for (const noise of [5, 10, 15]) {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    for (const white of [false, true]) {
      let ex = 0, ey = 0, raw = 0, prev = null, worst = 0, lost = 0, falseBack = 0, run = 0, longest = 0, deepest = 0;
      const series = [];
      for (let k = 0; k <= 800; k++) {
        const s = k <= 500 ? k * 6 : 6000 - k * 6;
        ex = white ? gauss() * noise * 0.7 : ex * 0.95 + gauss() * noise * 0.7 * Math.sqrt(1 - 0.95 ** 2);
        ey = white ? gauss() * noise * 0.7 : ey * 0.95 + gauss() * noise * 0.7 * Math.sqrt(1 - 0.95 ** 2);
        const pt = { t: k * 5000, lat: 37 + ey / 111195, lon: -122 + (s + ex) / (111195 * Math.cos((37 * Math.PI) / 180)) };
        if (prev) raw += Math.hypot((pt.lon - prev.lon) * 88_800, (pt.lat - prev.lat) * 111_195);
        prev = pt;
        series.push(pt);
        if (k < 100) continue;
        const f = pathFacts(series, raw);
        const walked = k * 6;
        // The pace is what noise can spoil: distance walked, within 20%.
        worst = Math.max(worst, Math.abs(f.distanceM - walked) / walked);
        if (k <= 500 && f.backM !== null) falseBack++;
        // The time shown, walking at 1.2 m/s: the whole walk on the way out, the way back after.
        const e = eta({ nowMs: 0, distanceM: f.distanceM, movingS: walked / 1.2, climbM: 0, descentM: 0, route: null, sunsetMs: null, retraceM: f.backM });
        const trueS = (k <= 500 ? walked : s) / 1.2;
        const short = (trueS - e.retraceS) / trueS;
        if (k <= 500 || (k > 530 && s > 300)) {
          run = Math.abs(short) > 0.2 ? run + 1 : 0;
          longest = Math.max(longest, run);
          deepest = Math.max(deepest, short);
        }
        if (k > 530 && s > 300 && (f.backM === null || Math.abs(f.backM - s) > 0.2 * s + 60)) lost++;
      }
      const kind = `${noise} m ${white ? "white" : "drifting"} noise`;
      check(worst <= 0.2, `${kind}: distance within ${Math.round(worst * 100)}%`);
      // Accepted limit: brief dips of up to 24% for up to 10 s (two readings).
      check(deepest <= 0.24 && longest <= 2, `${kind}: time at most ${Math.round(deepest * 100)}% short, over 20% out for ${longest * 5} s at most`);
      check(falseBack === 0 && lost <= 6, `${noise} m ${white ? "white" : "drifting"} noise: heading back seen (${lost} readings lost, ${falseBack} false, distance off ${Math.round(worst * 100)}%)`);
    }
  }

  // Once shown, the advice stays until retracing is no longer quicker.
  const near = { walked: 3900, r: route({ p: 3900, outAndBack: true }) };
  check(!read(near).e.advise && read({ ...near, was: true }).e.advise && !read({ walked: 4100, r: route({ p: 4100, outAndBack: true }), was: true }).e.advise, "advice: 5 minutes to appear, held until retracing is no quicker");

  const line = [[-122.5, 37.8], [-122.49, 37.81], [-122.5001, 37.8001]];
  const at = { lengthM: 3000, progressM: 0, climbToEndM: 0, climbToStartM: 0, offM: 0, heading: 0 };
  const known = routeAhead(line, [-122.5, 37.8], at);
  check(known.closed && known.carKnown && routeAhead(line, null, at).carKnown && !routeAhead(line, [-122.49, 37.81], at).carKnown && routeAhead(line, [-122.49, 37.81], { ...at, wayBack: true }).carKnown && !routeAhead(line.slice(0, 2), null, at).closed, "the car is at the route's start only when recording began there");

  const dir = (ps, step = 25) => { const t = new HeadingTracker(); return ps.map((p, k) => t.push(k * step, p)); };
  const up = Array.from({ length: 12 }, (_, k) => 1000 + k * 25);
  check(dir(up).at(-1) === 1 && dir([...up].reverse()).at(-1) === -1 && dir(up.map(() => 1000)).at(-1) === 0 && dir(up.slice(0, 4)).at(-1) === 0, "direction: rising, falling, standing still, too short");
  check(dir([0, 0, 0, 7975, 7950, 7925]).at(-1) === 0 && dir([0, 0, 0, ...Array.from({ length: 10 }, (_, k) => 7975 - k * 25)]).at(-1) === -1, "direction: a jump to the far end of a loop is not movement");

  // The sweep: every shape, both ways round, every 5%, sunset near and far, flat and hilly, with
  // GPS jitter. Advice to turn back must never cost more than 5 minutes against going on.
  let bad = 0, flips = 0, readings = 0, advised = 0;
  const L = 8000;
  for (const shape of ["loop", "outback", "point"]) for (const rev of [false, true]) for (const sun of [45, 120, 400]) for (const hill of [0, 400]) {
    const closed = shape !== "point";
    const tracker = new HeadingTracker();
    let was = false, changes = 0;
    for (let k = 1; k <= 190; k++) {
      const walked = (L * 0.95 * k) / 190;
      const jitter = ((k * 37) % 7) * 5 - 15;
      const truth = rev ? L - walked : walked;
      const p = Math.max(0, Math.min(L, truth + jitter));
      const heading = tracker.push(walked, p);
      // Climb rises evenly to the far point and falls again.
      const high = (m) => (hill * Math.min(m, L - m)) / (L / 2);
      const rise = (a, b) => (a < L / 2 && b > a ? high(Math.min(b, L / 2)) - high(a) : 0);
      const fall = (a, b) => (b > L / 2 ? high(Math.max(a, L / 2)) - high(b) : 0);
      const toEnd = rise(p, L);
      const toStart = fall(0, p);
      const r = route({ p, heading, turned: tracker.turned, closed, outAndBack: shape === "outback", endWalk: closed ? 0 : 7000, climbToEndM: toEnd, climbToStartM: toStart });
      // A point to point walked from its far end starts where the car is not.
      if (shape === "point" && rev) r.carKnown = false;
      const up = rev ? fall(truth, L) : rise(0, truth);
      const down = rev ? rise(truth, L) : fall(0, truth);
      // The walker's true speed: 5 km/h, and 600 m of climb an hour on top.
      const moving = (walked / 5000 + up / 600) * 3600;
      const got = read({ walked, moving, sunset: sun - (k / 190) * 30, r, was, climb: up, descent: down }).e;
      const goingOn = (((rev ? truth : L - truth) + (closed ? 0 : 7000)) / 5000 + (rev ? toStart : toEnd) / 600) * 3600;
      readings++;
      if (got.advise && shape !== "outback") bad++;
      if (got.advise) { advised++; if (got.retraceS > goingOn + 300) bad++; }
      if (got.advise !== was) changes++;
      was = got.advise;
    }
    flips = Math.max(flips, changes);
  }
  check(bad === 0 && advised > 0, `sweep: ${readings} readings, ${advised} advising, ${bad} sending the slower way by over 5 minutes`);
  check(flips <= 2, `sweep: advice appears and goes once per walk at most (most changes: ${flips})`);
}

// ---- turning round ----------------------------------------------------------------------------
// A reading every 5 s, 6 m apart, with jitter: part of the way along an out and back, then back the way you came.
{
  let latestSeen = 0, latestDropped = 0, neverSeen = 0, falseTurns = 0, walks = 0;
  for (const turnAt of [1800, 2400, 3000]) for (const phase of [1, 3, 5]) {
    const tracker = new HeadingTracker();
    let was = false, seen = null, dropped = null;
    const n = turnAt / 6;
    for (let k = 1; k <= n + 60; k++) {
      const truth = k <= n ? k * 6 : turnAt - (k - n) * 6;
      const p = truth + (((k * 37 * phase) % 7) * 5 - 15) / 2;
      const walked = k * 6;
      const heading = tracker.push(walked, p);
      if (k <= n - 1 && tracker.turned) falseTurns++;
      if (k > n && tracker.turned) seen ??= (k - n) * 5;
      const r = { lengthM: 8000, progressM: p, climbToEndM: 0, climbToStartM: 0, closed: true, walkFromStartM: 0, walkFromEndM: 0, offM: 0, heading, lastHeading: tracker.last, turned: tracker.turned, fixed: true, carKnown: true, wayBack: false, outAndBack: true };
      const got = eta({ nowMs: 0, distanceM: walked, movingS: walked * 0.72, climbM: 0, descentM: 0, route: r, sunsetMs: 40 * 60_000, was });
      if (k === n) check(got.advise, `turning round at ${turnAt} m: advice is showing when you turn`);
      if (k > n && !got.advise) dropped ??= (k - n) * 5;
      if (k > n && dropped !== null && got.advise) dropped = Infinity;
      was = got.advise;
    }
    walks++;
    if (seen === null) neverSeen++;
    latestSeen = Math.max(latestSeen, seen ?? 0);
    latestDropped = Math.max(latestDropped, dropped ?? Infinity);
  }
  check(neverSeen === 0 && latestSeen <= 45 && falseTurns === 0, `${walks} turn-rounds: turned seen within ${latestSeen} s, ${neverSeen} missed, ${falseTurns} false`);
  check(latestDropped <= 45, `after turning round the old onward advice is gone within ${latestDropped} s`);
}

// The same with GPS drift, slow to brisk, a fix every 1 to 5 s, and the course each fix carries
// (about 20 degrees out). No onward time for the old direction may outlast 25 s.
{
  let latest = 0, falseTurns = 0, walks = 0;
  for (const speed of [0.7, 1, 1.3]) for (const every of [1, 2, 5]) for (const noise of [3, 6, 10]) for (const from of [1, 2, 3]) {
    let seed = from * 7919;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const tracker = new HeadingTracker();
    const keep = Math.exp(-every / 60);
    const n = Math.round(2400 / (speed * every));
    let was = false, drift = 0, gone = null;
    for (let k = 1; k <= n + Math.round(150 / every); k++) {
      const walked = k * speed * every;
      drift = drift * keep + gauss() * noise * Math.sqrt(1 - keep * keep);
      const p = Math.max(0, (k <= n ? walked : 2 * n * speed * every - walked) + drift);
      const along = courseAlong({ brg: (k <= n ? 90 : 270) + gauss() * 20, spd: speed }, 90, 0);
      const heading = tracker.push(walked, p, along);
      if (k <= n && tracker.turned) falseTurns++;
      const got = eta({ nowMs: 0, distanceM: walked, movingS: walked * 0.72, climbM: 0, descentM: 0, sunsetMs: 40 * 60_000, was, route: { lengthM: 8000, progressM: p, climbToEndM: 0, climbToStartM: 0, closed: true, walkFromStartM: 0, walkFromEndM: 0, offM: 0, heading, lastHeading: tracker.last, turned: tracker.turned, fixed: true, carKnown: true, wayBack: false, outAndBack: true } });
      was = got.advise;
      if (k > n) gone = got.advise || heading === 1 ? null : gone ?? (k - n) * every;
    }
    walks++;
    latest = Math.max(latest, gone ?? Infinity);
  }
  check(latest <= 25 && falseTurns === 0, `${walks} turn-rounds with a course: the old onward time is gone within ${latest} s, ${falseTurns} false`);
  check(courseAlong({ brg: 90, spd: 0.2 }, 90, 0) === null && courseAlong({ brg: null, spd: 1 }, 90, 0) === null && courseAlong({ brg: 90, spd: 1 }, 90, 60) === null, "course: not read when standing, missing or off the line");
}

// ---- where the car is -------------------------------------------------------------------------
{
  const { startedAway, linesWithFix } = await import(join(HERE, "../car-place.ts"));
  const car = [-122.5, 37.8];
  const followed = startedAway(car, { carKnown: false }, null);
  check(followed.away && followed.save !== null, "started away: the route followed says so, and it is kept");
  check(startedAway(car, null, followed.save).away && !startedAway(car, null, startedAway(car, { carKnown: true }, null).save).away, "started away: kept across a reload");
  check(startedAway(car, null, null).away && startedAway(car, null, "not json").away && startedAway([-122.4, 37.8], null, startedAway(car, { carKnown: true }, null).save).away, "started away: with nothing known about this recording, the trailhead is not assumed");
  check(!startedAway(null, null, null).away && linesWithFix(null, () => [1]).length === 0 && linesWithFix(car, () => [1]).length === 1, "no time to the car before the first fix");
}

// ---- the sunset line -------------------------------------------------------------------------
{
  const { sunsetText } = await import(join(HERE, "../sunset-text.ts"));
  const { formatDuration } = await import(join(HERE, "../../shared/units.ts"));
  const say = (minutes) => sunsetText(0, minutes * 60_000, formatDuration).replaceAll("\u00a0", " ");
  const got = [say(234), say(59), say(60), say(0), say(0.4), say(-0.4), say(-1), say(-75)];
  const want = ["3 h 54 min before sunset", "59 min before sunset", "1 h before sunset", "At sunset", "At sunset", "At sunset", "1 min after sunset", "1 h 15 min after sunset"];
  check(got.join(" / ") === want.join(" / "), `sunset line: ${got.join(" / ")}`);
}

// ---- the trail you are on -------------------------------------------------------------------
{
  const { trailAt } = await import(join(HERE, "../on-trail.ts"));
  // A made-up graph: Fern Trail running east, Oak Trail leaving north from its far end, and an
  // unnamed path 20 m north of Fern Trail's first half.
  const m = 1e6;
  const lat = 37.8;
  const north = (metres) => lat + metres / 111_195;
  const pts = [[-122.5, lat], [-122.497, lat], [-122.497, north(300)], [-122.5, north(20)], [-122.4985, north(20)]];
  const ends = [[0, 1], [1, 2], [3, 4]];
  const g = {
    V: pts.length,
    names: ["", "Fern Trail", "Oak Trail"],
    vertexLon: Int32Array.from(pts.map((p) => Math.round(p[0] * m))),
    vertexLat: Int32Array.from(pts.map((p) => Math.round(p[1] * m))),
    edgeFrom: Uint32Array.from(ends.map((e) => e[0])),
    edgeTo: Uint32Array.from(ends.map((e) => e[1])),
    edgeName: Uint32Array.from([1, 2, 0]),
    adjStart: Uint32Array.from([0, 1, 3, 4, 5, 6]),
    adj: Uint32Array.from([0, 0, 1, 1, 2, 2]),
  };
  const coords = (graph, e) => ends[e].flatMap((v) => pts[v]);
  const ask = (lon, dy, acc = 8, previous = null) => trailAt(g, [lon, north(dy)], acc, coords, previous);
  check(ask(-122.4975, 1) === "Fern Trail", "on a trail: its name");
  check(ask(-122.4992, 10) === null, "half way between a trail and a path: no name");
  check(ask(-122.497, 2) === null, "where two trails meet: no name");
  check(ask(-122.497, 2, 8, "Oak Trail") === "Oak Trail", "where two trails meet, the name shown is kept");
  check(ask(-122.4992, 20) === null, "on an unnamed path: no name");
  check(ask(-122.4975, 1, 60) === null && ask(-122.4975, 1, null) === null, "a poor fix: no name");
  check(ask(-122.4975, 90) === null, "away from every trail: no name");
}

console.log(failed ? `${failed} checks failed` : "all live checks pass");
process.exit(failed ? 1 : 0);
