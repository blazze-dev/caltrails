#!/usr/bin/env node
// Check for app/src/you/pace-bar.ts: the bar for a split's pace on the hike page.
//
//   node apps/caltrails/app/src/you/test/check-pace-bar.mjs
import "../../live/test/ts-resolve.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { paceBar } = await import(join(HERE, "../pace-bar.ts"));
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};
const split = (index, distanceM, movingS, partial = false) => ({ index, distanceM, movingS, elapsedS: movingS, climbM: 0, descentM: 0, partial });
const width = (html) => Number(/width:([\d.]+)%/.exec(html)?.[1]);
const MI = 1609.344;
const all = [split(1, MI, 600), split(2, MI, 720), split(3, MI, 900), split(4, 800, 400, true)];

check(width(paceBar(all[0], all, "imperial")) === 100, "the fastest split fills the cell");
check(Math.abs(width(paceBar(all[1], all, "imperial")) - 83.3) < 0.1, "a split a fifth slower is a sixth shorter (600 over 720 s)");
check(Math.abs(width(paceBar(all[2], all, "imperial")) - 66.7) < 0.1, "600 over 900 s is two thirds");
// The partial split ran 800 m in 400 s, 0.5 s/m, against 0.372 s/m for the fastest full mile.
check(Math.abs(width(paceBar(all[3], all, "imperial")) - (600 / MI / 0.5) * 100) < 0.1, "a partial split is judged by its own distance");
check(width(paceBar(split(5, MI, 100000), all, "imperial")) === 8, "a very slow split keeps a visible bar (8%)");
check(paceBar(split(6, 0, 0), all, "imperial") === '<td class="you-split-pace"></td>', "a split with no distance and no time gets an empty cell");
check(paceBar(split(7, MI, 0), all, "imperial") === '<td class="you-split-pace"></td>', "a split with no moving time gets an empty cell");
check(/aria-label="Pace [^"]+"/.test(paceBar(all[0], all, "imperial")) && /role="img"/.test(paceBar(all[0], all, "imperial")), "the bar says its pace in words for a screen reader");
check(/\/mi/.test(paceBar(all[0], all, "imperial")) && /\/km/.test(paceBar(all[0], all, "metric")), "the label follows the units");
console.log(failed ? `${failed} FAILED` : "all pass");
process.exit(failed ? 1 : 0);
