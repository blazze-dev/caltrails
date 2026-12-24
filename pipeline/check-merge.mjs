#!/usr/bin/env node
// Unit checks for merging duplicate hikes and finding parking, on made-up data.
import { baseName, mergeCandidates } from "./lib/merge.mjs";
import { closedMetres, collectHikes } from "./lib/hikes.mjs";
import { publicParking } from "./lib/access.mjs";
import { judge } from "./lib/scenery.mjs";
import { splitNames } from "./lib/osm.mjs";
import { parkingFinder } from "./lib/parking.mjs";
import { labelPoint, inPolygon, parkType } from "./lib/parks.mjs";

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};

const way = (id, ids, coords) => ({ id, ids, coords, tags: {} });
const item = (id, name, park, w) => ({ hike: { id, name, source: id[0] === "r" ? "route" : "trail", ways: [w.id] }, wayList: [w], park });
const a = way(1, [1, 2], [0, 0, 0.005, 0]);
const b = way(2, [2, 3], [0.005, 0, 0.01, 0]);
const far = way(3, [8, 9], [0.1, 0, 0.105, 0]);
const { items, groups } = mergeCandidates([item("w2", "Summit Loop", "P", b), item("w1", "Summit Loop Trail", "P", a), item("w3", "Summit Trail", "P", far), item("w4", "Summit Trail", "Q", b), item("w5", "Summit Ridge Trail", "P", a)]);
check(baseName("Michael's Summit Loop Trail") === "michael s summit", "base name drops Trail and Loop");
check(groups.length === 1 && groups[0].id === "w1" && items.length === 4, "only touching names in one park merge");
const one = items.find((i) => i.hike.mergedIds);
check(one.hike.mergedIds.join() === "w2" && one.wayList.length === 2 && one.hike.lines.length === 1, "the merged hike keeps both ways and the old id");

// A straight trail 4 km long, east along the equator, a vertex every 0.009 degrees (about 1 km).
const n = 5;
const degree = new Uint32Array(n);
const graph = (() => {
  const g = { header: { box: [-0.1, -0.1, 0.1, 0.1] }, V: n, E: n - 1 };
  g.vertexLon = Int32Array.from({ length: n }, (_, i) => i * 9000);
  g.vertexLat = new Int32Array(n);
  g.edgeFrom = Uint32Array.from({ length: n - 1 }, (_, i) => i);
  g.edgeTo = Uint32Array.from({ length: n - 1 }, (_, i) => i + 1);
  g.edgeLength = new Float32Array(n - 1).fill(1001);
  g.edgeGeom = new Uint32Array(n);
  g.geometry = new Uint8Array(0);
  for (let e = 0; e < n - 1; e++) degree[e]++, degree[e + 1]++;
  g.adjStart = new Uint32Array(n + 1);
  for (let v = 0; v < n; v++) g.adjStart[v + 1] = g.adjStart[v] + degree[v];
  const fill = g.adjStart.slice(0, n);
  g.adj = new Uint32Array(g.adjStart[n]);
  for (let e = 0; e < n - 1; e++) (g.adj[fill[e]++] = e), (g.adj[fill[e + 1]++] = e);
  return g;
})();
const lotAt = (lon, m) => ({ name: "Lot", point: [lon, 0], m });
const finder = (lot) => parkingFinder(graph, [lot], (lon, lat, max) => {
  const m = Math.abs(lot.point[0] - lon) * 111320;
  return m <= max ? { ...lot, m } : null;
});
const near = finder(lotAt(0.002))([0, 0]);
check(near.parking?.via === "near" && near.parking.distM === 223 && near.nearestLot === null, "a lot within 500 m is near");
const trail = finder(lotAt(0.018))([0, 0]);
check(trail.parking?.via === "trail" && Math.abs(trail.parking.distM - 2002) < 5, `a lot 2 km along the trail is by trail (${trail.parking?.distM} m)`);
const beyond = finder(lotAt(0.036))([0, 0]);
check(beyond.parking === null && beyond.nearestLot?.distM === 4008, "a lot 4 km away is only the nearest lot");

const named = (id, ids, name) => ({ id, ids, coords: ids.flatMap((n) => [n / 1000, 0]), tags: splitNames({ highway: "path", name }) });
const many = [named(1, [1, 2], "Sea Trail;Toll Road"), named(2, [2, 3], "Sea Trail"), named(3, [1, 4], "Toll Road"), named(4, [10, 11], "Elm;Oak"), named(5, [20, 21], "Ash;Sea Trail")];
const found = collectHikes({ ways: new Map(many.map((w) => [w.id, w])), relations: new Map() }).hikes;
const of = (name) => found.filter((h) => h.name === name).map((h) => `${h.id}:${h.ways.join("+")}`).join(" ");
check(of("Toll Road") === "w3:1+3" && of("Sea Trail") === "w2:1+2 w5:5", "a way with two names joins each trail that exists");
check(of("Elm / Oak") === "w4:4" && !found.some((h) => h.name.includes(";")) && new Set(found.map((h) => h.id)).size === found.length, "else the names are joined, never a semicolon, ids unique");

const way2 = (id, ids, tags) => ({ ...named(id, ids, `T${id}`), tags: { highway: "path", ...tags } });
const gated = [way2(1, [1, 2], { access: "no" }), way2(2, [3, 4], {}), way2(3, [4, 5], {}), way2(4, [5, 6], { access: "private" }), way2(5, [7, 8], { access: "permit" })];
const route = (id, refs) => [id, { id, tags: { route: "hiking", name: `R${id}` }, members: refs.map((ref) => ({ type: "w", ref, role: "" })) }];
const offered = collectHikes({ ways: new Map(gated.map((w) => [w.id, w])), relations: new Map([route(1, [1]), route(2, [2, 3, 4]), route(3, [5])]) });
check(offered.closed.map((r) => r.id).join() === "r1" && offered.hikes.filter((h) => h.source === "route").map((h) => h.id).join() === "r2,r3", "a closed route is not offered; partly closed and permit routes are");
check(closedMetres(gated.slice(1, 4)) > 100 && closedMetres([gated[1], gated[4]]) === 0, "closed length counts private ways, not permit ones");
check(!publicParking({ access: "police" }) && !publicParking({ access: "destination" }) && publicParking({ access: "destination", name: "Ridge Trailhead" }) && publicParking({}), "police and destination lots are not public parking");
const photo = (meta) => judge({ title: "File:Ridge view.jpg", imageinfo: [{ mime: "image/jpeg", width: 3000, height: 2000, extmetadata: meta }] });
const by = { LicenseShortName: { value: "CC BY 4.0" } };
check(photo(by) === null && photo({ ...by, Credit: { value: "Ada" } })?.author === "Ada" && photo({ LicenseShortName: { value: "CC0" } })?.author === "Unknown author", "a photo needs an author or credit when its licence asks for one");

const c = [[[0, 0], [1, 0], [1, 1], [0.8, 1], [0.8, 0.2], [0.2, 0.2], [0.2, 1], [0, 1], [0, 0]]];
const label = labelPoint(c);
check(inPolygon(label[0], label[1], c), "a park label lies inside a U-shaped outline");
check(parkType("Castle Rock State Park") === "State park" && parkType("Butano", [{ a: { Des_Tp: "SP" } }]) === "State park" && parkType("Butano") === null, "park type from name, then designation");
process.exit(failed ? 1 : 0);
