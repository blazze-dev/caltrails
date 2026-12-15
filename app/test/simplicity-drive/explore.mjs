// Simplicity drive group: Explore's sheets, for simplicity.mjs --drive.
// From gate-2.9.mjs: its ready() and listed() waits, the "closest to you" list count, the filter
// sheet ([data-act="filters"] until .sheet .fchip shows) and the sort sheet ([data-act="sort"]
// until .sheet .option shows). Location is Mill Valley, gate-2.9's HERE_POINT.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/explore.mjs
export const context = { geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 }, permissions: ["geolocation"] };

export async function setup(ctx) {
  await ctx.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
}

const ready = (page) => page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
const listed = (page) => page.waitForFunction(() => document.querySelector(".card, .empty"), null, { timeout: 60_000 });
async function explore(page, env) {
  await page.goto(env.url());
  await ready(page);
  await listed(page);
  await page.waitForFunction(() => /closest to you/.test(document.querySelector(".list-count")?.textContent ?? ""), null, { timeout: 30_000 });
}

export const views = [
  {
    name: "explore-filters",
    run: async (page, env) => {
      await explore(page, env);
      await page.click('[data-act="filters"]');
      await page.waitForSelector(".sheet .fchip");
      await page.waitForTimeout(300);
    },
  },
  {
    name: "explore-sort",
    run: async (page, env) => {
      await explore(page, env);
      await page.click('[data-act="sort"]');
      await page.waitForSelector(".sheet .option");
      await page.waitForTimeout(300);
    },
  },
  {
    // Ask CalTrails (plan 2026-12-15): the Ask row above the results, then the answer sheet. The
    // request names no time, so it holds on any date.
    name: "explore-ask-row",
    run: async (page, env) => {
      await explore(page, env);
      await page.fill(".search-input", "easy hike under 3 miles with a view");
      await page.waitForSelector(".ask-row", { timeout: 10_000 });
      await page.waitForTimeout(300);
    },
  },
  {
    name: "explore-ask-sheet",
    run: async (page, env) => {
      await explore(page, env);
      await page.fill(".search-input", "easy hike under 3 miles with a view");
      await page.waitForSelector(".ask-row", { timeout: 10_000 });
      await page.click(".ask-row");
      await page.waitForSelector(".sheet .ask-pick");
      await page.waitForTimeout(300);
    },
  },
];
