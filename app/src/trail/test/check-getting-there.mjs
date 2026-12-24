// The parking wording on the hike page, and old hike ids resolving after records are merged.
//   node --experimental-strip-types app/src/trail/test/check-getting-there.mjs
import { currentId, hikeIndex, readSearch } from "../../explore/search-data.ts";
import { gettingThere } from "../getting-there.ts";

let failed = 0;
const check = (name, ok) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
};
const start = [-122.15, 37.3];
const lot = [-122.151, 37.301];
const say = (more) => gettingThere({ start, parking: null, nearestLot: null, ...more }, (m) => `${Math.round(m)} m`, () => 140);

const near = say({ parking: { name: null, point: lot, distM: 60, via: "near" } });
check("an unnamed lot is a Parking area", near.name === "Parking area" && near.detail === "60 m from the start" && near.target === lot);
const walk = say({ parking: { name: "North Lot", point: lot, distM: 1300, via: "trail" } });
check("trail parking says the walk and is never at the trailhead", walk.detail === "1300 m walk to the start" && !/trailhead/i.test(JSON.stringify(walk)));
check("an older pack's parking gets a measured distance", say({ parking: { name: "Lot", point: lot, distM: null, via: null } }).detail === "140 m from the start");
const far = say({ nearestLot: { name: null, point: lot, distM: 4000 } });
check("no parking says so, then the nearest lot", far.missing === "No parking mapped at this start" && far.detail.includes("4000 m") && far.directions === "Directions to that lot");
const none = say({});
check("with no lot, Directions says it points at the start", none.target === start && none.directions === "Directions to the start");

const record = (id, more) => ({ id, name: id, start, bbox: [0, 0, 1, 1], km: 1, detail: [0, 1], ...more });
const { hikes } = readSearch({ format: 1, hikes: [record("w1", { mergedIds: ["w2", "w3"] }), record("w4")], parks: [] });
check("an old id finds the merged record", hikeIndex(hikes).get("w3") === 0 && currentId("w2") === "w1" && currentId("w4") === "w4");
check("older packs read with nothing merged and no nearest lot", hikes[1].mergedIds.length === 0 && hikes[1].nearestLot === null);
const [shut, open] = readSearch({ format: 1, hikes: [record("w5", { closedKm: 1.9 }), record("w6")], parks: [] }).hikes;
check("a part-closed hike carries its length, and others carry nothing", shut.closedKm === 1.9 && open.closedKm === null);
process.exit(failed ? 1 : 0);
