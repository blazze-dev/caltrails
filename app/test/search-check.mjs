// Unit tests for the app's search core (app/src/explore/search-index.ts), one block per rule,
// on small made-up hike lists, then two checks on a real search file if one is given.
//   node app/test/search-check.mjs [norcal-search.json]
import { readFileSync } from "node:fs";
import { readSearch } from "../src/explore/search-data.ts";
import { SearchIndex, TIER, queryVariants } from "../src/explore/search-index.ts";

let failed = 0;
let passed = 0;
const check = (label, ok, detail = "") => {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${label} ${detail}`);
  }
};
const hike = (name, more = {}) => ({ name, park: null, curated: false, longTrail: false, start: [-122.5, 37.9], ...more });
const index = (list) => new SearchIndex(list.map((h, i) => ({ id: `h${i}`, ...h })), [], []);
const names = (ix, list, q, opts) => ix.search(q, opts).hikes.map((i) => list[i].name);
const first = (list, q, opts) => names(index(list), list, q, opts)[0] ?? null;
const finds = (list, q, name) => names(index(list), list, q).includes(name);

// 1. Abbreviations fold both ways.
for (const [name, query] of [
  ["Mount Whitney Trail", "Mt. Whitney Trail"],
  ["Mount Whitney Trail", "Mt Whitney"],
  ["Mt. Tamalpais Loop", "Mount Tamalpais"],
  ["Black Mountain Trail", "Black Mtn"],
  ["Mtn View Trail", "Mountain View"],
  ["Pt Reyes Lighthouse", "Point Reyes"],
  ["Point Lobos Loop", "Pt. Lobos"],
  ["St Helena Summit", "Saint Helena"],
  ["Saint Mary's Trail", "St Mary"],
  ["Fort Ross Trail", "Ft Ross"],
  ["Ft. Funston Beach", "Fort Funston"],
  ["Lk Tahoe Shore", "Lake Tahoe"],
  ["Lake Lagunitas Loop", "Lk Lagunitas"],
]) {
  check(`abbreviation: "${query}" finds "${name}"`, finds([hike(name), hike("Other Path")], query, name));
}
check("abbreviation: whole name tier", index([hike("Mount Whitney Trail")]).search("Mt. Whitney Trail").tiers[0] === TIER.whole);

// 1b. Letters outside plain Latin are words too (design plan B7).
for (const [name, query] of [
  ["Đà Lạt Pine Hill", "da lat"],
  ["Đà Lạt Pine Hill", "Đà Lạt"],
  ["Łódź Park Loop", "lodz"],
  ["Ørsted Ridge", "orsted"],
  ["Straße am See", "strasse"],
  ["Ακρόπολη Trail", "ακροπολη"],
  ["Эльбрус Trail", "эльбрус"],
  ["富士山 御殿場ルート", "富士山"],
  ["جبل طويق Trail", "جبل طويق"],
]) {
  check(`script: "${query}" finds "${name}"`, finds([hike(name), hike("Other Path")], query, name));
}

// 2. Singular and plural are one word; words ending in -ss, -us, -is stay whole.
for (const [name, query] of [
  ["Vernal Fall", "Vernal Falls"],
  ["Yosemite Falls Trail", "Yosemite Fall"],
  ["Lakes Basin Loop", "Lake Basin"],
  ["Twin Lake", "Twin Lakes"],
  ["Tall Trees Grove", "Tall Tree Grove"],
  ["Cathedral Peaks Trail", "Cathedral Peak"],
  ["Pine Beaches", "Pine Beach"],
  ["Ross Trail", "Ross"],
  ["Davis Lake", "Davis"],
]) {
  check(`plural: "${query}" finds "${name}"`, finds([hike(name), hike("Other Path")], query, name));
}
// Plural folding gives the singular and the plural the same results, nothing more: a query word
// still matches the start of a word, so "Falls" also finds "Fallen" by prefix, as "Fall" does.
{
  const list = [hike("Bridalveil Fall"), hike("Rainbow Falls"), hike("Fallen Leaf Lake"), hike("Glass Mountain"), hike("Fall Creek")];
  const ix = index(list);
  const set = (q) => JSON.stringify(names(ix, list, q).sort());
  check('plural: "Falls" and "Fall" find exactly the same hikes', set("Falls") === set("Fall"), `${set("Falls")} vs ${set("Fall")}`);
  check('plural: words ending in -ss stay whole ("Glass" finds "Glass Mountain", "Glas" too)', finds(list, "Glass", "Glass Mountain") && finds(list, "Glas", "Glass Mountain"));
  check('plural: "Falls" keeps prefix matches as "Fall" does ("Rainbow Falls" and "Fallen Leaf Lake" both found)', finds(list, "Falls", "Rainbow Falls") && finds(list, "Falls", "Fallen Leaf Lake"));
}

// 3. Generic words never stop a match; a bracketed part is its own query too.
check('generic: "Fern Canyon Loop Trail" finds "Fern Canyon Loop"', finds([hike("Fern Canyon Loop")], "Fern Canyon Loop Trail", "Fern Canyon Loop"));
check(
  'generic: "Condor Gulch Trail to High Peaks Trail Loop" finds "Condor Gulch to High Peaks Loop"',
  finds([hike("Condor Gulch to High Peaks Loop")], "Condor Gulch Trail to High Peaks Trail Loop", "Condor Gulch to High Peaks Loop"),
);
check('generic: "Hike to the Top of Mount Diablo" finds "Mount Diablo Summit"', finds([hike("Mount Diablo Summit")], "Hike to the Top of Mount Diablo", "Mount Diablo Summit"));
check('generic: other words still have to match ("Fern Canyon Trail" never finds "Fern Lake")', !finds([hike("Fern Lake")], "Fern Canyon Trail", "Fern Lake"));
check('generic: a query of only generic words needs them all ("loop trail")', finds([hike("Loop Trail"), hike("Ridge Trail")], "loop trail", "Loop Trail") && !finds([hike("Ridge Trail")], "loop trail", "Ridge Trail"));
check("generic: a full match outranks one that skips a generic word", first([hike("Ocean View"), hike("Ocean View Trail")], "Ocean View Trail") === "Ocean View Trail");
check(
  "brackets: variants are the text, the name without the part, and the part",
  JSON.stringify(queryVariants("Mist Trail (Top of Vernal Fall)")) === JSON.stringify(["Mist Trail  Top of Vernal Fall ", "Mist Trail", "Top of Vernal Fall"]),
);
check('brackets: "Mist Trail (Top of Vernal Fall)" finds "Vernal Fall"', finds([hike("Vernal Fall"), hike("Panorama Trail")], "Mist Trail (Top of Vernal Fall)", "Vernal Fall"));
check(
  'brackets: "Alamere Falls (from Palomarin Trailhead)" finds "Alamere Falls"',
  finds([hike("Alamere Falls"), hike("Palomarin Beach")], "Alamere Falls (from Palomarin Trailhead)", "Alamere Falls"),
);

check(
  "brackets: the best tier on any variant ranks first (whole name, then name start: the name without the part before the part alone)",
  JSON.stringify(names(index([hike("Lands End Trail"), hike("Coastal Trail"), hike("Coastal Trail at Lands End")]), [hike("Lands End Trail"), hike("Coastal Trail"), hike("Coastal Trail at Lands End")], "Coastal Trail (Lands End)")) ===
    JSON.stringify(["Coastal Trail", "Coastal Trail at Lands End", "Lands End Trail"]),
);
check(
  "brackets: in the same tier, the name without the part before the part alone",
  JSON.stringify(names(index([hike("Lands End"), hike("Coastal Trail")]), [hike("Lands End"), hike("Coastal Trail")], "Coastal Trail (Lands End)")) === JSON.stringify(["Coastal Trail", "Lands End"]),
);

// 4. Exact beats partial; curated breaks ties within a tier; park or typo matches never outrank a
// name match.
const trees = [hike("Tall Trees Trail"), hike("Tall Trees Grove", { curated: true })];
check('tier first: "Tall Trees Trail" puts the exact index name first', first(trees, "Tall Trees Trail") === "Tall Trees Trail");
check('curated ties: "Tall Trees Trail (Tall Trees Grove)" puts curated "Tall Trees Grove" first (both whole names)', first(trees, "Tall Trees Trail (Tall Trees Grove)") === "Tall Trees Grove");
check('tier first: exact index "Mist Trail" beats curated "Mist Falls" for "Mist Trail"', first([hike("Mist Falls", { curated: true }), hike("Mist Trail")], "Mist Trail") === "Mist Trail");
check(
  'tier first: exact index "Tomales Point Trail" beats a curated name that only starts with it',
  first([hike("Tomales Point Trail to Pierce Ranch", { curated: true }), hike("Tomales Point Trail")], "Tomales Point Trail") === "Tomales Point Trail",
);
check(
  'tier first: "Yosemite Falls Trail" puts the hike with every word before one that skips a word',
  first([hike("Lower Yosemite Fall", { curated: true }), hike("Yosemite Falls Trail")], "Yosemite Falls Trail") === "Yosemite Falls Trail",
);
const tok = [hike("Tokopah Falls Trail"), hike("Tokopah Falls", { curated: true })];
check('tier first: "Tokopah Falls" puts the whole-name curated hike first', first(tok, "Tokopah Falls") === "Tokopah Falls");
check('curated ties: two whole-name matches put the curated one first', first([hike("Coastal Trail"), hike("Coastal Trail", { curated: true, start: [-123, 38] })], "Coastal Trail") === "Coastal Trail" &&
  index([hike("Coastal Trail"), hike("Coastal Trail", { curated: true })]).search("Coastal Trail").hikes[0] === 1);
const parkOnly = [hike("Bear Valley Trail"), hike("Ridge Walk", { curated: true, park: "Bear Valley Open Space" })];
check("curated: a park-only match never outranks a name match", first(parkOnly, "Bear Valley") === "Bear Valley Trail");
const typoOnly = [hike("Tennessee Valley Trail"), hike("Tenaya Lake Trail", { curated: true })];
check("curated: a typo match never outranks a name match", first(typoOnly, "Tennessee") === "Tennessee Valley Trail");
check(
  "nearer: equal matches rank by distance from `near`",
  first([hike("Coastal Trail", { start: [-124, 40] }), hike("Coastal Trail", { start: [-122.5, 37.8], park: "near" })], "Coastal Trail", { near: [-122.5, 37.8] }) === "Coastal Trail" &&
    index([hike("Coastal Trail", { start: [-124, 40] }), hike("Coastal Trail", { start: [-122.5, 37.8] })]).search("Coastal Trail", { near: [-122.5, 37.8] }).hikes[0] === 1,
);
check("long trails come after every hike", first([hike("Pacific Crest Trail", { longTrail: true }), hike("Pacific Crest Overlook")], "Pacific Crest") === "Pacific Crest Overlook");

// 5. A real search file, when given: "tenn" puts Tennessee Valley Trail first.
const file = process.argv[2];
if (file) {
  const { hikes, parks } = readSearch(JSON.parse(readFileSync(file, "utf8")));
  const real = new SearchIndex(hikes, [], parks);
  const top = real.search("tenn", { near: [-122.545, 37.906] }).hikes.slice(0, 3).map((i) => hikes[i].name);
  check('real file: "tenn" puts Tennessee Valley Trail first', top[0] === "Tennessee Valley Trail", JSON.stringify(top));
}

console.log(`search: ${passed} of ${passed + failed} checks pass`);
process.exit(failed ? 1 : 0);
