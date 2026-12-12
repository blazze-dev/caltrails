// Simplicity drive group: the Map tab, the Map tab with your location, and a hike picked on the map,
// for simplicity.mjs --drive.
// From gate-2.8.mjs: tab("map") and its mapIdle() helper, and the .map-locate tap until .me-dot
// shows (location at Mount Tamalpais, gate-2.8's MOUNT_TAM). From gate-2.9.mjs: the list and map
// toggle ([data-view="map"]), its wait for the Explore map's tiles, and its pick of a result point
// clear of the map's edges, tapped until the hike's card (.map-card .card) shows over the map.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/map.mjs
export const context = { geolocation: { latitude: 37.9235, longitude: -122.5965, accuracy: 18 }, permissions: ["geolocation"] };

export async function setup(ctx) {
  await ctx.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
}

const ready = (page) => page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
const tab = (page, id) => page.click(`#tab-${id}`);
const mapIdle = (page) =>
  page.evaluate(async () => {
    const { map } = await window.__sb.mapReady;
    if (!map.loaded() || !map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
    await new Promise((r) => setTimeout(r, 300));
    if (!map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
  });
async function mapTab(page, env) {
  await page.goto(env.url());
  await ready(page);
  await tab(page, "map");
  await mapIdle(page);
}

export const views = [
  {
    name: "map",
    run: mapTab,
  },
  {
    name: "map-location",
    run: async (page, env) => {
      await mapTab(page, env);
      await page.click(".map-locate");
      await page.waitForSelector(".me-dot", { timeout: 20_000 });
      await page.evaluate(async () => {
        const { map } = await window.__sb.mapReady;
        await new Promise((r) => setTimeout(r, 800));
        if (!map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
      });
    },
  },
  {
    name: "map-hike-picked",
    run: async (page, env) => {
      await page.goto(env.url());
      await ready(page);
      await page.waitForFunction(() => document.querySelector(".card, .empty"), null, { timeout: 60_000 });
      await page.click('[data-view="map"]');
      await page.waitForTimeout(2500);
      await page.evaluate(async () => {
        const map = window.__sb.exploreMap();
        if (!map.areTilesLoaded()) await new Promise((r) => map.once("idle", r));
      });
      const point = await page.evaluate(() => {
        const map = window.__sb.exploreMap();
        const r = map.getContainer().getBoundingClientRect();
        const inside = (q) => q.x > 60 && q.x < r.width - 60 && q.y > 80 && q.y < r.height - 60;
        const all = map.queryRenderedFeatures({ layers: ["results"] });
        const f = all.find((x) => inside(map.project(x.geometry.coordinates))) ?? all[0];
        const p = f && map.project(f.geometry.coordinates);
        return p && { x: r.left + p.x, y: r.top + p.y };
      });
      if (!point) throw new Error("no hike point on the Explore map");
      await page.mouse.click(point.x, point.y);
      await page.waitForSelector(".map-card .card", { timeout: 10_000 });
      await page.waitForTimeout(300);
    },
  },
];
