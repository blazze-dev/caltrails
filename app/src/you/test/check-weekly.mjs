#!/usr/bin/env node
// Check for app/src/you/weekly.ts: the twelve weekly bars on the You tab.
//
//   node apps/caltrails/app/src/you/test/check-weekly.mjs
import "../../live/test/ts-resolve.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.TZ = "America/Los_Angeles";
const HERE = dirname(fileURLToPath(import.meta.url));
const { weekStart, weeklyDistance, weeklyBarsHtml } = await import(join(HERE, "../weekly.ts"));
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};
const hike = (iso, distanceM, extra = {}) => ({ hikeId: iso, recording: false, startedAt: new Date(iso).getTime(), facts: { startedAt: new Date(iso).getTime(), distanceM }, ...extra });
const NOW = new Date("2026-12-12T10:00:00-08:00"); // a Saturday

check(new Date(weekStart(NOW)).getDay() === 1 && new Date(weekStart(NOW)).getHours() === 0, "a week starts on Monday at midnight");
check(weekStart(new Date("2026-12-14T00:30:00-08:00")) === new Date("2026-12-14T00:00:00-08:00").getTime(), "Monday 00:30 belongs to the week that starts that Monday");
check(weekStart(new Date("2026-12-13T23:30:00-08:00")) === new Date("2026-12-07T00:00:00-08:00").getTime(), "Sunday 23:30 belongs to the week before");

const hikes = [
  hike("2026-12-12T08:00:00-08:00", 5000), // this week
  hike("2026-12-08T08:00:00-08:00", 3000), // this week (Tuesday)
  hike("2026-12-06T08:00:00-08:00", 7000), // last week (Sunday)
  hike("2026-09-14T08:00:00-07:00", 9000), // 12 weeks back: one week too old
  hike("2026-09-21T08:00:00-07:00", 4000), // the oldest week shown, 11 weeks back
  hike("2026-12-11T08:00:00-08:00", 1000, { recording: true }), // still recording: left out
  hike("2026-12-10T08:00:00-08:00", 0, { facts: null }), // no facts: counted as a hike, no distance
];
const w = weeklyDistance(hikes, NOW);
check(w.length === 12, "twelve weeks");
check(w[11].distanceM === 8000 && w[11].hikes === 3, "this week is last: 5 km + 3 km, and a hike with no facts counts as a hike");
check(w[10].distanceM === 7000, "last week holds Sunday's hike");
check(w[0].distanceM === 4000 && new Date(w[0].start).toDateString() === "Mon Sep 21 2026", "the oldest week is 11 Mondays back");
check(w.reduce((s, x) => s + x.distanceM, 0) === 19000, "a hike 12 weeks back and one still recording are left out");
// Across the end of daylight saving time (2026-11-01), the weeks still step by Monday.
const w2 = weeklyDistance([hike("2026-10-26T12:00:00-07:00", 2000), hike("2026-11-02T12:00:00-08:00", 3000)], new Date("2026-11-04T12:00:00-08:00"));
check(w2[11].distanceM === 3000 && w2[10].distanceM === 2000, "daylight saving does not move a hike to the wrong week");

const html = weeklyBarsHtml(w, "imperial");
check((html.match(/class="you-week/g) ?? []).length === 13 - 1 + 1 - 0 || (html.match(/data-week=/g) ?? []).length === 12, "twelve bars drawn");
check(/height:100%/.test(html) && /you-week-now/.test(html), "the longest week is full height and this week is marked");
check(weeklyBarsHtml(weeklyDistance([], NOW), "imperial") === "", "no hikes, no chart");
check(weeklyBarsHtml(weeklyDistance([hike("2026-12-12T08:00:00-08:00", 0)], NOW), "imperial") === "", "hikes without distance, no chart");
check(/aria-label="Distance each week, the last 12 weeks\. This week [^"]+\. Best week/.test(html), "the chart says its numbers in words");
check(/mi/.test(html) && /km/.test(weeklyBarsHtml(w, "metric")), "the figures follow the units");
console.log(failed ? `${failed} FAILED` : "all pass");
process.exit(failed ? 1 : 0);
