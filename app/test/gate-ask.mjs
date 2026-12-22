// Headless gate for Ask CalTrails (plan 2026-12-15, build step 3) on the Marin pack.
//
//   node app/test/gate-ask.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// Types the plan's example and checks: an Ask row appears; the sheet shows three cards whose every
// figure equals its search record; the why line carries a Back by part; chips remove and re-rank;
// "shorter" narrows; "Show all in Explore" sets the shared filters; an impossible request names a
// rule to drop. With Ask off in Settings the placeholder is the old one, there is no row, and the
// ask code is never requested. Captures at 360, 390 and 412 px in every look, audited for
// contrast, wraps, clipping and overflow. The clock is fixed to 15 June 2026, 12:00 Pacific, so
// "after work" has daylight (in December it is dark by 5:30 PM).
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "marin"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const manifest = JSON.parse(readFileSync(join(packs, "manifest.json"), "utf8"));
const searchEntry = manifest.files.find((f) => f.kind === "search");
if (!searchEntry) {
  console.log(JSON.stringify({ waiting: "the pack has no search file yet", packs }));
  process.exit(3);
}
const records = JSON.parse(readFileSync(join(packs, searchEntry.name), "utf8")).hikes;
const { chromium } = await import(resolve(playwrightPath));
const MI = 1609.344;
const FT = 0.3048;
const PORT = 4621;
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), String(PORT), packs], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

const checks = [];
const check = (ok, what, detail) => {
  checks.push({ ok: Boolean(ok), what, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${ok || detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
};
const results = [];
const WIDTHS = [[360, 780], [390, 844], [412, 915]];
async function capture(page, state) {
  for (const [w, h] of WIDTHS) {
    for (const look of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, look);
      await page.waitForTimeout(250);
      const a = await lookAudit(page, look);
      await page.screenshot({ path: join(SHOTS, `${state}-${look}-${w}.png`) });
      if (a.overflowX) console.log("overflow", state, look, w, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1).slice(0, 8).map((e) => ({ c: String(e.className.baseVal ?? e.className) || e.tagName, right: Math.round(e.getBoundingClientRect().right), sw: e.scrollWidth, cw: e.clientWidth, t: e.textContent.slice(0, 30) })))));
      results.push({ state, scheme: look, width: w, ...a });
    }
  }
}

const EXAMPLE = "suggest a quick hike after work, something easy, in the shade";
const HERE_POINT = { latitude: 37.906, longitude: -122.545, accuracy: 25 };
const profile = join(OUT, "profile");
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  geolocation: HERE_POINT,
  permissions: ["geolocation"],
  timezoneId: "America/Los_Angeles",
});
await ctx.clock.setFixedTime(new Date("2026-06-15T12:00:00-07:00"));
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
const requested = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => requested.push(r.url()));
const ready = () => page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 120_000 });
const listed = async () => {
  await page.waitForFunction(() => document.querySelector(".card, .empty"), null, { timeout: 60_000 });
  await page.waitForFunction(() => /closest to you/.test(document.querySelector(".list-count")?.textContent ?? ""), null, { timeout: 30_000 });
};
const ask = async (q) => {
  await page.fill(".search-input", q);
  await page.waitForTimeout(500);
};
const names = () => page.$$eval(".sheet .ask-pick .card-name", (els) => els.map((e) => e.textContent));
const chips = () => page.$$eval(".sheet .ask-chips .fchip", (els) => els.map((e) => e.textContent));

await page.goto(`http://127.0.0.1:${PORT}/`);
await ready();
await listed();
check((await page.getAttribute(".search-input", "placeholder")) === "Search or ask for a hike", "placeholder invites a request");
check(!requested.some((u) => /ask-sheet/.test(u)), "the ask code is not requested before anything is typed");

// ---- the example --------------------------------------------------------------------------
await ask(EXAMPLE);
await page.waitForSelector(".ask-row", { timeout: 10_000 });
const rowText = (await page.textContent(".ask-row")).trim();
check(/Easy/.test(rowText) && /picks?/.test(rowText), "an Ask row shows what was understood and the picks", rowText);
check(requested.some((u) => /ask-sheet/.test(u)), "the ask code loads once Ask is used");
await capture(page, "ask-row");

await page.click(".ask-row");
await page.waitForSelector(".sheet .ask-pick");
const first = await names();
check(first.length === 3, "the sheet shows three picks", first);
const labels = await chips();
check(["Easy", "Under 1.5 h", "Shade", "Back before sunset"].every((l) => labels.includes(l)), "chips name Easy, Under 1.5 h, Shade, Back before sunset", labels);
await capture(page, "ask-sheet");

// Every figure on a card equals the search record; the why line repeats none of them.
const picks = await page.$$eval(".sheet .ask-pick", (els) => els.map((e) => ({ name: e.querySelector(".card-name")?.textContent, stats: [...e.querySelectorAll(".card-stats span")].map((s) => s.textContent), why: [...e.querySelectorAll(".ask-why span")].map((s) => s.textContent), diff: e.querySelector(".card-diff")?.textContent })));
let figuresOk = true;
const detail = [];
for (const p of picks) {
  const r = records.find((x) => x.name === p.name);
  const miles = r.km / (MI / 1000);
  const feet = r.climbM === null ? null : r.climbM / FT;
  const cardMi = Number(p.stats[0].match(/^([\d.,]+)\s*mi/)?.[1]);
  const cardFt = Number((p.stats[1]?.match(/^([\d,]+)\s*ft/)?.[1] ?? "").replace(/,/g, ""));
  const ok = r && /Easy/.test(p.diff) && Math.abs(cardMi - miles) <= 0.06 && (feet === null || Math.abs(cardFt - feet) <= 6) && r.timeH <= 1.5 && !p.why.some((w) => /\b(mi|ft)\b/.test(w));
  if (!ok) figuresOk = false;
  detail.push({ name: p.name, miles: miles.toFixed(2), cardMi, feet: feet && Math.round(feet), cardFt, hours: r?.timeH, diff: p.diff, why: p.why });
}
check(figuresOk, "each pick is easy, within 1.5 h, its card equals the search record, and the why line repeats no figure", detail);
check(picks.every((p) => p.why.some((w) => /^Back by \d/.test(w)) && p.why.some((w) => /before sunset$/.test(w))), "each why line has Back by and the minutes before sunset", picks.map((p) => p.why));
const shadeOf = (p) => records.find((x) => x.name === p.name)?.shade;
check(
  picks.every((p) => typeof shadeOf(p) === "number" && p.why.includes(`${Math.round(shadeOf(p) * 100)}% under trees`)),
  "each why line gives the shade share of its search record",
  picks.map((p) => ({ name: p.name, shade: shadeOf(p), why: p.why })),
);

// A pick opens its trail, which stays open; Back brings the same answer back, and so does Save.
await page.click(".sheet .ask-pick .card-open");
await page.waitForTimeout(1000);
check((await page.$(".trail-layer")) !== null && (await page.$(".sheet-layer:not(.is-leaving)")) === null, "a tapped pick opens its trail and it is still open 1 s later");
await page.click(".trail-back");
await page.waitForSelector(".sheet .ask-pick", { timeout: 5000 }).catch(() => {});
check((await names()).join() === first.join(), "Back from that trail brings the same picks back", await names());
await page.click(".sheet .ask-pick .card-save");
await page.waitForSelector(".sheet .save-row");
await page.click('.sheet [data-act="done"]');
await page.waitForSelector(".sheet .ask-pick", { timeout: 5000 }).catch(() => {});
check((await names()).join() === first.join(), "Done after saving a pick brings the same picks back", await names());

// Chips remove and re-rank.
await page.click('.sheet [data-chip="soft-shade"]');
await page.waitForTimeout(200);
const afterShade = await chips();
check(!afterShade.includes("Shade") && afterShade.includes("Easy"), "tapping Shade removes only Shade", afterShade);
// Refine: "shorter" narrows the time.
await page.fill(".sheet .ask-input", "shorter");
await page.press(".sheet .ask-input", "Enter");
await page.waitForTimeout(250);
const afterShorter = await chips();
check(afterShorter.includes("Under 1 h") || afterShorter.some((c) => /^Under (1|60|\d+ min)/.test(c) && c !== "Under 1.5 h"), "shorter lowers the time limit", afterShorter);
const shorterHours = await page.$$eval(".sheet .ask-pick .card-stats span:nth-child(3)", (els) => els.map((e) => e.textContent));
check(shorterHours.length > 0, "shorter still finds picks", shorterHours);
// Something else shows other picks.
const more = await page.$('.sheet [data-act="more"]');
if (more) {
  const before = await names();
  await more.click();
  await page.waitForTimeout(200);
  const after = await names();
  check(before.join() !== after.join(), "Something else shows other hikes", { before, after });
}
// Show all in Explore sets the shared filters.
await page.click('.sheet [data-act="all"]');
await page.waitForSelector(".sheet", { state: "detached", timeout: 5000 }).catch(() => {});
await page.waitForTimeout(400);
const filterCount = await page.textContent(".chip-count");
check(Number(filterCount) >= 1, "Show all applies the answer's filters to Explore", filterCount);
check((await page.inputValue(".search-input")) === "", "Show all clears the typed request");
await page.click('[data-act="filters"]');
await page.waitForSelector(".sheet .fchip");
const pressed = await page.$$eval('.sheet .fchip[aria-pressed="true"]', (els) => els.map((e) => e.textContent));
check(pressed.includes("Easy"), "the filter sheet shows Easy pressed", pressed);
await page.click(".sheet-close");
await page.click('[data-act="filters"]'); // reopen to clear
await page.click('.sheet [data-act="reset"]');
await page.click('.sheet [data-act="apply"]');
await page.waitForSelector(".sheet", { state: "detached", timeout: 5000 }).catch(() => {});

// ---- mostly shaded: a hard rule on the pack's shade, carried to the filter sheet ------------
await ask("mostly shaded hike");
await page.waitForSelector(".ask-row");
await page.click(".ask-row");
await page.waitForSelector(".sheet .ask-pick");
const shaded = await names();
check(shaded.length === 3 && shaded.every((n) => records.some((r) => r.name === n && r.shade >= 0.6)), "mostly shaded picks all have shade 0.6 or more", shaded.map((n) => ({ n, shade: records.filter((r) => r.name === n).map((r) => r.shade) })));
await page.click('.sheet [data-act="all"]');
await page.waitForSelector(".sheet", { state: "detached", timeout: 5000 }).catch(() => {});
await page.waitForTimeout(400);
await page.click('[data-act="filters"]');
await page.waitForSelector(".sheet .fchip");
const shadePressed = await page.$$eval('.sheet .fchip[aria-pressed="true"]', (els) => els.map((e) => e.textContent));
check(shadePressed.includes("Mostly shaded"), "Show all carries Mostly shaded to the filter sheet", shadePressed);
const shadeCount = Number((await page.getAttribute('.sheet [data-act="apply"]', "data-count")) ?? -1);
const expected = records.filter((r) => r.kind === "hike" && r.shade >= 0.6).length;
check(shadeCount > 0 && shadeCount <= expected, `the filter count is within the ${expected} mostly shaded hikes`, shadeCount);
await capture(page, "filters-shaded");
await page.click('.sheet [data-act="reset"]');
await page.click('.sheet [data-act="apply"]');
await page.waitForSelector(".sheet", { state: "detached", timeout: 5000 }).catch(() => {});

// ---- an impossible request ----------------------------------------------------------------
await ask("easy mostly shaded hike with a hot spring"); // Marin has no hot spring
await page.waitForSelector(".ask-row");
await page.click(".ask-row");
await page.waitForSelector(".sheet .empty");
const emptyText = await page.textContent(".sheet .empty");
check(/Nothing fits all of it\. Drop/.test(emptyText), "an impossible request names a rule to drop", emptyText);
await capture(page, "ask-empty");
await page.click('.sheet [data-act="drop"]');
await page.waitForTimeout(300);
check((await page.$$(".sheet .ask-pick")).length > 0, "dropping the named rule brings results back");
await page.click(".sheet-close");

// ---- a hike name stays a name search -------------------------------------------------------
await ask("Tennessee Valley Trail");
check((await page.$(".ask-row")) === null, "a hike's own name gets no Ask row");
await ask("");

// ---- Ask off ------------------------------------------------------------------------------
const requestedBefore = requested.length;
await page.evaluate(() => {
  const s = JSON.parse(localStorage.getItem("sb.settings.v1") ?? "{}");
  localStorage.setItem("sb.settings.v1", JSON.stringify({ ...s, ai: { ask: false, voice: true, nano: true } }));
});
await ctx.close();
const ctx2 = await chromium.launchPersistentContext(profile, {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  viewport: { width: 412, height: 915 },
  geolocation: HERE_POINT,
  permissions: ["geolocation"],
  timezoneId: "America/Los_Angeles",
});
await ctx2.clock.setFixedTime(new Date("2026-06-15T12:00:00-07:00"));
const off = ctx2.pages()[0] ?? (await ctx2.newPage());
const requestedOff = [];
off.on("request", (r) => requestedOff.push(r.url()));
await off.goto(`http://127.0.0.1:${PORT}/`);
await off.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 120_000 });
await off.waitForFunction(() => document.querySelector(".card"), null, { timeout: 60_000 });
check((await off.getAttribute(".search-input", "placeholder")) === "Search hikes, parks or places", "with Ask off the placeholder is the old one");
await off.fill(".search-input", EXAMPLE);
await off.waitForTimeout(700);
check((await off.$(".ask-row")) === null, "with Ask off there is no Ask row");
check(!requestedOff.some((u) => /ask-sheet/.test(u)), "with Ask off the ask code is never requested", requestedOff.filter((u) => /assets/.test(u)));
await ctx2.close();
server.kill();

const auditFails = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const lowest = Object.fromEntries(LOOKS.map((s) => [s, Math.min(...results.filter((r) => r.scheme === s).map((r) => r.min))]));
const failed = checks.filter((c) => !c.ok);
const summary = { checks: checks.length, failedChecks: failed.length, captures: results.length, failingCaptures: auditFails.length, lowestContrast: lowest, pageErrors: errors.slice(0, 5) };
writeFileSync(join(OUT, "gate-ask.json"), JSON.stringify({ summary, checks, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of auditFails) console.log("FAIL", f.state, f.scheme, f.width, JSON.stringify({ fails: f.fails, wraps: f.wraps, clipped: f.clipped, overflowX: f.overflowX }).slice(0, 600));
process.exit(!failed.length && !auditFails.length && !errors.length ? 0 : 1);
