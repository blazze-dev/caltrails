#!/usr/bin/env node
// A kept forecast still shows, with its age, on the trail page. The one-line "Back by" answer and
// Ask CalTrails show no age, so they read only a forecast fetched in the last 12 hours.
//
//   node --experimental-strip-types app/src/trail/test/check-weather.mjs
import { recentPeriods } from "../weather.ts";

let failed = 0;
const check = (ok, label) => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}`);
};

const HOUR = 3_600_000;
const now = Date.UTC(2026, 11, 22, 18);
const kept = (state, age) => ({ state, reason: "offline", forecast: { fetchedAt: now - age, periods: [{ name: "Today", rainChance: 20 }] } });

check(recentPeriods(kept("fresh", 0), now)[0]?.rainChance === 20, "a fresh forecast is used");
check(recentPeriods(kept("cached", 11 * HOUR), now)[0]?.rainChance === 20, "a forecast kept 11 hours is used");
check(recentPeriods(kept("cached", 13 * HOUR), now).length === 0, "a forecast kept 13 hours is left out");
check(recentPeriods(kept("cached", 5 * 24 * HOUR), now).length === 0, "a forecast kept 5 days is left out");
check(recentPeriods({ state: "offline" }, now).length === 0, "no forecast gives no periods");
check(recentPeriods(null, now).length === 0, "a forecast not loaded yet gives no periods");

console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
