// Simplicity drive group: the lists page and a list, for simplicity.mjs --drive.
// From gate-2.11.mjs: its standIn (copied below as is, lines 37 to 66), its start() helper, its
// step 6 seed of the user data document (a saved list, a list with its LONG_NAME, and Completed
// with a date, written to localStorage before a fresh start) and its [data-act="lists"] tap until
// .lists-layer .list-row shows. From gate-2.14.mjs: [data-open="saved"] until the list's cards show,
// and its seed of three curated hikes in Saved. Location is Mill Valley, as both gates put it.
//
//   node app/test/simplicity.mjs --url <app url> --drive app/test/simplicity-drive/lists.mjs
export const context = { geolocation: { latitude: 37.906, longitude: -122.545, accuracy: 25 }, permissions: ["geolocation"] };

const standIn = () => {
  const KEY = "sb.test.userdata";
  const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{"data":{},"revision":0,"savedAt":null}');
  window.__sbWrites = { ok: 0, conflicts: 0 };
  window.__sbRecorderStandIn = {
    async getUserData() {
      return read();
    },
    async setUserData({ data, expectRevision }) {
      const doc = read();
      if (expectRevision !== undefined && expectRevision !== doc.revision) {
        window.__sbWrites.conflicts++;
        throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
      }
      const next = { data, revision: doc.revision + 1, savedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(next));
      window.__sbWrites.ok++;
      return next;
    },
    async shareFile(o) {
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

const LONG_NAME = "Weekend hikes on the coast with the kids";
const start = async (page, env) => {
  await page.goto(env.url());
  await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
  await page.waitForSelector(".list-results .card", { timeout: 60_000 });
};
async function seeded(page, env) {
  await start(page, env);
  await page.evaluate(async (longName) => {
    const d = await window.__sb.exploreData;
    const curated = d.hikes.filter((h) => h.curated);
    const pick = (list, n) => list.slice(0, n).map((h, k) => ({ id: h.id, name: h.name, addedAt: 1_795_896_000_000 - k }));
    const data = {
      lists: [
        { id: "saved", name: "Saved", hikes: pick(curated, 3) },
        { id: "l-weekend", name: longName, hikes: pick(d.hikes.slice(3), 12) },
      ],
      completed: [{ hikeId: curated[3].id, name: curated[3].name, date: "2026-10-04", trackId: null, addedAt: 1 }],
    };
    localStorage.setItem("sb.test.userdata", JSON.stringify({ data, revision: 1, savedAt: null }));
  }, LONG_NAME);
  await start(page, env);
  await page.click('[data-act="lists"]');
  await page.waitForSelector(".lists-layer .list-row");
}

export const views = [
  {
    name: "lists-index",
    run: async (page, env) => {
      await seeded(page, env);
      await page.waitForTimeout(400);
    },
  },
  {
    name: "list-saved",
    run: async (page, env) => {
      await seeded(page, env);
      await page.click('[data-open="saved"]');
      await page.waitForSelector(".lists-layer .card");
      await page.waitForTimeout(400);
    },
  },
];
