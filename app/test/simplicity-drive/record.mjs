// Simplicity drive group: the Record tab, idle and recording, for simplicity.mjs --drive.
// From gate-2.8.mjs: its recorderStandIn (copied below as is, lines 50 to 89, keyed by ?rec=), its
// tab() click on #tab-record, its waitPhase("ready") wait, and its recording step that waits for
// "Stop recording". Location is Mount Tamalpais, as gate-2.8 puts it.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/record.mjs
export const context = { geolocation: { latitude: 37.9235, longitude: -122.5965, accuracy: 18 }, permissions: ["geolocation"] };

// Stand-in for the native recorder, so the Record tab's states can be shown in a browser.
// ?rec=idle | recording | denied | locationoff
const recorderStandIn = () => {
  const mode = new URL(location.href).searchParams.get("rec");
  if (!mode) return;
  let recording = mode === "recording";
  const startedAt = Date.now() - 4_980_000;
  const lines = [];
  if (recording) {
    for (let i = 0; i < 2400; i++) {
      const h = 120 + i * 0.22;
      const hPa = 1013.25 * Math.pow(1 - h / 44330.77, 1 / 0.190263);
      lines.push(JSON.stringify({ t: startedAt + i * 2000, lat: 37.905 + i * 0.0000135, lon: -122.57 - i * 0.000003, alt: h + 30, acc: 4, spd: 1.1, brg: 10, hPa: +hPa.toFixed(3) }));
    }
  }
  const text = lines.length ? lines.join("\n") + "\n" : "";
  const fail = (code) => Object.assign(new Error(code), { code });
  window.__sbRecorderStandIn = {
    async start() {
      if (mode === "denied") throw fail("DENIED");
      if (mode === "locationoff") throw fail("LOCATION_OFF");
      recording = true;
      return { hikeId: "test", path: "", batteryExempt: true };
    },
    async stop() {
      recording = false;
      return { hikeId: "test", startedAt, fixes: lines.length, bytes: text.length };
    },
    async status() {
      return { recording, hikeId: recording ? "test" : null, startedAt: recording ? startedAt : null, fixes: lines.length, bytes: text.length, writeErrors: 0, lastFix: null, path: null, intervalMs: 2000, barometer: "test", batteryExempt: true, location: "precise", backgroundLocation: false };
    },
    async readSince({ byteOffset }) {
      const chunk = text.slice(byteOffset);
      return { hikeId: "test", text: chunk, lines: chunk.split("\n").length - 1, fromOffset: byteOffset, nextOffset: text.length, size: text.length, more: false };
    },
    async addListener() {
      return { remove: async () => {} };
    },
  };
};

export async function setup(ctx) {
  await ctx.addInitScript(recorderStandIn);
  await ctx.route("https://api.weather.gov/**", (r) => r.abort("internetdisconnected"));
}

const ready = (page) => page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
const tab = (page, id) => page.click(`#tab-${id}`);

export const views = [
  {
    name: "record-idle",
    run: async (page, env) => {
      await page.goto(env.url("?rec=idle"));
      await ready(page);
      await tab(page, "record");
      await page.waitForTimeout(400);
    },
  },
  {
    name: "record-recording",
    run: async (page, env) => {
      await page.goto(env.url("?rec=recording"));
      await ready(page);
      await tab(page, "record");
      await page.waitForFunction(() => document.querySelector(".rec-button")?.textContent === "Stop recording", null, { timeout: 20_000 });
      await page.waitForTimeout(400);
    },
  },
];
