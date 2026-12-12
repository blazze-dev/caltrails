// Checks app/src/trail/sun.ts (NOAA Solar Calculator algorithm) against astronomy-engine, a
// precise independent ephemeris (VSOP87), on every day of 2026 at four NorCal points. They must
// agree within 30 s. (SunCalc was tried first and is itself up to 2.7 min off astronomy-engine.)
//   node app/test/sun-check.mjs <path to astronomy-engine/astronomy.js>
import { createRequire } from "node:module";
import { sunTimes } from "../src/trail/sun.ts";

const Astronomy = createRequire(import.meta.url)(process.argv[2]);
const points = [
  ["Mill Valley", 37.906, -122.545],
  ["Yosemite Valley", 37.7456, -119.5885],
  ["Mount Shasta", 41.31, -122.31],
  ["Big Sur", 36.27, -121.81],
];
// Rise after 12:00 UTC and set after 06:00 UTC of the date are that local day's events in California.
const reference = (day, lat, lon, dir) =>
  Astronomy.SearchRiseSet("Sun", new Astronomy.Observer(lat, lon, 0), dir, new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), dir > 0 ? 12 : 6)), 1)
    .date;

let worst = 0;
let where = "";
let days = 0;
for (const [name, lat, lon] of points) {
  for (let doy = 0; doy < 365; doy++) {
    const local = new Date(2026, 0, 1 + doy, 12);
    const ours = sunTimes(local, lat, lon);
    for (const [label, got, dir] of [
      ["sunrise", ours.sunrise, 1],
      ["sunset", ours.sunset, -1],
    ]) {
      const diff = Math.abs(got.getTime() - reference(local, lat, lon, dir).getTime()) / 1000;
      if (diff > worst) {
        worst = diff;
        where = `${name} ${local.toDateString()} ${label}`;
      }
    }
    days++;
  }
}
const mv = sunTimes(new Date(2026, 10, 28, 12), 37.906, -122.545);
const t = (d) => d.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
console.log(
  `sun: ${days} days at ${points.length} points, worst difference from astronomy-engine ${worst.toFixed(1)} s (${where}); Mill Valley 2026-11-28 ${t(mv.sunrise)} to ${t(mv.sunset)}`,
);
process.exit(worst <= 30 ? 0 : 1);
