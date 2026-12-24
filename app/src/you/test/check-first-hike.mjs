// What the first real hike asked for, in Node: milestone wording, the share card's figures and
// route fit, dates without a weekday, the recording named after its hike, and voice off by
// default for a new install and an updated one. Every track here is made up.
//   node --experimental-strip-types app/src/you/test/check-first-hike.mjs
import { register } from "node:module";

// As live/test/ts-resolve.mjs, and a folder import ("../shared") is its index, as Vite reads it.
register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier.startsWith(".") && !/\\.(mjs|js|ts|json)$/.test(specifier)) {
    try { return await next(specifier + ".ts", context); } catch { return next(specifier + "/index.ts", context); }
  }
  return next(specifier, context);
}`),
);

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

// A made-up phone: user data with one Completed entry under an id since merged away, and the
// photo marks of two recordings.
const reads = [];
const mark = (t, file) => ({ kind: "photo", t, lat: 37.8, lon: -122.5, acc: 5, alt: null, name: "Photo 1", file });
globalThis.__sbRecorderStandIn = {
  async getUserData() {
    return { data: { completed: [{ hikeId: "w-old", name: "Fern Trail", date: "2026-12-23", trackId: "t2", addedAt: 1 }] }, revision: 1, savedAt: 1 };
  },
  async readMarks({ hikeId }) {
    reads.push(hikeId);
    return { marks: hikeId === "t1" ? [mark(100, "/made-up/a.jpg")] : hikeId === "t2" ? [mark(300, "/made-up/b.jpg"), { ...mark(900, "/x"), kind: "waypoint" }] : [] };
  },
};

const { crossingTitle } = await import("../html.ts");
const { cardFigures, fitLines } = await import("../share-image.ts");
const { longWhen, shortWhen, titleOf, rememberMatch } = await import("../data.ts");
const { DEFAULT_SETTINGS, normalizeSettings } = await import("../../shared/settings.ts");

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};
const plain = (s) => s.replace(/\s/g, " ");

const title = (series, n) => plain(crossingTitle({ series, n }, "imperial"));
check(title("distance", 10) === "10 mi in total", `milestone: ${title("distance", 10)}`);
check(title("hikes", 1) === "Your first hike" && title("hikes", 10) === "10 hikes in total", "milestone: the first hike, then hikes in total");
check(title("climb", 1000) === "1,000 ft climbed in total", `milestone: ${title("climb", 1000)}`);

const card = { title: "Fern Trail", place: null, lines: [], km: 3, climbM: null, timeS: null, dateMs: null };
check(cardFigures(card).map((f) => f.label).join() === "Distance", "card: an unknown climb or time is left out");
const box = { x: 0, y: 0, w: 1000, h: 500 };
const [line] = fitLines([[[-122.5, 37.8], [-122.49, 37.81]]], box, 50);
check(line.every(([x, y]) => x >= 49.9 && x <= 950.1 && y >= 49.9 && y <= 450.1) && line[1][1] < line[0][1], "card: the route stays in its box, north up");

const at = new Date(2026, 11, 23, 15, 32).getTime();
check(/^December 23, 2026 at /.test(plain(longWhen(at))) && /^Dec 23 at /.test(plain(shortWhen(at))), `date: ${plain(longWhen(at))}`);

// One made-up hike line and a walk along it.
const coords = [[-122.5, 37.8], [-122.495, 37.8]];
const encode = (points) => {
  let out = "";
  let [a, b] = [0, 0];
  const one = (v) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    out += String.fromCharCode(n + 63);
  };
  for (const [lon, lat] of points) {
    const [x, y] = [Math.round(lat * 1e5), Math.round(lon * 1e5)];
    one(x - a);
    one(y - b);
    [a, b] = [x, y];
  }
  return out;
};
const geometry = new Blob([JSON.stringify({ id: "h1", lines: [encode(coords)] })]);
const search = new Blob([JSON.stringify({ format: 1, hikes: [{ id: "h1", name: "Fern Trail", kind: "hike", park: "Made-up Park", bbox: [-122.5, 37.8, -122.495, 37.8], detail: [0, geometry.size] }] })]);
const file = async (k) => (k === "search" ? search : geometry);
const walk = coords.map(([lon, lat]) => ({ lat, lon }));
const track = { hikeId: "t1", title: null, startedAt: at, recording: false, trimStart: null, trimEnd: null };
check(/hike$/.test(titleOf(track)), `before matching: ${titleOf(track)}`);
await rememberMatch(track, walk, file);
check(titleOf(track) === "Fern Trail", `a finished recording is named after its hike: ${titleOf(track)}`);
check(titleOf({ ...track, title: "My walk" }) === "My walk", "a typed title is never changed");

const { ownPhotoFor } = await import("../own-photo.ts");
const { readSearch } = await import("../../explore/search-data.ts");
readSearch({ format: 1, parks: [], hikes: [{ id: "h1", name: "Fern Trail", start: [-122.5, 37.8], bbox: [-122.5, 37.8, -122.495, 37.8], km: 0.4, detail: [0, 1], mergedIds: ["w-old"] }] });
check((await ownPhotoFor("nowhere")) === null && reads.length === 0, "own photo: a hike never walked reads no recording");
const own = await ownPhotoFor("h1");
check(own?.takenAt === 300 && own.url.endsWith("b.jpg"), "own photo: the newest of two recordings, one Completed under a merged id");
await ownPhotoFor("w-old");
check(reads.length === 2, "own photo: asked again, under either id, nothing is read twice");

check(DEFAULT_SETTINGS.voice === false && normalizeSettings(undefined).voice === false, "voice: off for a new install");
check(normalizeSettings({ voice: true }).voice === false, "voice: a stored 'on' from before the update reads as off");
const chosen = normalizeSettings({ ...normalizeSettings({ voice: true }), voice: true });
check(chosen.voice === true && normalizeSettings(JSON.parse(JSON.stringify(chosen))).voice === true, "voice: a choice made after the update is kept");

console.log(failed ? `${failed} checks failed` : "all first-hike checks pass");
process.exit(failed ? 1 : 0);
