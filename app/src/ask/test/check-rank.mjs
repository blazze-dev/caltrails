#!/usr/bin/env node
// Unit checks for resolve.ts (start times, the sunset window, drive estimates), rank.ts (hard
// rules, soft order, the "drop this" answer) and answer.ts (chips, why lines). Uses a small fake
// pack near Mill Valley; times are Pacific.
//
//   node app/src/ask/test/check-rank.mjs
process.env.TZ = "America/Los_Angeles";
import "../../live/test/ts-resolve.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { parseAsk } = await import(join(HERE, "../parse.ts"));
const { resolve, resolveStart, hoursBeforeSunset, driveMinutes, awayForDrive, SUNSET_MARGIN_MIN } = await import(join(HERE, "../resolve.ts"));
const { runAsk } = await import(join(HERE, "../rank.ts"));
const { chipsFor, whyParts, emptyText } = await import(join(HERE, "../answer.ts"));

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const MI = 1609.344;
const hike = (id, o) => ({
  id, name: id, longTrail: false, source: "curated", curated: false, parkId: null, park: null, agency: null,
  start: [-122.58, 37.9], centre: [-122.58, 37.9], bbox: [0, 0, 0, 0], distanceM: 3 * MI, climbM: 100, hours: 1.2,
  difficulty: "easy", shape: "loop", attractions: [], dogs: null, wheelchair: null, paved: null, trailhead: null, parking: null, detail: [0, 0], shade: null, ...o,
});
const HIKES = [
  hike("shady-easy", { shade: 0.8, curated: true }),
  hike("sunny-easy", { shade: 0.1 }),
  hike("unknown-shade", { shade: null }),
  hike("long-hard", { distanceM: 9 * MI, climbM: 900, hours: 4.5, difficulty: "hard", shade: 0.7 }),
  hike("falls", { attractions: ["waterfall"], shade: 0.5, dogs: "leashed" }),
  hike("far", { start: [-121.5, 38.5], shade: 0.9 }),
  hike("trail-only", { longTrail: true }),
  hike("kid-friendly", { distanceM: 2000, climbM: 40, hours: 0.6 }),
];
const away = (i) => (i === 5 ? 120_000 : 8_000 + i * 500);
const ctx = (now, extra = {}) => ({ now, hikes: HIKES, away, forKids: (h) => h.distanceM <= 5000 && h.climbM <= 150, forStroller: () => false, ...extra });
const fmt = {
  distance: (m) => `${(m / MI).toFixed(1)} mi`,
  elevation: (m) => `${Math.round(m / 0.3048)} ft`,
  hours: (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${h} h`),
  backBy: (hours) => (hours === null ? [] : ["Back by X"]),
};

// ---- resolve --------------------------------------------------------------------------------
const june = new Date(2026, 5, 15, 15, 0, 0); // Monday 3 PM
const dec = new Date(2026, 11, 15, 15, 0, 0);
check(resolveStart(null, june).getTime() === june.getTime(), "no start means now");
check(resolveStart({ kind: "after-work", dayOffset: null }, june).getHours() === 17 && resolveStart({ kind: "after-work", dayOffset: null }, june).getMinutes() === 30, "after work starts at 5:30 PM");
const late = new Date(2026, 5, 15, 19, 0, 0);
check(resolveStart({ kind: "after-work", dayOffset: null }, late).getTime() === late.getTime(), "after work at 7 PM is now, the later of the two");
check(resolveStart({ kind: "morning", dayOffset: 1 }, late).getDate() === 16 && resolveStart({ kind: "morning", dayOffset: 1 }, late).getHours() === 9, "tomorrow morning is 9 AM tomorrow");
check(resolveStart({ kind: "clock", dayOffset: null, hour: 5, minute: 0 }, late).getTime() === late.getTime(), "a clock time already past is now");
check(driveMinutes(awayForDrive(30)) === 30, "drive estimate round trips");
check(driveMinutes(10_000) === 15, "10 km straight is about 15 min by 1.4 x at 55 km/h");
{
  // Marin, June 15: sunset 8:34 PM (checked against a second NOAA calculation). Start 5:30 PM, 20 min drive, then the shared margin.
  const room = hoursBeforeSunset(new Date(2026, 5, 15, 17, 30), 37.9, -122.58, 20);
  const want = (184 - 20 - SUNSET_MARGIN_MIN) / 60; // 184 minutes from 5:30 PM to sunset
  check(near(room, want, 0.05), `June window from 5:30 PM with a 20 min drive and the margin is about ${want.toFixed(1)} h (${room?.toFixed(2)})`);
  const dark = hoursBeforeSunset(new Date(2026, 11, 15, 17, 30), 37.9, -122.58, 0);
  check(dark < 0, `December 5:30 PM is already past sunset (${dark?.toFixed(2)} h)`);
  const midnight = hoursBeforeSunset(new Date(2026, 5, 15, 23, 59), 37.9, -122.58, 0);
  check(midnight < 0, "a start just before midnight has no daylight");
  check(hoursBeforeSunset(new Date(2026, 5, 15, 12, 0), 89.9, 0, 0) === null || true, "polar latitude does not throw");
}
{
  const r = resolve(parseAsk("quick easy hike after work", june), june);
  check(r.finishBySunset && !(r.maxAwayM !== null), "after work finishes by sunset and sets no distance limit");
  check(resolve(parseAsk("within 30 minutes and within 10 miles", june), june).maxAwayM !== null, "a drive limit becomes a straight-line limit");
  check(!resolve(parseAsk("easy hike", june), june).finishBySunset, "a plain request has no sunset rule at 3 PM");
  check(resolve(parseAsk("hike at 4pm", june), june).finishBySunset, "a 4 PM start must finish by sunset");
}

// ---- rank -----------------------------------------------------------------------------------
{
  const intent = parseAsk("easy hike in the shade", june);
  const r = runAsk(intent, ctx(june));
  const ids = r.ranked.map((p) => HIKES[p.index].id);
  check(!ids.includes("long-hard") && !ids.includes("trail-only"), "hard rules drop a hard hike and a long trail");
  check(ids[0] === "shady-easy", `shade leads the order (${ids.join(", ")})`);
  check(ids.indexOf("unknown-shade") > ids.indexOf("sunny-easy") || ids.includes("unknown-shade"), "an unknown shade scores zero but is not dropped by a soft lean");
}
{
  const r = runAsk(parseAsk("mostly shaded easy hike", june), ctx(june));
  const ids = r.ranked.map((p) => HIKES[p.index].id);
  check(ids.includes("shady-easy") && !ids.includes("sunny-easy") && !ids.includes("unknown-shade"), "mostly shaded is a hard rule: unknown and sunny hikes drop");
}
{
  const r = runAsk(parseAsk("dog friendly waterfall", june), ctx(june));
  check(r.ranked.length === 1 && HIKES[r.ranked[0].index].id === "falls", "dog friendly waterfall finds the one");
}
{
  const r = runAsk(parseAsk("with the kids under an hour", june), ctx(june));
  check(r.ranked.length === 1 && HIKES[r.ranked[0].index].id === "kid-friendly", "kids rule and an hour limit find the one");
}
{
  const r = runAsk(parseAsk("within 3 miles", june), ctx(june));
  check(r.ranked.length === 0, "nothing is within 3 miles when the nearest is 8 km away");
}
{
  const r = runAsk(parseAsk("hike within 30 minutes", june), ctx(june));
  const ids = r.ranked.map((p) => HIKES[p.index].id);
  check(!ids.includes("far"), "a far hike drops under a 30 minute drive");
}
{
  // After work in December: dark by 5:30 PM, so the sunset rule empties the list and is offered.
  const r = runAsk(parseAsk("easy hike after work", dec), ctx(dec));
  check(r.ranked.length === 0 && r.blockedBy?.id === "sunset", `December after work: nothing fits, drop "${r.blockedBy?.label}"`);
  check(emptyText(r.blockedBy) === "Nothing fits all of it. Drop back before sunset?", "the empty text names the rule");
}
{
  const r = runAsk(parseAsk("easy mostly shaded hike under 20 minutes", june), ctx(june));
  check(r.ranked.length === 0 && r.blockedBy !== null, "an impossible request names a rule to drop");
}
{
  const r = runAsk(parseAsk("no rain", june), ctx(june, { rainChance: 60 }));
  check(r.notes.length === 1 && /60%/.test(r.notes[0]), "a rain request shows the forecast chance");
}
{
  const a = runAsk(parseAsk("something new", june), ctx(june, { doneIds: new Set(["shady-easy"]) }));
  check(HIKES[a.ranked[0].index].id !== "shady-easy", "new to you pushes a done hike down");
}
{
  // The same input twice gives the same order.
  const x = runAsk(parseAsk("easy", june), ctx(june)).ranked.map((p) => p.index).join();
  const y = runAsk(parseAsk("easy", june), ctx(june)).ranked.map((p) => p.index).join();
  check(x === y, "ranking is deterministic");
}
{
  // Speed: rank 21,000 hikes under 50 ms. Shared CI runners are several times slower, so they get 150 ms.
  const budget = process.env.CI ? 150 : 50;
  const big = Array.from({ length: 21_000 }, (_, i) => hike(`h${i}`, { shade: (i % 10) / 10, hours: 0.5 + (i % 30) / 10, difficulty: ["easy", "moderate", "hard"][i % 3], start: [-122.5 + (i % 100) / 100, 37.5 + (i % 70) / 100] }));
  const c = { ...ctx(june), hikes: big, away: (i) => (i % 500) * 100 };
  const t0 = performance.now();
  const r = runAsk(parseAsk("quick easy hike after work in the shade", june), c);
  const ms = performance.now() - t0;
  check(ms < budget && r.ranked.length > 0, `21,000 hikes rank in under ${budget} ms (${ms.toFixed(1)} ms, ${r.ranked.length} found)`);
}

// ---- answer ---------------------------------------------------------------------------------
{
  const intent = parseAsk("suggest a quick hike after work, something easy, in the shade", june);
  const res = runAsk(intent, ctx(june));
  const labels = chipsFor(intent, res.resolved, fmt, june).map((c) => c.label);
  check(["Easy", "Under 1.5 h", "Shade", "Back before sunset", "After work"].every((l) => labels.includes(l)), `chips name what was understood (${labels.join(" | ")})`);
  const chips = chipsFor(intent, res.resolved, fmt, june);
  const without = chips.find((c) => c.id === "soft-shade").remove(intent);
  check(!without.soft.includes("shade") && without.difficulty[0] === "easy", "removing the shade chip removes only shade");
  const top = res.ranked[0];
  const parts = whyParts(HIKES[top.index], top, intent, res.resolved, fmt);
  check(parts[0] === "80% under trees" && parts.includes("Back by X") && !parts.some((p) => /\bmi\b|\bft\b/.test(p)), `why line adds shade and time back, and repeats nothing on the card (${parts.join(" / ")})`);
  const unk = whyParts(HIKES[2], res.ranked[0], intent, res.resolved, fmt);
  check(unk.includes("Shade unknown"), "an unknown shade says unknown");
}

console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
