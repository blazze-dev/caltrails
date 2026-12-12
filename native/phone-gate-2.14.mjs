#!/usr/bin/env node
// Job 2.14 phone gate (Settings), for the overseer's batched phone session. Assumes the app is
// installed from main, the phone unlocked with the app in front, and the screen kept on.
//
//   node apps/caltrails/native/phone-gate-2.14.mjs [--out <dir for screenshots>]
//
// 1. Saves the owner's user data and the settings mirror to files in <out> before anything.
// 2. From Settings on the You tab: miles and feet, then kilometres and metres. Explore, a trail
//    page and the owner's hike page are captured in each, and every number with a unit on them
//    must be in the chosen system.
// 3. Theme Dark, then Light, from Settings, each captured.
// 4. Puts the owner's settings back exactly (the document and the mirror) over a fresh connection,
//    fails unless a re-read confirms both, then reloads the page so the app runs on them again.
//    The same restore runs on Ctrl-C, a dead page or an error.
// The owner's track files are hashed before and after and must not change.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_TRACKS, REMOTE_FILES, checkReady, connectPage, guardOwnerData, pause, screenshot, sha256OnPhone } from "./phone/lib.mjs";

const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(tmpdir(), "switchback-phone-2.14");
mkdirSync(out, { recursive: true });
let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
};

checkReady();
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${REMOTE_FILES}/tracks/${id}.jsonl`, `${REMOTE_FILES}/tracks/${id}.meta.json`]);
const hashesBefore = ownerFiles.map((f) => sha256OnPhone(f));
let page;
const js = (expr, timeout) => page.evaluate(expr, timeout);
const shot = (name) => screenshot(out, `2.14-${name}.png`);
const waitFor = (cond, label, ms = 30_000) =>
  js(`(async () => { for (let i = 0; i < ${ms / 100}; i++) { if (${cond}) return true; await new Promise((r) => setTimeout(r, 100)); } throw new Error(${JSON.stringify(`timed out: ${label}`)}); })()`, ms + 5000);

// ---- 1. save what is there ----------------------------------------------------------------------
// The owner's user data and settings mirror go to files first; on any exit (Ctrl-C, a dead page,
// an error) both are put back over a fresh connection and confirmed by a re-read.
const guard = await guardOwnerData(out, "phone gate 2.14");
const before = { value: guard.doc };
page = await connectPage();

const IMPERIAL = ["mi", "ft", "mph", "°F", "/mi"];
const METRIC = ["km", "m", "km/h", "°C", "/km"];
const numbers = () =>
  js(`(() => {
    const layer = [...document.querySelectorAll(".trail-layer, .lists-layer, .sheet")].filter((e) => e.getClientRects().length).pop();
    const panel = layer ?? [...document.querySelectorAll(".panel")].find((p) => !p.hidden);
    const text = (panel?.innerText ?? "").replace(/\\u00a0/g, " ");
    const re = /(\\d+:\\d{2})\\s?(\\/mi|\\/km)(?![\\w])|(-?\\d[\\d,]*(?:\\.\\d+)?)\\s?(mi|km|ft|mph|km\\/h|°F|°C|m)(?![\\w/])/g;
    const found = []; let m;
    while ((m = re.exec(text))) found.push((m[1] ?? m[3]) + " " + (m[2] ?? m[4]));
    return found;
  })()`);
const tab = async (id) => {
  await js(`document.querySelector("#tab-${id}").click(), 1`);
  pause(900);
};
const option = (value) => js(`(() => { const i = document.querySelector('.you-settings input[value="${value}"]'); i.closest("label").click(); return i.checked; })()`);

async function screens(system) {
  const allowed = system === "imperial" ? IMPERIAL : METRIC;
  const verify = async (screen) => {
    const found = await numbers();
    const wrong = found.filter((f) => !allowed.includes(f.split(" ").pop()));
    check(found.length > 0 && !wrong.length, `${screen} in ${system}: ${found.length} numbers with units, none in the other system`, wrong.slice(0, 4).join(", "));
    return found;
  };
  await tab("explore");
  await waitFor(`!!document.querySelector(".list-results .card")`, "Explore cards");
  const a = await verify("Explore");
  shot(`explore-${system}`);
  await js(`document.querySelector(".list-results .card").click(), 1`);
  await waitFor(`!!document.querySelector(".trail-layer")`, "the trail page");
  pause(1500);
  const b = await verify("trail page");
  shot(`trail-${system}`);
  await js(`document.querySelector('[data-trail="back"]')?.click(), 1`);
  pause(600);
  await tab("you");
  await js(`window.__sbYou.open(${JSON.stringify(OWNER_TRACKS[0])})`);
  await js(`window.__sbYou.idle()`, 60_000);
  pause(800);
  const c = await verify("hike page");
  shot(`hike-${system}`);
  await js(`window.__sbYou.back(), 1`);
  return [a, b, c];
}

try {
  // ---- 2. units ---------------------------------------------------------------------------
  await tab("you");
  await js(`window.__sbYou.settings(), 1`);
  pause(500);
  await option("imperial");
  await waitFor(`document.querySelector('.you-settings input[value="imperial"]').checked`, "miles and feet");
  shot("settings");
  await js(`document.querySelector(".you-settings .you-back").click(), 1`);
  const imperial = await screens("imperial");
  await js(`window.__sbYou.settings(), 1`);
  pause(500);
  await option("metric");
  pause(800);
  const doc = await page.plugin("getUserData");
  check(doc.ok && doc.value.data.settings?.units === "metric" && JSON.stringify(doc.value.data.lists ?? null) === JSON.stringify(before.value.data.lists ?? null), "Settings saves kilometres and metres under `settings`, lists untouched", JSON.stringify(doc.value?.data?.settings));
  await js(`document.querySelector(".you-settings .you-back").click(), 1`);
  const metric = await screens("metric");
  imperial.forEach((list, i) => check(list.join("|") !== metric[i].join("|"), `${["Explore", "trail page", "hike page"][i]}: switching units changed its numbers`, `${list.slice(0, 2).join(", ")} to ${metric[i].slice(0, 2).join(", ")}`));

  // ---- 3. theme ---------------------------------------------------------------------------
  await tab("you");
  await js(`window.__sbYou.settings(), 1`);
  pause(500);
  await option("dark");
  await waitFor(`document.documentElement.dataset.theme === "dark"`, "dark theme");
  pause(800);
  const darkPaper = await js(`getComputedStyle(document.documentElement).getPropertyValue("--paper").trim()`);
  check(darkPaper === "#1c211e", "Dark from Settings recolours the app", `--paper ${darkPaper}`);
  shot("settings-dark");
  await tab("explore");
  shot("explore-dark");
  await tab("you");
  await option("light");
  await waitFor(`document.documentElement.dataset.theme === "light"`, "light theme");
  pause(600);
  shot("settings-light");
} catch (e) {
  failed++;
  console.log(`FAIL  ${e.message}`);
  try {
    shot("failure");
  } catch {}
}

// ---- 4. put the owner's settings back --------------------------------------------------------
page.close();
if (!(await guard.restore())) failed++;
// Reload so the app runs on the restored settings again (it reads the mirror, then the document).
try {
  const p = await connectPage(9335);
  await p.evaluate(`location.reload(), 1`).catch(() => {});
  p.close();
  pause(4000);
  const q = await connectPage(9335);
  const doc = await q.plugin("getUserData");
  console.log(`note  after the reload the app runs on settings ${JSON.stringify(doc.ok ? doc.value.data.settings ?? null : doc.code)}`);
  q.close();
} catch (e) {
  console.log(`note  the page did not reload (${e.message}); the restored settings apply at the next start`);
}

const hashesAfter = ownerFiles.map((f) => sha256OnPhone(f));
check(hashesAfter.every((h, i) => h === hashesBefore[i]), "the owner's two tracks and meta files are byte for byte unchanged", `${ownerFiles.length} files hashed before and after`);
console.log(`screenshots: ${out}`);
console.log(failed ? `phone gate 2.14: ${failed} FAILED` : "phone gate 2.14: pass");
process.exit(failed ? 1 : 0);
