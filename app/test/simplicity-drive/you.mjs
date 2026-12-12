// Simplicity drive group: the You tab in the real app with fixture hikes, a hike page at its top and
// at its profile, and Settings at its top and at its theme list, for simplicity.mjs --drive.
// From app/src/you/test/gate-2.14.mjs: its standIn (copied below as is, lines 89 to 131: user data
// in localStorage, tracks from fixture/tracks.json beside the app), its start() and tab() helpers,
// window.__sbYou.open("20261126-091012") for the hike page, and .you-open-settings until
// .you-settings .you-radio shows. From app/src/you/test/gate-2.13.mjs: its settle() on the You
// tab's idle and maps, and the hike page scrolled to .you-profile-section with block "start".
// gate-2.14 plays a recording in progress for its Record screens; here status() says none, so the
// You tab shows as it does between hikes.
//
// The app must have fixture/tracks.json beside it, made by app/src/you/test/fixtures.mjs
// makeFixtures() as gate-2.14 step 2 makes it.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/you.mjs
export const context = { geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 }, permissions: ["geolocation"] };

// The plugin's stand-in: lane A's surface (user data in localStorage, the recorder) and lane Y's
// (tracks from the fixture), plus the units trace.
const standIn = ({ recordingId }) => {
  globalThis.__sbUnitsTrace = new Set();
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  let fixture = null;
  const tracks = async () => (fixture ??= (await (await fetch("fixture/tracks.json")).json()).tracks);
  const find = async (id) => (await tracks()).find((t) => t.summary.hikeId === id);
  const startedAt = Date.now() - 3_600_000;
  globalThis.__sbRecorderStandIn = {
    async getUserData() {
      return read();
    },
    async setUserData({ data, expectRevision }) {
      const doc = read();
      if (expectRevision !== undefined && expectRevision !== doc.revision) throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
      const next = { data, revision: doc.revision + 1, savedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    },
    async listTracks() {
      return { tracks: (await tracks()).map((t) => ({ ...t.summary })), trash: [] };
    },
    async readSince({ byteOffset = 0, hikeId }) {
      const t = await find(hikeId ?? recordingId);
      const text = (t?.text ?? "").slice(byteOffset);
      return { hikeId, text, lines: text.split("\n").length - 1, fromOffset: byteOffset, nextOffset: byteOffset + text.length, size: byteOffset + text.length, more: false };
    },
    async status() {
      return { recording: true, hikeId: recordingId, startedAt, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
};

export async function setup(ctx) {
  await ctx.addInitScript(standIn, { recordingId: null });
  await ctx.addInitScript(() => {
    globalThis.__sbRecorderStandIn.status = async () => ({ recording: false, hikeId: null, startedAt: null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false });
  });
  await ctx.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
}

const HIKE = "20261126-091012"; // the Tennessee Valley walk in the fixture, gate-2.14's hike page
const settle = async (page) => {
  await page.waitForFunction(() => document.querySelector(".panel-you")?.dataset.ready === "true", null, { timeout: 60_000 });
  await page.evaluate(() => window.__sbYou?.idle());
  await page.waitForTimeout(350);
  await page.evaluate(() => window.__sbYouMapsIdle?.());
  await page.waitForTimeout(150);
};
async function you(page, env) {
  await page.goto(env.url());
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 900_000 });
  await page.waitForSelector(".list-results .card", { timeout: 60_000 });
  await page.click("#tab-you");
  await settle(page);
}
async function hike(page, env) {
  await you(page, env);
  await page.evaluate((id) => window.__sbYou.open(id), HIKE);
  await page.waitForSelector(".you-stats[data-hike]");
  await settle(page);
}
async function settings(page, env) {
  await you(page, env);
  await page.click(".you-open-settings");
  await page.waitForSelector(".you-settings:not([hidden]) .you-radio");
  await page.waitForTimeout(300);
}
const scrollTo = (page, sel) => page.evaluate((q) => document.querySelector(q)?.scrollIntoView({ block: "start" }), sel);

export const views = [
  { name: "you-app-list", run: you },
  { name: "you-hike", run: hike },
  {
    name: "you-hike-profile",
    run: async (page, env) => {
      await hike(page, env);
      await scrollTo(page, ".you-profile-section");
      await page.waitForTimeout(300);
    },
    prepare: (page) => scrollTo(page, ".you-profile-section"),
  },
  {
    name: "you-trim-sheet",
    run: async (page, env) => {
      await hike(page, env);
      await page.click(".you-trim");
      await page.waitForSelector(".you-nudge");
      await page.waitForTimeout(300);
    },
  },
  { name: "settings", run: settings },
  {
    name: "settings-theme-list",
    run: async (page, env) => {
      await settings(page, env);
      await scrollTo(page, "#you-set-theme");
      await page.waitForTimeout(300);
    },
    prepare: (page) => scrollTo(page, "#you-set-theme"),
  },
];
