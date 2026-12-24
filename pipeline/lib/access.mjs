// Trailheads and parking from the clipped extract, with a grid lookup (job 2.3: the start of a
// hike is the end nearer a trailhead or parking; job 2.5 and FORMAT.md: trailhead and parking
// within 500 m of the start).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { haversine } from "./osm.mjs";
import { run } from "./util.mjs";

const CELL = 0.01;
// Parking that is not for the public is no sign of a hike's start.
const PRIVATE = new Set(["private", "no", "customers", "residents", "permit", "restricted", "official", "police", "employees", "staff", "military", "delivery", "agricultural"]);
/** A lot anyone may leave a car in. One for the place's own visitors counts when it is a trailhead's. */
export const publicParking = (tags) => !PRIVATE.has(tags.access) && (tags.access !== "destination" || /trail ?head/i.test(tags.name ?? ""));

const unescape = (s) => (s.includes("%") ? s.replace(/%([0-9a-fA-F]+)%/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))) : s);

function tagsOf(field) {
  const tags = {};
  if (!field) return tags;
  for (const kv of field.split(",")) {
    const eq = kv.indexOf("=");
    if (eq > 0) tags[unescape(kv.slice(0, eq))] = unescape(kv.slice(eq + 1));
  }
  return tags;
}

// Read highway=trailhead and amenity=parking nodes and ways (a way becomes the mean of its
// nodes). Returns { trailheads: [{ name, point }], parking: [{ name, point }] }.
export async function readAccessPoints(osmPbf, outPbf) {
  await run("osmium", ["tags-filter", osmPbf, "nw/highway=trailhead", "nw/amenity=parking", "--overwrite", "--no-progress", "-o", outPbf]);
  if (!existsSync(outPbf)) throw new Error(`missing ${outPbf}`);
  const trailheads = [];
  const parking = [];
  const child = spawn("osmium", ["add-locations-to-ways", outPbf, "-f", "opl,add_metadata=false", "-o", "-", "--no-progress"], { stdio: ["ignore", "pipe", "inherit"] });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`osmium add-locations-to-ways exited with ${code}`))));
  });
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    const kind = line[0];
    if (kind !== "n" && kind !== "w") continue;
    const fields = line.split(" ");
    let tags = {};
    let point = null;
    let x = null;
    for (const f of fields) {
      if (f[0] === "T") tags = tagsOf(f.slice(1));
      else if (kind === "n" && f[0] === "x") x = Number(f.slice(1));
      else if (kind === "n" && f[0] === "y" && x !== null) point = [x, Number(f.slice(1))];
      else if (kind === "w" && f[0] === "N") {
        let sx = 0, sy = 0, n = 0;
        for (const p of f.slice(1).split(",")) {
          const ix = p.indexOf("x");
          const iy = p.indexOf("y");
          if (ix < 0 || iy < 0) continue;
          sx += Number(p.slice(ix + 1, iy));
          sy += Number(p.slice(iy + 1));
          n++;
        }
        if (n) point = [sx / n, sy / n];
      }
    }
    if (!point) continue;
    const entry = { name: tags.name ?? null, point: [+point[0].toFixed(6), +point[1].toFixed(6)] };
    if (tags.highway === "trailhead") trailheads.push(entry);
    else if (tags.amenity === "parking" && publicParking(tags)) parking.push(entry);
  }
  await done;
  return { trailheads, parking };
}

// Grid lookup: nearest(lon, lat, maxM) -> { name, point, m } or null.
export function pointIndex(list) {
  const cells = new Map();
  for (const p of list) {
    const key = `${Math.floor(p.point[0] / CELL)}/${Math.floor(p.point[1] / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(p);
  }
  return (lon, lat, maxM) => {
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    const reach = Math.ceil(maxM / (CELL * 111320 * Math.cos((lat * Math.PI) / 180))) ;
    let best = null;
    for (let i = cx - reach; i <= cx + reach; i++) {
      for (let j = cy - reach; j <= cy + reach; j++) {
        for (const p of cells.get(`${i}/${j}`) ?? []) {
          const m = haversine(lon, lat, p.point[0], p.point[1]);
          if (m <= maxM && (!best || m < best.m)) best = { ...p, m };
        }
      }
    }
    return best;
  };
}
