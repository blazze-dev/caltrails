// Simplicity drive group: the region pack's own screen while it copies, on Explore and on the Map
// tab, for simplicity.mjs --drive.
// From gate-2.8.mjs: its CDP Network.emulateNetworkConditions throttle on a fresh profile, the
// wait for phase "copying" with bytes done, and tab("map") for map-copying. The small-pack values
// (0.25 MB/s, 2 MB done) are the capture agent's scratchpad copy (gate-2.8.small.mjs); once copying,
// the throttle drops to 20 kB/s so the copy is still running while every width and theme is measured.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/packs.mjs
export const context = { geolocation: { latitude: 37.9235, longitude: -122.5965, accuracy: 18 }, permissions: ["geolocation"] };

async function copying(page, env) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: 0.25e6, uploadThroughput: -1 });
  await page.goto(env.url("?rec=idle"));
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "copying" && window.__sb.packs.state.done > 2e6, null, { timeout: 120_000 });
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: 0.02e6, uploadThroughput: -1 });
}

// A measure taken after the copy finished would be a different screen: say so instead.
const still = (page) =>
  page.evaluate(() => {
    if (window.__sb.packs.state.phase !== "copying") throw new Error(`the copy ended (${window.__sb.packs.state.phase}) before this measure`);
  });

export const views = [
  {
    name: "pack-copying",
    run: async (page, env) => {
      await copying(page, env);
      await page.waitForTimeout(400);
    },
    prepare: still,
  },
  {
    name: "pack-copying-map",
    run: async (page, env) => {
      await copying(page, env);
      await page.click("#tab-map");
      await page.waitForTimeout(400);
    },
    prepare: still,
  },
];
