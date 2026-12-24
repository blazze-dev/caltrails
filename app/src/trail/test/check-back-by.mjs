// "Back by" when the finish is today, tomorrow or later, including a start just before midnight.
//   node --experimental-strip-types app/src/trail/test/check-back-by.mjs
import { register } from "node:module";

process.env.TZ = "America/Los_Angeles";
// The app's imports carry no extension. Node needs one, and "../shared" only needs its units here.
const hook = `export async function resolve(spec, context, next) {
  if (spec === "../shared") return next("../shared/units.ts", context);
  return next(spec.startsWith(".") && !/\\.\\w+$/.test(spec) ? spec + ".ts" : spec, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`);
const { backByParts } = await import("../back-by.ts");

let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(got)}`}`);
};
const at = (hours, start) => backByParts({ hours, lat: 37.25, lon: -122.13, now: new Date(start) }).map((p) => p.replace(/\s/g, " "));

const today = at(2, "2026-12-23T10:00:00-08:00");
check("a finish today keeps the sunset gap", today[0] === "Back by 12:00 PM" && / before sunset$/.test(today[1]), today);
const next = at(19.5, "2026-12-23T22:20:00-08:00");
check("a finish the next day says tomorrow", next[0] === "Back by 5:50 PM tomorrow" && next[1] === "This hike runs past sunset", next);
const midnight = at(0.5, "2026-12-23T23:50:00-08:00");
check("a start just before midnight finishes tomorrow", midnight[0] === "Back by 12:20 AM tomorrow" && midnight[1] === "This hike runs past sunset", midnight);
const later = at(50, "2026-12-23T10:00:00-08:00");
check("further off names the weekday", later[0] === "Back by 12:00 PM Friday" && later[1] === "This hike runs past sunset", later);
process.exit(failed ? 1 : 0);
