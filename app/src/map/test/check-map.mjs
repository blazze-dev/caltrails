// The Map tab's two rules that need no browser: a park is found whatever order or number its
// words are typed in, and a tap takes the trails within reach, closest first.
//   node --experimental-strip-types app/src/map/test/check-map.mjs
import { readFileSync } from "node:fs";
import { PALETTE } from "../../../style/style.ts";
import { SearchIndex } from "../../explore/search-index.ts";
import { TAP_REACH, hikesForLines, segmentDistance } from "../tap.ts";

let failed = 0;
const check = (label, ok) => {
  if (!ok) failed++;
  if (!ok) console.log(`FAIL ${label}`);
};

const park = (name, hikes) => ({ id: name, name, hikes });
const index = new SearchIndex([], [], [park("Portola Redwoods State Park", 90), park("Big Basin Redwoods State Park", 40), park("Butano State Park", 70)]);
for (const q of ["redwood basin state park", "basin redwoods", "park big basin", "big basin redwoods state parks"])
  check(`"${q}" lists Big Basin first`, index.search(q).parks[0]?.name === "Big Basin Redwoods State Park");

check("distance to a segment's middle", segmentDistance({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }) === 3);
check("distance past a segment's end", segmentDistance({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 }) === 5);
check("reach is 24 px", TAP_REACH === 24);

const hike = (id, name, lon, mergedIds) => ({ id, name, bbox: [lon, 37, lon + 0.01, 37.01], mergedIds });
const hikes = [hike("a", "Ridge Trail", -123), hike("b", "Ridge Trail", -122), hike("c", "Loop", -122, ["old"]), hike("d", "Four", -122)];
const line = (hikeId, name = null) => ({ hikeId, name, distance: 0 });
const at = { lng: -121.995, lat: 37.005 };
const got = (lines) => hikesForLines(lines, hikes, at).join();
check("by hike_id, closest first", got([line("c"), line("a")]) === "2,0");
check("by a merged id", got([line("old")]) === "2");
check("by name and box", got([line(null, "ridge trail")]) === "1");
check("listed once", got([line("c"), line("c")]) === "2");
check("three at most", got([line("a"), line("b"), line("c"), line("d")]) === "0,1,2");
check("an unnamed path is nothing", got([line(null)]) === "");

// A card's difficulty mark is the colour of its line on the map, in Trailhead light and dark.
const [light, dark] = readFileSync(new URL("../../style.css", import.meta.url), "utf8").split("prefers-color-scheme: dark");
for (const [scheme, css] of [["light", light], ["dark", dark]])
  for (const k of ["easy", "moderate", "hard", "unrated"]) {
    const name = `--diff-${k === "unrated" ? "unknown" : k}`;
    const got = css.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    check(`${scheme} ${name} ${got} matches the map's ${PALETTE[scheme].trail[k]}`, got === PALETTE[scheme].trail[k]);
  }

console.log(failed ? `map: ${failed} checks failed` : "map: all checks pass");
process.exit(failed ? 1 : 0);
