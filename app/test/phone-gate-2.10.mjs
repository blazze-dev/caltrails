// Phone half of job 2.10's gate, for the overseer's batched phone session. Unattended.
//
//   node app/test/phone-gate-2.10.mjs <out dir> [packs dir] [--curated]
//
// Assumes the app is installed from main and the pack is pushed and copied into OPFS. Online, it
// opens five hikes (the same five app/test/gate-2.10.mjs picks), checks each profile draws, the
// route draws and every number equals the search record, and waits for the last one's forecast.
// Then in airplane mode from a cold start it opens that hike again (the forecast is still shown,
// with its age) and a sixth hike never opened online (it says the forecast needs a connection).
// Screenshots light and dark. Settings it changes are put back on exit.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatDistance, formatDuration, formatElevation } from "../src/shared/units.ts";
import { adb, phoneSession, sleep } from "./phone-cdp.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const curatedOnly = process.argv.includes("--curated");
const packs = resolve(args[1] ?? join(HERE, "..", "..", "pipeline", "out", "norcal"));
const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const search = JSON.parse(readFileSync(join(packs, manifest.files.find((f) => f.kind === "search").name), "utf8"));
const geometry = readFileSync(join(packs, manifest.files.find((f) => f.kind === "geometry").name));
const hasProfile = (h) => JSON.parse(geometry.subarray(h.detail[0], h.detail[0] + h.detail[1]).toString("utf8")).profile !== null;
const HOME = [-122.545, 37.906];
const near = (h) => Math.hypot((h.start[0] - HOME[0]) * Math.cos((HOME[1] * Math.PI) / 180), h.start[1] - HOME[1]);
const pool = search.hikes.filter((h) => h.kind === "hike" && (!curatedOnly || h.curated) && hasProfile(h)).sort((a, b) => near(a) - near(b));
const picks = [];
const take = (pred) => {
  const h = pool.find((x) => pred(x) && !picks.includes(x));
  if (h) picks.push(h);
};
if (curatedOnly) pool.slice(0, 5).forEach((h) => picks.push(h));
else {
  take((h) => h.name === "Tennessee Valley Trail");
  for (const shape of ["loop", "lollipop", "point-to-point"]) take((h) => h.shape === shape && h.km >= 3 && h.km <= 15);
  take((h) => h.source === "route" && h.km >= 3);
  while (picks.length < 5) take(() => true);
}
const never = pool.find((h) => !picks.includes(h) && h.km >= 3);
const SHAPE = { loop: "Loop", lollipop: "Loop with a stem", "out-and-back": "Out and back", "point-to-point": "Point to point" };
const DIFF = { easy: "Easy", moderate: "Moderate", hard: "Hard" };
const expected = (h) => [
  formatDistance(h.km * 1000),
  h.climbM === null ? "Unknown" : formatElevation(h.climbM),
  h.timeH === null ? "Unknown" : formatDuration(h.timeH * 3600),
  DIFF[h.difficulty] ?? "Unknown",
  SHAPE[h.shape] ?? "Unknown",
];

const { OUT, result, save, connect, shot, launch } = phoneSession(args[0], "phone-gate-2.10");
const open = async (cdp, h) => {
  await cdp.evaluate(`window.__sb.openHike(${JSON.stringify(h.id)})`);
  await cdp.until(`(() => { const s = window.__sb.trailState(); return s && s.id === ${JSON.stringify(h.id)} && s.profilePoints > 1 && s.routeRendered > 0; })()`, 60_000);
};
const scroll = (cdp, sel) => cdp.evaluate(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "center" })`);

// Online.
{
  await launch();
  const cdp = await connect();
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 120_000, 100);
  result.hikes = [];
  for (const h of picks) {
    await open(cdp, h);
    const shown = await cdp.evaluate("[...document.querySelectorAll('.trail-stats dd')].map((e) => e.textContent)");
    const state = await cdp.evaluate("window.__sb.trailState()");
    result.hikes.push({ id: h.id, name: h.name, numbersMatch: JSON.stringify(shown) === JSON.stringify(expected(h)), shown, profilePoints: state.profilePoints, routeRendered: state.routeRendered });
  }
  await cdp.until("window.__sb.trailState().weather !== null", 30_000);
  result.forecastOnline = await cdp.evaluate("window.__sb.trailState().weather");
  for (const night of ["no", "yes"]) {
    adb("shell", `cmd uimode night ${night}`);
    await sleep(1500);
    const scheme = night === "yes" ? "dark" : "light";
    await cdp.evaluate("document.querySelector('.trail-scroll').scrollTo(0, 0)");
    await sleep(800);
    shot(`trail-top-${scheme}`);
    await scroll(cdp, ".profile-chart");
    await sleep(500);
    shot(`trail-profile-${scheme}`);
    await scroll(cdp, ".wx");
    await sleep(500);
    shot(`trail-weather-online-${scheme}`);
  }
  adb("shell", "cmd uimode night no");
  cdp.close();
}

// Airplane mode, cold start.
{
  adb("shell", "cmd connectivity airplane-mode enable");
  await sleep(3000);
  result.airplane = adb("shell", "settings get global airplane_mode_on") === "1";
  await launch();
  const cdp = await connect();
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 120_000, 100);
  const last = picks[picks.length - 1];
  await open(cdp, last);
  await cdp.until("window.__sb.trailState().weather !== null", 30_000);
  result.offlineKept = await cdp.evaluate("({ weather: window.__sb.trailState().weather, age: document.querySelector('.wx [data-age]')?.textContent ?? null })");
  await scroll(cdp, ".wx");
  await sleep(500);
  shot("trail-weather-offline-kept-light");
  adb("shell", "cmd uimode night yes");
  await sleep(1500);
  shot("trail-weather-offline-kept-dark");
  adb("shell", "cmd uimode night no");
  await sleep(800);
  if (never) {
    await open(cdp, never);
    await cdp.until("window.__sb.trailState().weather !== null", 30_000);
    result.offlineNone = await cdp.evaluate("({ weather: window.__sb.trailState().weather, text: document.querySelector('.wx .trail-msg')?.textContent ?? null })");
  }
  cdp.close();
}

result.pass =
  result.hikes.every((h) => h.numbersMatch && h.profilePoints > 1 && h.routeRendered > 0) &&
  result.forecastOnline === "fresh" &&
  result.offlineKept.weather === "cached" &&
  /^Forecast updated/.test(result.offlineKept.age ?? "") &&
  (!never || result.offlineNone.weather === "offline");
result.finished = new Date().toISOString();
save();
console.log(JSON.stringify({ ...result, shots: `${result.shots.length} in ${OUT}` }, null, 2));
process.exit(result.pass ? 0 : 1);
