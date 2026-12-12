// Simplicity drive group: the trail page at the top and scrolled to its profile and its getting
// there section, and the two sheets it opens (save, mark done), for simplicity.mjs --drive.
// From gate-2.10.mjs: its standIn (copied below as is, lines 74 to 101), its start() and open()
// helpers (window.__sb.openHike, then trailState until the profile, map and route have drawn), its
// scrollTo(sel) with block "center", the weather service held offline, and the Mark done sheet
// ([data-trail="done"] until .sheet .field-input). From gate-2.11.mjs: the save sheet from the trail
// page ([data-trail="save"] until .sheet .save-row). The hike is Tennessee Valley Trail, the hike
// gate-2.10 takes first. Location is Mill Valley, gate-2.10's HOME.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/trail.mjs
export const context = { geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 }, permissions: ["geolocation"] };

// Stand-in for the native plugin's user data and share sheet, kept in localStorage.
const standIn = () => {
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  window.__sbShared = [];
  window.__sbRecorderStandIn = {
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
    async shareFile(o) {
      window.__sbShared.push(o);
      return { to: "share", fileName: o.name, uri: "content://test", bytes: o.text.length };
    },
    async status() {
      return { recording: false, hikeId: null, startedAt: null, fixes: 0, bytes: 0, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: null, batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
};

export async function setup(ctx) {
  await ctx.addInitScript(standIn);
  await ctx.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
}

const start = async (page, env) => {
  await page.goto(env.url());
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
  await page.waitForFunction(() => window.__sb.exploreData.then((d) => Boolean(d)), null, { timeout: 60_000 });
};
const open = async (page) => {
  const id = await page.evaluate(async () => {
    const d = await window.__sb.exploreData;
    return (d.hikes.find((h) => h.curated && h.name === "Tennessee Valley Trail") ?? d.hikes.find((h) => h.curated) ?? d.hikes[0]).id;
  });
  await page.evaluate((i) => window.__sb.openHike(i), id);
  await page.waitForFunction(
    (i) => {
      const s = window.__sb.trailState();
      return s && s.id === i && s.profilePoints > 1 && s.mapLoaded && s.routeRendered > 0;
    },
    id,
    { timeout: 60_000 },
  );
  await page.waitForSelector(".wx-list, .wx .trail-msg", { timeout: 30_000 }).catch(() => {});
};
const scrollTo = (page, sel) => page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: "center" }), sel);
const top = (page) => page.evaluate(() => document.querySelector(".trail-scroll")?.scrollTo(0, 0));
const at = (sel) => ({
  run: async (page, env) => {
    await start(page, env);
    await open(page);
    await scrollTo(page, sel);
    await page.waitForTimeout(300);
  },
  prepare: (page) => scrollTo(page, sel),
});

export const views = [
  {
    name: "trail-top",
    run: async (page, env) => {
      await start(page, env);
      await open(page);
      await top(page);
    },
    prepare: top,
  },
  { name: "trail-profile", ...at(".profile-chart") },
  { name: "trail-getting-there", ...at(".place-list") },
  {
    name: "trail-save-sheet",
    run: async (page, env) => {
      await start(page, env);
      await open(page);
      await page.click('[data-trail="save"]');
      await page.waitForSelector(".sheet .save-row");
      await page.waitForTimeout(300);
    },
  },
  {
    name: "trail-mark-done-sheet",
    run: async (page, env) => {
      await start(page, env);
      await open(page);
      await page.click('[data-trail="done"]');
      await page.waitForSelector(".sheet .field-input");
      await page.waitForTimeout(300);
    },
  },
];
