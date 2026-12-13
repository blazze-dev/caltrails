#!/usr/bin/env node
// Gate for Phase 4's recap: the Worker run locally (wrangler dev, R2 simulated), a recap from
// make-recap.mjs uploaded through it with the app's real uploadRecap, then the page in headless
// Chromium at 360, 390, 412 and 1280 px, light and dark: every state screenshotted and audited
// (contrast 7:1 on every text node, no wrapped line of four words or fewer, no sideways scroll),
// the scrubber, play, pause, turn and photos driven, every number compared with hike.json's.
// Then the repo's own `gate page` and `gate responsive` on the served page, and the Worker's
// rules: 401, 400, 404, noindex, meta tags, DELETE.
//
//   node recap/test/make-recap.mjs <playwright module> <recap out>
//   node recap/test/gate-recap.mjs <playwright module> <recap out> <gate out> [--quick]
//
// The recap page must be built first (vite build recap). Exit code 1 when any check fails.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "../../app/test/audit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const REPO = resolve(APP, "../..");
const args = process.argv.slice(2);
const quick = args.includes("--quick");
const [playwrightPath, recapOut, gateOut] = args.filter((a) => !a.startsWith("--"));
if (!playwrightPath || !recapOut || !gateOut) {
  console.error("usage: node recap/test/gate-recap.mjs <playwright module> <recap out> <gate out> [--quick]");
  process.exit(2);
}
const OUT = resolve(gateOut);
const SHOTS = join(OUT, "shots");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const units = await import(join(APP, "app/src/shared/units.ts"));
const rec = JSON.parse(readFileSync(join(resolve(recapOut), "recap.json"), "utf8"));
const hike = JSON.parse(readFileSync(join(rec.dir, "hike.json"), "utf8"));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk(rec.dir).map((f) => [relative(rec.dir, f), readFileSync(f)]);

let failed = 0;
const results = [];
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  results.push({ ok, label, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};

// ---- servers -------------------------------------------------------------------------------------

const PORT = 8798;
const W = `http://127.0.0.1:${PORT}`;
const SECRET = randomBytes(24).toString("hex");
const envFile = join(OUT, "gate.env");
writeFileSync(envFile, `SHARE_SECRET="${SECRET}"\n`);
const wranglerLog = [];
const wrangler = spawn(
  process.execPath,
  [join(APP, "worker/node_modules/wrangler/bin/wrangler.js"), "dev", "--config", join(APP, "worker/wrangler.jsonc"), "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", join(OUT, "state"), "--env-file", envFile, "--show-interactive-dev-session=false"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
wrangler.stdout.on("data", (b) => wranglerLog.push(String(b)));
wrangler.stderr.on("data", (b) => wranglerLog.push(String(b)));
const harness = spawn(process.execPath, [join(APP, "app/test/serve.mjs"), join(resolve(recapOut), "harness"), "4624"], { stdio: "ignore" });
const stop = () => {
  wrangler.kill();
  harness.kill();
};
process.on("exit", stop);
for (let i = 0; i < 120 && !wranglerLog.join("").includes("Ready on"); i++) await new Promise((r) => setTimeout(r, 500));
if (!wranglerLog.join("").includes("Ready on")) {
  console.log(wranglerLog.join("").slice(-2000));
  check(false, "wrangler dev starts");
  process.exit(1);
}

const { chromium } = await import(resolve(playwrightPath));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// ---- upload with the real uploadRecap --------------------------------------------------------------

const config = { endpoint: W, secret: SECRET };
const harnessPage = await browser.newPage();
await harnessPage.goto("http://127.0.0.1:4624/");
await harnessPage.waitForFunction(() => window.harnessReady === true);
// The z12 terrain tile under the start is held back, so the page must draw it from a lower zoom.
const z12 = (lon, lat) => {
  const n = 4096;
  const r = (lat * Math.PI) / 180;
  return `terrain/12/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)}.webp`;
};
const heldBack = z12(hike.track[0][0], hike.track[0][1]);
const entries = files.filter(([p]) => p !== heldBack).map(([p, buf]) => [p, buf.toString("base64")]);
check(entries.length === files.length - 1, "one terrain tile held back for the fallback check", heldBack);
const up = await harnessPage.evaluate(([e, id, c]) => window.uploadFiles(e, id, c), [entries, rec.id, config]);
check(up.files === entries.length + 1 && up.url === `${W}/r/${rec.id}/`, "uploadRecap sends every file and done, cross-origin", `${up.files} requests, ${(up.bytes / 1048576).toFixed(2)} MB, ${up.url}`);
check(hike.tiles.area === "box" && hike.tiles.base.count + hike.tiles.terrain.count <= 300, "the test hike carries its whole box (300 tiles or fewer)", `${hike.tiles.area}, ${hike.tiles.base.count} + ${hike.tiles.terrain.count} tiles`);

// ---- uploadRecap when the server fails (review findings 1, 5, 7) -----------------------------------

const fake = { mode: "ok", failPath: "", puts: [], deletes: [], failAt: 0 };
const fakeServer = createServer((req, res) => {
  const t = Date.now();
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "PUT, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type" };
  if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
  const path = new URL(req.url, "http://x").pathname;
  req.resume();
  req.on("end", () => {
    if (req.method === "DELETE") {
      fake.deletes.push(path);
      return void res.writeHead(200, cors).end();
    }
    fake.puts.push({ path, t });
    if (fake.mode === "503") return void setTimeout(() => res.writeHead(503, cors).end(), 30);
    if (path.endsWith(`/${fake.failPath}`)) {
      fake.failAt = Date.now();
      return void res.writeHead(400, cors).end();
    }
    setTimeout(() => res.writeHead(201, cors).end(), 60);
  });
}).listen(4625, "127.0.0.1");
const FAKE = { endpoint: "http://127.0.0.1:4625", secret: "x" };
{
  const id = randomBytes(16).toString("hex");
  fake.failPath = entries[12][0];
  const trial = await harnessPage.evaluate(([e, i, c]) => window.uploadTrial(e, i, c), [entries, id, FAKE]);
  const late = fake.puts.filter((p) => p.t > fake.failAt + 15).length;
  check(trial.error === "The server refused a file of this recap." && late === 0 && trial.progressLater === 0, "a 400 stops every other upload at once, and no progress follows it", `${fake.puts.length} PUTs, ${late} started after the 400, ${trial.progressLater} progress calls after`);
  check(fake.deletes.includes(`/api/r/${id}`), "a failed upload deletes what it sent", fake.deletes.join(", "));
}
{
  const id = randomBytes(16).toString("hex");
  fake.mode = "503";
  fake.deletes = [];
  const trial = await harnessPage.evaluate(([e, i, c]) => window.uploadTrial(e, i, c, 150), [entries.slice(0, 3), id, FAKE]);
  check(/stopped|abort/i.test(trial.error) && trial.ms < 450 && trial.progressLater === 0, "an abort during retries stops at once", `${trial.error}, ${trial.ms} ms`);
  check(fake.deletes.includes(`/api/r/${id}`), "a stopped upload deletes what it sent", fake.deletes.join(", "));
}
fakeServer.close();
const URL0 = up.url;

// ---- the Worker's rules ---------------------------------------------------------------------------

const robots = [];
const get = async (path, init = {}) => {
  const res = await fetch(`${W}${path}`, { redirect: "manual", ...init });
  if (path.startsWith("/r/") || path === "/") robots.push({ path, tag: res.headers.get("x-robots-tag") ?? "" });
  return res;
};
const bearer = (s) => ({ Authorization: `Bearer ${s}` });
const id2 = randomBytes(16).toString("hex");
const put = (id, path, body, headers = bearer(SECRET)) => fetch(`${W}/api/r/${id}/${path}`, { method: "PUT", headers, body });

check((await put(id2, "hike.json", "{}", {})).status === 401, "PUT without a bearer is 401");
check((await put(id2, "hike.json", "{}", bearer(`${SECRET}x`))).status === 401, "PUT with a wrong bearer is 401");
check((await put(id2, "hike.json", "{}", bearer(SECRET.slice(0, -1)))).status === 401, "PUT with a shorter bearer is 401");
check((await fetch(`${W}/api/r/${rec.id}`, { method: "DELETE", headers: bearer("nope") })).status === 401, "DELETE with a wrong bearer is 401");
for (const bad of ["evil.txt", "photos/41.jpg", "photos/01.jpg", "base/15/0/0.mvt", "base/14/16384/0.mvt", "terrain/13/0/0.webp", "base/1/0/0.webp", "r/x/hike.json"])
  check((await put(id2, bad, "x")).status === 400, `PUT ${bad} is 400`);
const big = (n) => new Uint8Array(n);
check((await put(id2, "hike.json", big(2 * 1048576 + 1))).status === 400, "PUT hike.json over 2 MB is 400");
check((await put(id2, "og.png", big(1.5 * 1048576 + 1))).status === 400, "PUT og.png over 1.5 MB is 400");
check((await put(id2, "photos/1.jpg", big(3 * 1048576 + 1))).status === 400, "PUT a photo over 3 MB is 400");
check((await put(id2, "base/14/2620/6331.mvt", big(1048576 + 1))).status === 400, "PUT a tile over 1 MB is 400");
check((await put(id2, "done", "x")).status === 400, "PUT done with a body is 400");
check((await put("ABC", "hike.json", "{}")).status === 404, "PUT under a bad id is 404");

// A recap whose upload has not finished: nothing serves until `done`.
check((await put(id2, "hike.json", readFileSync(join(rec.dir, "hike.json")))).status === 201, "PUT hike.json with the bearer is 201");
check((await put(id2, "og.png", readFileSync(join(rec.dir, "og.png")))).status === 201, "PUT og.png with the bearer is 201");
check((await get(`/r/${id2}/`)).status === 404, "the page is 404 before done");
check((await get(`/r/${id2}/hike.json`)).status === 404, "hike.json is 404 before done");
check((await get(`/r/${id2}/og.png`)).status === 404, "og.png is 404 before done");
check((await put(id2, "done", new Uint8Array(0))).status === 201, "PUT done is 201");
check((await get(`/r/${id2}/`)).status === 200, "the page is 200 after done");

// A hike.json the phone wrote badly still serves its page, with no description (finding 4).
const id3 = randomBytes(16).toString("hex");
{
  const bad = { ...hike, timeZone: "Not/AZone" };
  delete bad.stats;
  check((await put(id3, "hike.json", JSON.stringify(bad))).status === 201 && (await put(id3, "done", new Uint8Array(0))).status === 201, "a damaged hike.json uploads");
  const res = await get(`/r/${id3}/`);
  const text3 = await res.text();
  check(res.status === 200 && /<title>Gerbode Valley Loop<\/title>/.test(text3) && /og:description" content=""/.test(text3), "a damaged hike.json still serves its page with its title", `${res.status}`);
}

// DELETE on a recap of 1,100 objects: done goes first, so it stops serving before the rest is gone (finding 3).
const idBig = randomBytes(16).toString("hex");
{
  const paths = [];
  for (let x = 2600; paths.length < 1100; x++) for (let y = 6300; y < 6333 && paths.length < 1100; y++) paths.push(`base/14/${x}/${y}.mvt`);
  for (let i = 0; i < paths.length; i += 25) await Promise.all(paths.slice(i, i + 25).map((p) => put(idBig, p, "x")));
  await put(idBig, "done", new Uint8Array(0));
  // Local R2 answers one request at a time, so the order inside DELETE is checked by
  // worker/test/check-worker.mjs against a recording bucket; here, that paging leaves nothing.
  const last = [...paths].sort().pop();
  check((await get(`/r/${idBig}/${last}`)).status === 200, "a 1,100-object recap serves");
  const delRes = await fetch(`${W}/api/r/${idBig}`, { method: "DELETE", headers: bearer(SECRET) });
  let left = 0;
  for (const p of [paths[0], paths[999], last, "done"]) if ((await fetch(`${W}/r/${idBig}/${p}`)).status !== 404) left++;
  check(delRes.status === 200 && left === 0, "DELETE pages through 1,100 objects and leaves nothing", `${await delRes.text()}, ${left} left`);
}
{
  const wc = (() => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [join(APP, "worker/test/check-worker.mjs")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (err) {
      return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  })();
  for (const line of wc.out.split("\n").filter((l) => /^(pass|FAIL) /.test(l))) check(line.startsWith("pass"), `worker: ${line.slice(6)}`);
  check(wc.code === 0, "worker/test/check-worker.mjs passes");
}

check((await get("/r/not-hex/")).status === 404, "a bad id is 404");
check((await get(`/r/${rec.id.toUpperCase()}/`)).status === 404, "an upper-case id is 404");
check((await get(`/r/${randomBytes(16).toString("hex")}/`)).status === 404, "an unknown id is 404");
check((await get("/")).status === 404, "the site root is 404");
const redirect = await get(`/r/${rec.id}`);
check(redirect.status === 308 && redirect.headers.get("location") === `${W}/r/${rec.id}/`, "the page without its slash redirects", `${redirect.status} ${redirect.headers.get("location")}`);

const pageRes = await get(`/r/${rec.id}/`);
const html = await pageRes.text();
const meta = (attr, name) => new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`).exec(html)?.[1] ?? null;
check(pageRes.status === 200, "the page is 200", `${pageRes.status}`);
check(/<title>Gerbode Valley Loop<\/title>/.test(html), "title filled from hike.json");
check(meta("property", "og:title") === hike.title, "og:title filled", meta("property", "og:title"));
check(meta("property", "og:image") === `${W}/r/${rec.id}/og.png`, "og:image is the absolute og.png", meta("property", "og:image"));
check(meta("name", "twitter:card") === "summary_large_image", "twitter:card filled");
const desc = meta("property", "og:description") ?? "";
check(desc.includes(units.joinParts(units.distanceParts(hike.stats.distanceM, hike.units))) && desc.length > 20, "og:description filled", desc);
for (const [path, buf] of [files.find(([p]) => p === "og.png"), files.find(([p]) => p === "hike.json"), files.find(([p]) => p.startsWith("base/14/")), files.find(([p]) => p.startsWith("terrain/12/") && p !== heldBack), files.find(([p]) => p.startsWith("photos/"))]) {
  const res = await get(`/r/${rec.id}/${path}`);
  const body = Buffer.from(await res.arrayBuffer());
  check(res.status === 200 && body.equals(buf) && /immutable/.test(res.headers.get("cache-control") ?? ""), `GET ${path} returns the uploaded bytes, immutable`, `${res.status} ${res.headers.get("content-type")} ${body.length} B`);
}
check((await get(`/r/${rec.id}/base/14/0/0.mvt`)).status === 404, "a tile the recap does not carry is 404");
const asset = await fetch(`${W}/map/sprites/light.json`);
check(asset.status === 200 && /noindex/.test(asset.headers.get("x-robots-tag") ?? ""), "static assets carry noindex (_headers)", `${asset.status} ${asset.headers.get("x-robots-tag")}`);

// ---- the other fixtures, title tests and damaged files ------------------------------------------

/** Every file of a fixture folder through the Worker, then done. */
async function uploadDir(id, dir) {
  const list = walk(dir).map((f) => [relative(dir, f), readFileSync(f)]);
  for (let i = 0; i < list.length; i += 16) await Promise.all(list.slice(i, i + 16).map(([p, b]) => put(id, p, b)));
  await put(id, "done", new Uint8Array(0));
  return list.length;
}
const fix = {};
for (const [name, f] of Object.entries(rec.fixtures ?? {})) {
  if (name === "main") continue;
  const n = await uploadDir(f.id, f.dir);
  fix[name] = { ...f, hike: JSON.parse(readFileSync(join(f.dir, "hike.json"), "utf8")), files: n };
}
check(["photos40", "noelev", "long"].every((k) => fix[k]), "fixtures: forty photos, no elevation and a long hike uploaded", Object.entries(fix).map(([k, v]) => `${k} ${v.files} files`).join(", "));
check(hike.stats.totalS - hike.stats.movingS >= 15 * 60, "the main fixture stops for 2, 6 and 10 minutes: moving and total time differ", `${Math.round(hike.stats.movingS / 60)} min moving of ${Math.round(hike.stats.totalS / 60)} min`);

// Titles in long English, Polish, Vietnamese, Japanese, Arabic and with an emoji (test data only).
const TITLES = [
  ["long-en", "en-US", "The long way round Gerbode Valley, up Rodeo Valley and home along the Bobcat Trail"],
  ["pl", "pl-PL", "Pętla przez Dolinę Gerbode i szlakiem Rysia z powrotem"],
  ["vi", "vi-VN", "Vòng quanh thung lũng Gerbode và đường mòn Linh Miêu"],
  ["ja", "ja-JP", "ゲルボード渓谷ループと山猫の道"],
  ["ar", "ar", "حلقة وادي جيربود ومسار القط البري"],
  ["emoji", "en-US", "Gerbode Valley Loop 🌲🥾"],
];
const titleIds = {};
for (const [key, locale, title] of TITLES) {
  // The main fixture's files under a new id, with the title and language swapped in.
  const id = randomBytes(16).toString("hex");
  await uploadDir(id, rec.dir);
  await put(id, "hike.json", JSON.stringify({ ...hike, title, locale }));
  titleIds[key] = id;
}
// Files that arrive but cannot be shown: not JSON, and an unknown format version.
const idNotJson = randomBytes(16).toString("hex");
await put(idNotJson, "hike.json", "{ this is not json");
await put(idNotJson, "done", new Uint8Array(0));
const idFormat2 = randomBytes(16).toString("hex");
await put(idFormat2, "hike.json", JSON.stringify({ ...hike, format: 2 }));
await put(idFormat2, "done", new Uint8Array(0));
const urlOf = (id) => `${W}/r/${id}/`;

// ---- the page -------------------------------------------------------------------------------------

const PHONES = [
  [360, 780],
  [390, 844],
  [412, 915],
];
const WIDTHS = quick ? [[390, 844], [1280, 800]] : [...PHONES, [1280, 800]];
const SCHEMES = quick ? ["light"] : ["light", "dark"];
const ARGS_GL_OFF = () => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    if (/webgl/i.test(String(type))) return null;
    return orig.call(this, type, ...rest);
  };
};
const audits = [];
const consoleErrors = [];

async function open(w, h, scheme, { reduced = false, glOff = false, url = URL0, hold = null, failing = false, dpr } = {}) {
  const phone = w < 900;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr ?? (phone ? 2 : 1), colorScheme: scheme, reducedMotion: reduced ? "reduce" : "no-preference", isMobile: phone, hasTouch: phone });
  if (glOff) await ctx.addInitScript(ARGS_GL_OFF);
  const page = await ctx.newPage();
  page.on("console", (m) => {
    // A 404 tile is empty by design; the error state's aborted hike.json is the point of that state.
    if (m.type() === "error" && !/404 \(Not Found\)|status of 404/.test(m.text()) && !(failing && /ERR_FAILED/.test(m.text()))) consoleErrors.push(`${w}/${scheme}: ${m.text()}`);
  });
  page.on("pageerror", (e) => consoleErrors.push(`${w}/${scheme}: PAGEERROR ${e.message}`));
  if (hold) await page.route("**/hike.json", hold);
  await page.goto(url);
  return { ctx, page };
}

const idle = (page) => page.waitForFunction(() => document.getElementById("app").dataset.idle === "1" || document.getElementById("app").dataset.gl === "off", null, { timeout: 90_000 });
const probe = (page) => page.evaluate(() => window.__recap.probe());
const stateIs = (page, s) => page.waitForFunction((x) => document.getElementById("app").dataset.state === x, s, { timeout: 15_000 }).then(() => true).catch(() => false);

/** Audits the page at every scroll position, so the facts below the fold count too. */
async function auditAll(page) {
  const out = { min: Infinity, fails: [], wraps: [], clipped: [], overflowX: false, checked: 0 };
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const vh = page.viewportSize().height;
  const seen = new Set();
  for (let y = 0; y < height; y += vh - 80) {
    await page.evaluate((top) => scrollTo(0, top), y);
    await page.waitForTimeout(60);
    const a = await page.evaluate(audit);
    out.min = Math.min(out.min, a.min);
    out.checked += a.checked;
    out.overflowX ||= a.overflowX;
    for (const f of a.fails) if (!seen.has(`f${f.el}${f.text}`)) seen.add(`f${f.el}${f.text}`) && out.fails.push(f);
    for (const f of a.wraps) if (!seen.has(`w${f.el}${f.text}`)) seen.add(`w${f.el}${f.text}`) && out.wraps.push(f);
    for (const f of a.clipped) if (!seen.has(`c${f.el}${f.text}`)) seen.add(`c${f.el}${f.text}`) && out.clipped.push(f);
    if (height <= vh) break;
  }
  await page.evaluate(() => scrollTo(0, 0));
  return out;
}

async function capture(page, state, w, scheme, { full = false, scroll = true, titleRule = false } = {}) {
  const a = scroll ? await auditAll(page) : await page.evaluate(audit);
  // A title too long for one line is judged by its own rule below, not by the one-line rule.
  if (titleRule) a.wraps = a.wraps.filter((x) => !/rc-title/.test(x.el));
  const name = `${state}-${scheme}-${w}`;
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full });
  audits.push({ state, w, scheme, ...a });
  const ok = a.fails.length === 0 && a.wraps.length === 0 && a.clipped.length === 0 && !a.overflowX;
  check(ok, `${state} ${w}px ${scheme}: contrast, wraps, overflow`, `min ${a.min}:1 over ${a.checked} nodes${a.fails.length ? `, ${a.fails.length} under 7:1 ${JSON.stringify(a.fails.slice(0, 3))}` : ""}${a.wraps.length ? `, wraps ${JSON.stringify(a.wraps.slice(0, 3))}` : ""}${a.clipped.length ? `, clipped ${JSON.stringify(a.clipped.slice(0, 3))}` : ""}${a.overflowX ? ", scrolls sideways" : ""}`);
}

const norm = (s) => String(s).replace(/[\s ]+/g, "");
function expectedStats(u) {
  const s = hike.stats;
  const pace = units.paceParts(s.paceSPerM, u);
  return {
    distance: units.joinParts(units.distanceParts(s.distanceM, u)),
    moving: units.formatDuration(s.movingS),
    climb: units.joinParts(units.elevationParts(s.climbM, u)),
    pace: pace ? `${pace.value}${pace.unit}` : "Unknown",
    high: s.highPointM == null ? "Unknown" : units.joinParts(units.elevationParts(s.highPointM, u)),
  };
}
function expectedSplits(u) {
  return (u === "imperial" ? hike.splits.mi : hike.splits.km).map((sp) => [
    sp.partial ? `Last ${units.joinParts(units.distanceParts(sp.distanceM, u))}` : String(sp.index),
    units.formatDuration(sp.movingS, "clock"),
    units.joinParts(units.elevationParts(sp.climbM, u)),
  ]);
}
async function numbersMatch(page, u, label) {
  const got = await page.evaluate(() => ({
    stats: Object.fromEntries([...document.querySelectorAll("#lead [data-stat], #second [data-stat]")].map((d) => [d.dataset.stat, d.querySelector("dd").textContent])),
    splits: [...document.querySelectorAll("#splits tbody tr")].map((tr) => [...tr.cells].map((c) => c.textContent)),
    head: document.querySelector("#splits th")?.textContent,
  }));
  const want = expectedStats(u);
  // Exact text, no-break spaces and all: a copy reads as units.ts writes it.
  const bad = Object.keys(want).filter((k) => got.stats[k] !== want[k]);
  const wantSplits = expectedSplits(u);
  const badSplits = wantSplits.filter((row, i) => !got.splits[i] || row.some((c, j) => c !== got.splits[i][j]));
  const head = u === "imperial" ? "Mile" : "Kilometre";
  check(bad.length === 0 && badSplits.length === 0 && got.splits.length === wantSplits.length && got.head === head && !("total" in got.stats), `${label}: numbers equal hike.json's, character for character (${u})`, bad.length || badSplits.length ? `stats ${JSON.stringify(bad.map((k) => [k, got.stats[k], want[k]]))} splits ${JSON.stringify(badSplits)}` : `${Object.values(got.stats).map((v) => JSON.stringify(v)).join(", ")}; ${got.head}, last row "${got.splits[got.splits.length - 1].join(" | ")}"`);
}

/** Static checks a script can read off the page: spacing, icons, captions, tokens, focus rings, buttons. */
async function pageRules(page, w, scheme) {
  // The app's own --shadow (app/src/style.css), to compare with the page's.
  const appShadow = scheme === "dark" ? "0 1px 2px rgb(0 0 0 / 0.5), 0 4px 14px rgb(0 0 0 / 0.4)" : "0 1px 2px rgb(23 35 28 / 0.18), 0 4px 14px rgb(23 35 28 / 0.14)";
  await page.evaluate((v) => (document.documentElement.dataset.gateShadow = v), appShadow);
  const r = await page.evaluate(() => {
    const out = {};
    // Spacing on a 4 px scale: every padding, margin and gap in the page (MapLibre's own aside).
    const offScale = [];
    for (const el of document.querySelectorAll("#app *, #view, #view *")) {
      if (el.closest(".maplibregl-control-container, .maplibregl-canvas-container") || el.closest("svg")) continue;
      const s = getComputedStyle(el);
      for (const p of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginRight", "marginBottom", "marginLeft", "rowGap", "columnGap"]) {
        const v = parseFloat(s[p]);
        // Centring margins (auto) are not spacing.
        if (Number.isFinite(v) && Math.abs(v) > 0.01 && Math.abs(Math.round(v / 4) * 4 - v) > 0.01 && !(p.startsWith("margin") && el.matches(".rc-head, .rc-splits, .rc-photos, .rc-end, .rc-state, dialog"))) offScale.push(`${el.className || el.tagName} ${p} ${s[p]}`);
      }
    }
    out.offScale = [...new Set(offScale)];
    // Icons drawn at their own size: every svg's rendered box equals its viewBox.
    out.scaledIcons = [...document.querySelectorAll(".rc-lane svg, .rc-pin svg, .rc-play svg, .rc-tool svg")]
      .filter((s) => s.getClientRects().length)
      .map((s) => ({ vb: s.viewBox.baseVal.width, w: s.getBoundingClientRect().width / (parseFloat(getComputedStyle(s.closest("button")).scale) || 1) }))
      .filter((x) => Math.abs(x.vb - x.w) > 0.5);
    // The ridge in the track colour, against both fills and the paper above it.
    const lum = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c).slice(1)[0].split(/[\s,/]+/).map(Number);
      return m.slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    };
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return +((x + 0.05) / (y + 0.05)).toFixed(2);
    };
    const css = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
    const ridge = css(".rc-ridge", "stroke");
    out.ridge = { onAhead: ratio(ridge, css(".rc-ahead", "fill")), onWalked: ratio(ridge, css(".rc-walked", "fill")), onPaper: ratio(ridge, getComputedStyle(document.body).backgroundColor) };
    const root = getComputedStyle(document.documentElement);
    out.trackLine = root.getPropertyValue("--track-line").trim();
    out.sky = { token: root.getPropertyValue("--sky").trim(), map: window.__recap?.probe().camera?.sky ?? null };
    // Pins and the card sit on --card.
    const card = getComputedStyle(document.querySelector(".rc-card")).backgroundColor;
    const pins = [...document.querySelectorAll(".rc-pin-face")].map((f) => getComputedStyle(f).backgroundColor);
    const probeCard = document.createElement("div");
    probeCard.style.background = "var(--card)";
    document.body.append(probeCard);
    const cardToken = getComputedStyle(probeCard).backgroundColor;
    probeCard.remove();
    out.onCard = card === cardToken && pins.every((p) => p === cardToken);
    out.pinTabs = [...document.querySelectorAll(".rc-pin")].map((p) => p.tabIndex);
    out.laneTabs = [...document.querySelectorAll(".rc-lane button")].map((b) => b.tabIndex);
    out.thumbLabels = [...document.querySelectorAll(".rc-thumbs button")].map((b) => b.getAttribute("aria-label"));
    // Hover only where hovering exists; every button gives when pressed.
    let looseHover = 0;
    let pressed = false;
    const walkRules = (rules, inHover) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) walkRules(rule.cssRules, inHover || /hover:\s*hover/.test(rule.conditionText));
        else if (rule instanceof CSSStyleRule) {
          if (/\.rc-|#/.test(rule.selectorText) && /:hover/.test(rule.selectorText) && !inHover) looseHover++;
          if (/button:active/.test(rule.selectorText) && rule.style.scale === "0.96") pressed = true;
          if (/maplibregl-canvas:focus-visible/.test(rule.selectorText)) out.canvasRing = rule.style.outlineOffset;
        }
      }
    };
    for (const sheet of document.styleSheets) walkRules(sheet.cssRules, false);
    out.looseHover = looseHover;
    out.pressedRule = pressed;
    out.turnButton = !!document.getElementById("turn");
    // Tokens as the browser reads them (the build may write colours in another form).
    const as = (prop, value) => {
      const el = document.createElement("div");
      el.style[prop] = value;
      document.body.append(el);
      const v = getComputedStyle(el)[prop];
      el.remove();
      return v;
    };
    out.shadow = as("boxShadow", "var(--shadow)");
    out.appShadow = as("boxShadow", document.documentElement.dataset.gateShadow);
    out.scrim = as("backgroundColor", "var(--scrim-strong)");
    return out;
  });

  check(r.offScale.length === 0, `spacing ${w}px ${scheme}: every padding, margin and gap on the 4 px scale`, r.offScale.slice(0, 6).join("; "));
  check(r.scaledIcons.length === 0, `icons ${w}px ${scheme}: every icon drawn at its own size`, JSON.stringify(r.scaledIcons.slice(0, 4)));
  check(r.ridge.onAhead >= 7 && r.ridge.onWalked >= 7 && r.ridge.onPaper >= 7, `ridge ${w}px ${scheme}: the profile ridge in the track colour holds 7:1`, `${r.trackLine}: ${r.ridge.onAhead}:1 on the fill ahead, ${r.ridge.onWalked}:1 on the walked fill, ${r.ridge.onPaper}:1 on paper`);
  check(r.onCard, `card ${w}px ${scheme}: pins and the photo card sit on --card`);
  check(r.pinTabs.every((t) => t === -1) && r.laneTabs.filter((t) => t === 0).length === (r.laneTabs.length ? 1 : 0) && r.thumbLabels.every((l) => l && l.startsWith("Open ")), `tabs ${w}px ${scheme}: pins are no tab stops, the lane is one, every thumbnail is named`, `${r.pinTabs.length} pins, lane ${r.laneTabs.join(",")}, ${r.thumbLabels.length} thumbnails`);
  check(r.looseHover === 0 && r.pressedRule && r.canvasRing === "-3px" && !r.turnButton, `buttons ${w}px ${scheme}: hover only under (hover: hover), pressed scale 0.96, the map's ring inset, no turn button`, `${r.looseHover} loose hover rules, canvas ring ${r.canvasRing}`);
  check(r.sky.map === null || r.sky.map === r.sky.token, `sky ${w}px ${scheme}: the 3D sky takes the --sky token`, `${r.sky.map} from ${r.sky.token}`);
  const scrimAlpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(r.scrim)?.[1] ?? 1);
  check(r.shadow === r.appShadow && scrimAlpha >= 0.8 && scrimAlpha < 1, `tokens ${w}px ${scheme}: the app's --shadow, a named --scrim-strong`, `${r.shadow}; ${r.scrim}`);
}

/** The title's rendered lines: one line, or lines of five words (five characters where words are not spaced). */
async function titleLines(page) {
  return page.evaluate(() => {
    const el = document.getElementById("title");
    const text = el.textContent;
    const node = el.firstChild;
    const seg = [...new Intl.Segmenter(el.lang || "en", { granularity: "grapheme" }).segment(text)];
    const lines = [];
    const range = document.createRange();
    for (const s of seg) {
      range.setStart(node, s.index);
      range.setEnd(node, s.index + s.segment.length);
      const r = range.getClientRects()[0];
      if (!r) continue;
      const mid = r.top + r.height / 2;
      const line = lines.find((l) => Math.abs(l.mid - mid) < 8);
      if (line) line.text += s.segment;
      else lines.push({ mid, text: s.segment });
    }
    const spaced = /\s/.test(text.trim());
    const short = lines.length > 1 ? lines.filter((l) => (spaced ? l.text.trim().split(/\s+/).length < 5 : [...l.text.trim()].length < 5)) : [];
    return { lines: lines.map((l) => l.text.trim()), short: short.map((l) => l.text.trim()), overflow: el.scrollWidth > el.clientWidth + 1, size: getComputedStyle(el).fontSize, lang: el.lang, rtl: el.matches(":dir(rtl)"), whereLang: document.getElementById("where").lang, fonts: performance.getEntriesByType("resource").map((e) => e.name).filter((n) => /roboto-700-/.test(n)).map((n) => n.split("roboto-700-")[1]) };
  });
}

/** Drives a touch gesture through the browser's own input path. */
async function touchDrag(page, ctx, points, fingers = 1) {
  const cdp = await ctx.newCDPSession(page);
  const at = ([x, y]) => Array.from({ length: fingers }, (_, i) => ({ x: x + i * 60, y, id: i }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(points[0]) });
  for (const p of points.slice(1)) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(p) });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(300);
  await cdp.detach();
}
const line = (from, to, n = 12) => Array.from({ length: n + 1 }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n]);

const photo0 = hike.photos[0];

for (const [w, h] of WIDTHS) {
  const phone = w < 900;
  for (const scheme of SCHEMES) {
    const first = scheme === "light";

    // Loading: hike.json held back.
    {
      let release;
      const held = new Promise((r) => (release = r));
      const { ctx, page } = await open(w, h, scheme, { hold: async (route) => { await held; await route.continue(); } });
      await page.waitForTimeout(600);
      await capture(page, "loading", w, scheme, { scroll: false });
      release();
      await ctx.close();
    }

    // Reduced motion: the whole hike from above, no autoplay.
    {
      const { ctx, page } = await open(w, h, scheme, { reduced: true });
      await idle(page);
      await page.waitForTimeout(1500);
      const p = await probe(page);
      check(!p.playing && p.d === 0, `reduced ${w}px ${scheme}: no autoplay`, `playing ${p.playing}, d ${p.d}`);
      await capture(page, "reduced", w, scheme);
      await pageRules(page, w, scheme);
      if (phone) {
        await page.screenshot({ path: join(SHOTS, `page-${scheme}-${w}.png`), fullPage: true });
        const fold = await page.evaluate(() => ({ lead: document.getElementById("lead").getBoundingClientRect().bottom, more: document.querySelector(".rc-more").getBoundingClientRect().bottom, vh: innerHeight }));
        check(fold.lead <= fold.vh && fold.more <= fold.vh, `above the fold ${w}px ${scheme}: distance, moving time, climb, pace and high point show on the first screen`, `stats end at ${Math.round(fold.more)} px of ${fold.vh}`);
      }
      if (first) {
        const drawn = await page.evaluate(() => window.__recapTiles.terrain);
        check(drawn > 0, `terrain ${w}px: the held-back tile is drawn from a lower zoom, no error`, `${drawn} terrain tiles drawn from a lower zoom`);
        await numbersMatch(page, hike.units, `${w}px`);
        await page.click('.rc-units button[data-units="metric"]');
        await numbersMatch(page, "metric", `${w}px`);
        await capture(page, "metric", w, scheme);
        await page.click('.rc-units button[data-units="imperial"]');

        // The scrubber moves the dot (a mouse scrubs at once).
        await page.locator("#profile").scrollIntoViewIfNeeded();
        const box = await page.locator("#profile").boundingBox();
        const before = await page.evaluate(() => window.__recap.map.map.project(window.__recap.map.me.getLngLat()));
        await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.45, box.y + box.height / 2, { steps: 6 });
        await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 6 });
        await page.mouse.up();
        const after = await probe(page);
        const marker = await page.evaluate(() => {
          const m = window.__recap.map.me.getLngLat();
          return { lon: m.lng, lat: m.lat, px: window.__recap.map.map.project(m) };
        });
        const share = after.d / after.total;
        const moved = Math.hypot(marker.px.x - before.x, marker.px.y - before.y);
        check(Math.abs(share - 0.7) < 0.01 && Math.abs(marker.lon - after.dot.lon) < 1e-9 && moved > 20, `scrubber ${w}px: dragging the profile moves the dot`, `to ${(share * 100).toFixed(1)}%, dot moved ${moved.toFixed(0)} px on the map`);
        const read = await page.evaluate(() => ["read-d", "read-t", "read-e"].map((id) => document.getElementById(id).textContent));
        check(read[0] === units.joinParts(units.distanceParts(after.d, hike.units)) && / in$/.test(read[1]) && /^at /.test(read[2]), `readout ${w}px: distance, time in and height, each labelled`, read.join(" | "));

        // Keys on the scrubber: modified arrows pass through; Space and K play and pause.
        await page.focus("#profile");
        const k0 = (await probe(page)).d;
        await page.keyboard.press("Alt+ArrowRight");
        await page.keyboard.press("Control+ArrowRight");
        const k1 = (await probe(page)).d;
        await page.keyboard.press("ArrowRight");
        const k2 = (await probe(page)).d;
        await page.keyboard.press("Space");
        const k3 = (await probe(page)).playing;
        await page.keyboard.press("k");
        const k4 = (await probe(page)).playing;
        check(k1 === k0 && Math.abs(k2 - k0 - after.total / 100) < 0.5 && k3 && !k4, `keys ${w}px: Alt and Ctrl arrows ignored, an arrow steps 1%, Space and K toggle play`, `${k0.toFixed(0)}, ${k1.toFixed(0)}, ${k2.toFixed(0)} m; play ${k3}, ${k4}`);

        // The lane: one tab stop, arrows move along it; a focused mark rings its face.
        await page.focus(".rc-lane button[tabindex='0']");
        await page.keyboard.press("ArrowRight");
        const lane = await page.evaluate(() => {
          const b = document.activeElement;
          return { inLane: !!b.closest(".rc-lane"), index: [...document.querySelectorAll(".rc-lane button")].indexOf(b), ring: getComputedStyle(b.querySelector("span")).boxShadow, tabs: [...document.querySelectorAll(".rc-lane button")].map((x) => x.tabIndex) };
        });
        check(lane.inLane && lane.index === 1 && lane.ring !== "none" && lane.tabs.filter((t) => t === 0).length === 1, `lane ${w}px: arrows move the one tab stop, the ring sits on the face`, `focus on mark ${lane.index}, ring ${lane.ring.slice(0, 40)}`);

        // The map's keys act at once: plus zooms in a whole step with no animation.
        await page.focus(".maplibregl-canvas");
        const z0 = (await page.evaluate(() => window.__recap.map.map.getZoom()));
        await page.keyboard.press("+");
        const z1 = await page.evaluate(() => window.__recap.map.map.getZoom());
        check(Math.abs(z1 - z0 - 1) < 1e-6, `map keys ${w}px: plus zooms in at once`, `${z0.toFixed(2)} to ${z1.toFixed(2)} in the same frame`);

        // Covered dot: at every 1% of the track the follow camera ends with the dot in sight.
        if (w === 360 || w === 1280) {
          await page.evaluate(() => window.__recap.map.follow());
          let coveredAt = [];
          let maxLift = 0;
          for (let i = 0; i <= 100; i++) {
            const res = await page.evaluate(async (share) => {
              const r = window.__recap;
              r.jump(r.probe().total * share);
              const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
              await sleep(300);
              for (let t = 0; t < 40; t++) {
                const c = r.probe().camera;
                if (!c.covered) {
                  await sleep(150);
                  if (!r.probe().camera.covered) return { ok: true, lift: r.probe().camera.lift };
                }
                await sleep(100);
              }
              return { ok: false, lift: r.probe().camera.lift };
            }, i / 100);
            maxLift = Math.max(maxLift, res.lift);
            if (!res.ok) coveredAt.push(i);
          }
          check(coveredAt.length === 0, `covered dot ${w}px: in sight at every 1% of the track`, `${101 - coveredAt.length} of 101 positions clear${coveredAt.length ? `, covered at ${coveredAt.join(",")}%` : ""}, most tilt-down used ${(maxLift * 100).toFixed(0)}%`);
        }
      }
      await ctx.close();
    }

    // The flyover: autoplay on the first visit, the dot moving from the tap, pause, the drag turn,
    // a photo as the dot passes, the card held, the viewer pausing play.
    {
      const { ctx, page } = await open(w, h, scheme);
      await idle(page);
      await page.waitForFunction(() => window.__recap.probe().playing, null, { timeout: 15_000 }).catch(() => {});
      const p0 = await probe(page);
      await page.waitForTimeout(3000);
      const p1 = await probe(page);
      if (first) check(p0.playing && p1.following && p1.d > p0.d + 200, `play ${w}px: autoplays on a first visit and follows the dot`, `following ${p1.following}, ${p0.d.toFixed(0)} m to ${p1.d.toFixed(0)} m in 3 s`);
      await page.click("#play");
      const p2 = await probe(page);
      await page.waitForTimeout(800);
      const p3 = await probe(page);
      if (first) check(!p3.playing && p3.d === p2.d, `pause ${w}px: the dot stops`, `${p2.d.toFixed(1)} m, then ${p3.d.toFixed(1)} m`);
      await capture(page, "flyover", w, scheme);

      if (first) {
        await page.evaluate(() => scrollTo(0, 0));
        const map = await page.locator("#map").boundingBox();
        const b1 = (await probe(page)).bearing;
        await page.mouse.move(map.x + map.width * 0.6, map.y + map.height * 0.6);
        await page.mouse.down();
        await page.mouse.move(map.x + map.width * 0.3, map.y + map.height * 0.6, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(200);
        const b2 = (await probe(page)).bearing;
        const dragged = ((((b2 - b1) % 360) + 540) % 360) - 180;
        check(Math.abs(dragged) > 20, `drag turn ${w}px: dragging the map sideways turns the view around the dot`, `${dragged.toFixed(1)} degrees`);

        // Into the follow view from the whole hike: the dot moves from the tap while the camera
        // travels; a wheel during that move retargets the zoom and the tilt still arrives. Timing
        // runs in the page, so a slow headless renderer cannot stretch it.
        await page.click("#whole");
        await page.waitForTimeout(1200);
        const q0 = await page.evaluate(async () => {
          const r = window.__recap;
          r.jump(0);
          await r.play();
          const t0 = performance.now();
          while (r.probe().d === 0 && performance.now() - t0 < 3000) await new Promise((s) => requestAnimationFrame(s));
          return { ...r.probe(), ms: Math.round(performance.now() - t0) };
        });
        const zBefore = q0.camera.zoom;
        await page.mouse.move(map.x + map.width / 2, map.y + map.height / 2);
        await page.mouse.wheel(0, -600);
        await page.waitForTimeout(1600);
        const q1 = await probe(page);
        const wantPitch = 62 + (20 - 62) * q1.camera.lift;
        const zoomDefault = (phone ? 14.6 : 15.1) - q1.camera.lift;
        check(q0.d > 0 && q0.camera.intro && !q1.camera.intro && Math.abs(q1.camera.pitch - wantPitch) < 2 && q1.camera.zoom > zoomDefault + 0.1, `intro ${w}px: the dot moves from the tap, input mid-move retargets and the tilt arrives`, `dot moving after ${q0.ms} ms with the camera still travelling; pitch ${q1.camera.pitch.toFixed(1)} (target ${wantPitch.toFixed(1)}), zoom ${zBefore.toFixed(2)} to ${q1.camera.zoom.toFixed(2)}`);
        await page.evaluate(() => window.__recap.pause());
        // Pause during the camera move: everything stops where it is.
        await page.click("#whole");
        await page.waitForTimeout(1200);
        const s01 = await page.evaluate(async () => {
          const r = window.__recap;
          await r.play();
          await new Promise((s) => setTimeout(s, 200));
          r.pause();
          const a = r.probe().camera;
          await new Promise((s) => setTimeout(s, 500));
          return [a, r.probe().camera];
        });
        check(!s01[0].intro && Math.abs(s01[1].pitch - s01[0].pitch) < 0.01 && Math.abs(s01[1].zoom - s01[0].zoom) < 0.001, `pause ${w}px: pausing mid-move stops the camera`, `pitch ${s01[0].pitch.toFixed(2)} then ${s01[1].pitch.toFixed(2)}`);
      }

      // Play from just before the first photo until the dot passes it; the photo must show.
      const card = await page.evaluate(async (d) => {
        const r = window.__recap;
        r.jump(d);
        await r.play();
        const t0 = performance.now();
        while (r.probe().photo !== 0 && performance.now() - t0 < 20000) await new Promise((s) => requestAnimationFrame(s));
        r.pause();
        const img = document.getElementById("card-img");
        const at = document.getElementById("card-at");
        const name = document.getElementById("card-name");
        return { shown: r.probe().photo === 0, hidden: document.getElementById("card").hidden, at: at.textContent, name: name.textContent, atWeight: getComputedStyle(at).fontWeight, atInk: getComputedStyle(at).color, nameInk: getComputedStyle(name).color, ink: getComputedStyle(document.body).color, src: img.getAttribute("src") };
      }, Math.max(0, photo0.d - 80));
      if (first) check(card.shown && !card.hidden && card.name === "Hawk Hill view" && card.atWeight === "700" && card.atInk === card.ink && card.nameInk !== card.ink, `photo ${w}px: the named photo shows as the dot passes, distance bold in ink, name lighter`, `"${card.at}" then "${card.name}"`);
      await page.waitForFunction(() => document.getElementById("card-img").complete, null, { timeout: 5000 }).catch(() => {});
      await capture(page, "photo", w, scheme);
      if (first) {
        // A focused card stays up while the dot moves on, and goes once focus leaves.
        const held = await page.evaluate(async ([near, far]) => {
          const r = window.__recap;
          r.jump(near);
          document.getElementById("card-open").focus();
          r.jump(far);
          const kept = !document.getElementById("card").hidden;
          document.activeElement.blur();
          await new Promise((s) => setTimeout(s, 50));
          return [kept, document.getElementById("card").hidden];
        }, [photo0.d + 5, Math.min(photo0.d + 1500, hike.track[hike.track.length - 1][4] - 1)]);
        check(held[0] && held[1], `card ${w}px: a focused card stays up as the dot moves on, then goes`, `held ${held[0]}, then hidden ${held[1]}`);
        // Opening a photo pauses the flyover.
        const v = await page.evaluate(async (d) => {
          const r = window.__recap;
          r.jump(d);
          await r.play();
          document.getElementById("card-open").click();
          return r.probe();
        }, photo0.d + 5);
        check(!v.playing && v.viewing === 0, `viewer ${w}px: opening a photo pauses the flyover`, `playing ${v.playing}, viewing ${v.viewing}`);
        await page.click("#view-close");
      }
      await page.evaluate((d) => window.__recap.jump(d), photo0.d + 5);
      await page.waitForTimeout(200);
      await page.click("#card-open");
      await page.waitForTimeout(300);
      await capture(page, "viewer", w, scheme, { scroll: false });
      await page.click("#view-close");

      // A later visit on the same device opens paused on the whole hike.
      if (first) {
        await page.reload();
        await idle(page);
        await page.waitForTimeout(1800);
        const again = await probe(page);
        check(!again.playing && again.d === 0 && !again.following, `second visit ${w}px: opens paused on the whole hike`, `playing ${again.playing}, following ${again.following}`);
      }
      await ctx.close();
    }

    // Phones, touch: in the whole hike one finger scrolls the page and two move the map; on the
    // profile, up and down scrolls, sideways scrubs, a still tap commits on lift.
    if (phone && first) {
      const { ctx, page } = await open(w, h, scheme, { reduced: true });
      await idle(page);
      const map = await page.locator("#map").boundingBox();
      const c0 = await page.evaluate(() => ({ c: window.__recap.map.map.getCenter(), y: scrollY, coop: window.__recap.map.map.cooperativeGestures.isEnabled() }));
      await touchDrag(page, ctx, line([map.x + map.width / 2, map.y + map.height * 0.7], [map.x + map.width / 2, map.y + map.height * 0.2]));
      const c1 = await page.evaluate(() => ({ c: window.__recap.map.map.getCenter(), y: scrollY }));
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(200);
      const mapNow = await page.locator("#map").boundingBox();
      await touchDrag(page, ctx, line([mapNow.x + 80, mapNow.y + mapNow.height * 0.7], [mapNow.x + 80, mapNow.y + mapNow.height * 0.3]), 2);
      const c2 = await page.evaluate(() => ({ c: window.__recap.map.map.getCenter(), y: scrollY }));
      const still = Math.abs(c1.c.lng - c0.c.lng) + Math.abs(c1.c.lat - c0.c.lat) < 1e-7;
      const movedMap = Math.abs(c2.c.lng - c1.c.lng) + Math.abs(c2.c.lat - c1.c.lat) > 1e-5;
      check(c0.coop && c1.y > 50 && still && movedMap, `touch ${w}px: in the whole hike one finger scrolls the page, two move the map`, `one finger scrolled ${Math.round(c1.y)} px with the map still ${still}; two fingers moved the map ${movedMap}`);
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(200);
      // The profile.
      await page.evaluate(() => document.getElementById("profile").scrollIntoView({ block: "center" }));
      await page.waitForTimeout(200);
      let pb = await page.locator("#profile").boundingBox();
      const d0 = (await probe(page)).d;
      const y0 = await page.evaluate(() => scrollY);
      await touchDrag(page, ctx, line([pb.x + pb.width * 0.5, pb.y + pb.height * 0.8], [pb.x + pb.width * 0.52, pb.y + pb.height * 0.8 - 120]));
      const dv = (await probe(page)).d;
      const yv = await page.evaluate(() => scrollY);
      pb = await page.locator("#profile").boundingBox();
      await touchDrag(page, ctx, line([pb.x + pb.width * 0.2, pb.y + pb.height / 2], [pb.x + pb.width * 0.6, pb.y + pb.height / 2 + 6]));
      const ds = await probe(page);
      await touchDrag(page, ctx, [[pb.x + pb.width * 0.3, pb.y + pb.height / 2]]);
      const dt = await probe(page);
      check(dv === d0 && yv !== y0 && Math.abs(ds.d / ds.total - 0.6) < 0.03 && Math.abs(dt.d / dt.total - 0.3) < 0.02, `touch ${w}px: on the profile, up and down scrolls, sideways scrubs, a still tap commits`, `vertical: d ${d0.toFixed(0)} to ${dv.toFixed(0)} m, page ${y0} to ${yv}; sideways to ${((ds.d / ds.total) * 100).toFixed(0)}%; tap to ${((dt.d / dt.total) * 100).toFixed(0)}%`);
      await ctx.close();
    }

    // No WebGL: the stats, the profile and a flat drawing of the track, with its waypoint flag.
    {
      const { ctx, page } = await open(w, h, scheme, { glOff: true });
      await idle(page);
      const flat = await page.evaluate(() => ({ gl: document.getElementById("app").dataset.gl, svg: !!document.querySelector(".rc-flat"), flags: document.querySelectorAll(".rc-flat-flag").length, credits: getComputedStyle(document.querySelector(".rc-credits")).display, stats: document.querySelectorAll("#lead dd, #second dd").length }));
      await capture(page, "nogl", w, scheme);
      if (first) {
        const cx0 = await page.evaluate(() => document.querySelector(".rc-flat circle:last-of-type").getAttribute("cx"));
        await page.focus("#profile");
        await page.keyboard.press("PageUp");
        await page.keyboard.press("PageUp");
        const cx1 = await page.evaluate(() => document.querySelector(".rc-flat circle:last-of-type").getAttribute("cx"));
        check(flat.gl === "off" && flat.svg && flat.stats === 5 && flat.flags === hike.waypoints.length && flat.credits === "none" && cx0 !== cx1, `no WebGL ${w}px: stats, profile, a flat drawing with its waypoint flag, no map credits`, `${flat.flags} flag, credits ${flat.credits}, cx ${cx0} to ${cx1}`);
      }
      await ctx.close();
    }

    // Files that arrive but cannot be shown: damaged, not JSON, an unknown format.
    for (const [state, id] of [["damaged", id3], ["notjson", idNotJson], ["format2", idFormat2]]) {
      if (state !== "damaged" && !first) continue;
      const { ctx, page } = await open(w, h, scheme, { url: urlOf(id) });
      const broken = await stateIs(page, "error");
      const title = await page.evaluate(() => document.getElementById("state-title").textContent);
      if (first) check(broken && title === "This recap cannot be shown", `${state} ${w}px: shows "This recap cannot be shown"`, title);
      await capture(page, state, w, scheme);
      await ctx.close();
    }

    // A recap that does not exist, and one that failed to load.
    {
      const { ctx, page } = await open(w, h, scheme, { url: `${W}/r/${randomBytes(16).toString("hex")}/` });
      await stateIs(page, "missing");
      await capture(page, "missing", w, scheme);
      await ctx.close();
    }
    {
      const { ctx, page } = await open(w, h, scheme, { hold: (route) => route.abort("failed"), failing: true });
      await stateIs(page, "error");
      await capture(page, "error", w, scheme);
      await ctx.close();
    }
  }
}

// ---- the other fixtures, at 360 and 1280 -------------------------------------------------------------

for (const [w, h] of quick ? [[1280, 800]] : [[360, 780], [1280, 800]]) {
  // Forty photos: the lane merges marks closer than 44 px; the viewer steps through all forty.
  {
    const f = fix.photos40;
    const { ctx, page } = await open(w, h, "light", { url: urlOf(f.id), reduced: true });
    await idle(page);
    const lane = (await probe(page)).lane;
    const xs = lane.map((g) => g.x);
    const tight = xs.slice(1).filter((x, i) => x - xs[i] < 44 - 0.01).length;
    const laneW = await page.evaluate(() => document.getElementById("lane").clientWidth);
    const inside = xs.every((x) => x >= 22 - 0.01 && x <= laneW - 22 + 0.01);
    const total = lane.reduce((s, g) => s + g.count, 0);
    check(tight === 0 && inside && total === f.hike.photos.length + f.hike.waypoints.length && lane.some((g) => g.count > 1), `lane ${w}px: 41 marks in ${lane.length} buttons, none closer than 44 px, all inside`, `counts ${lane.map((g) => g.count).join(",")}`);
    await capture(page, "photos40", w, "light");
    await page.click('.rc-thumbs button[data-photo="0"]');
    await page.keyboard.press("ArrowRight");
    const v1 = await page.evaluate(() => [window.__recap.probe().viewing, document.getElementById("view-name").textContent]);
    await page.click("#view-next");
    const v2 = (await probe(page)).viewing;
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    const v3 = (await probe(page)).viewing;
    check(v1[0] === 1 && v1[1] === "Photo 2 of 40" && v2 === 2 && v3 === 39, `viewer ${w}px: Right, Next and Left step through forty photos and wrap`, `${v1[1]}, then ${v2 + 1}, then ${v3 + 1} of 40`);
    await capture(page, "viewer40", w, "light", { scroll: false });
    await ctx.close();
  }
  // No elevation: a flat profile, no height in the readout, no high point.
  {
    const f = fix.noelev;
    const { ctx, page } = await open(w, h, "light", { url: urlOf(f.id), reduced: true });
    await idle(page);
    const r = await page.evaluate(() => ({ high: document.querySelector('#second [data-stat="high"] dd').textContent, readE: document.getElementById("read-e").textContent, name: document.querySelector(".rc-pin-name")?.textContent ?? null }));
    check(f.hike.stats.elevationSource === "none" && r.high === "Unknown" && r.readE === "" && r.name === "Lunch spot", `no elevation ${w}px: high point Unknown, no height in the readout, the named waypoint shows its name`, `${r.high}, readout "${r.readE}", pin "${r.name}"`);
    await capture(page, "noelev", w, "light");
    await ctx.close();
  }
  // A long hike: the flyover holds at its 90 s cap.
  {
    const f = fix.long;
    const { ctx, page } = await open(w, h, "light", { url: urlOf(f.id), reduced: true });
    await idle(page);
    const p = await probe(page);
    check(p.seconds === 90 && p.total > 15000, `long ${w}px: a ${(p.total / 1000).toFixed(1)} km hike plays in the 90 s cap`, `${p.seconds} s`);
    await capture(page, "long", w, "light");
    await ctx.close();
  }
  // Titles in other languages and lengths.
  for (const [key, locale] of TITLES) {
    const { ctx, page } = await open(w, h, "light", { url: urlOf(titleIds[key]), reduced: true });
    await idle(page);
    await page.evaluate(() => document.fonts.ready);
    const t = await titleLines(page);
    const fontOk = key === "vi" ? t.fonts.includes("vietnamese.woff2") : key === "pl" ? t.fonts.includes("latin-ext.woff2") : true;
    const rtlOk = key === "ar" ? t.rtl : !t.rtl;
    check(!t.overflow && t.short.length === 0 && t.lang === locale && t.whereLang === locale && fontOk && rtlOk, `title ${key} ${w}px: fits or wraps in full lines, lang ${locale}${key === "ar" ? ", right to left" : ""}${key === "vi" || key === "pl" ? ", its Roboto subset loaded" : ""}`, `${t.lines.length} line(s) at ${t.size}: ${t.lines.map((l) => `"${l}"`).join(" / ")}; fonts ${t.fonts.join(",")}`);
    await capture(page, `title-${key}`, w, "light", { titleRule: true });
    await ctx.close();
  }
}

check(consoleErrors.length === 0, "no page errors or console errors (404 tiles aside)", consoleErrors.slice(0, 5).join(" | "));
const notIndexed = robots.filter((r) => !/noindex/.test(r.tag));
check(notIndexed.length === 0, `noindex on every /r/ response (${robots.length} checked)`, notIndexed.slice(0, 3).map((r) => r.path).join(", "));

// ---- the repo's own gates on the served page -------------------------------------------------------

const gate = (cmd) => {
  try {
    const out = execFileSync(process.execPath, [join(REPO, ".github/gates/gate.mjs"), ...cmd], { encoding: "utf8", env: { ...process.env, GATES_PLAYWRIGHT: resolve(dirname(playwrightPath), "../..") }, stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
};
const gp = gate(["page", URL0, "--widths", "360,390,412"]);
check(gp.code === 0, "gate page --widths 360,390,412", gp.out.trim().split("\n").slice(-6).join(" | "));
const gr = gate(["responsive", URL0]);
check(gr.code === 0, "gate responsive", gr.out.trim().split("\n").slice(-6).join(" | "));
// D.8: the simplicity scan on the recap, view "recap", at 390 px. The blocking sections of the
// `simplicity` block in rules.json must pass; its one named exception (the flyover that starts
// itself once per device, section 13) is honoured by view name.
{
  const R = JSON.parse(readFileSync(join(REPO, ".github/gates/rules.json"), "utf8")).simplicity;
  const simOut = join(gateOut, "simplicity");
  mkdirSync(simOut, { recursive: true });
  let ran = true;
  try {
    execFileSync(process.execPath, [join(APP, "app/test/simplicity.mjs"), "--views", `recap=${URL0}`, "--widths", "390", "--theme", "light", "--out", simOut, "--playwright", dirname(resolve(playwrightPath))], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (err) {
    ran = false;
    check(false, "simplicity scan of the recap ran", String(err.stderr ?? err).split("\n")[0]);
  }
  if (ran) {
    const view = JSON.parse(readFileSync(join(simOut, "simplicity.json"), "utf8")).views[0];
    const bad = R.blocking.filter((n) => view.rules?.[n]?.status === "fail" && !R.exceptions.some((e) => e.view === "recap" && e.section === n));
    check(!view.error && !bad.length, `simplicity: recap passes sections ${R.blocking.join(", ")} (section 13 excepted by ruling)`, view.error ?? bad.map((n) => `section ${n}: ${view.rules[n].offenders.slice(0, 2).join("; ")}`).join(" | "));
  }
}

// ---- DELETE removes everything ------------------------------------------------------------------

await harnessPage.evaluate(([id, c]) => window.removeRecap(id, c), [id2, config]);
await harnessPage.evaluate(([id, c]) => window.removeRecap(id, c), [id3, config]);
for (const id of [...Object.values(fix).map((f) => f.id), ...Object.values(titleIds), idNotJson, idFormat2]) await harnessPage.evaluate(([i, c]) => window.removeRecap(i, c), [id, config]);
await harnessPage.evaluate(([id, c]) => window.removeRecap(id, c), [rec.id, config]);
let left = 0;
for (const [path] of files) if ((await fetch(`${W}/r/${rec.id}/${path}`)).status !== 404) left++;
for (const path of ["hike.json", "og.png"]) if ((await fetch(`${W}/r/${id2}/${path}`)).status !== 404) left++;
check(left === 0 && (await get(`/r/${rec.id}/`)).status === 404 && (await get(`/r/${id2}/`)).status === 404, "deleteRecap removes every file", `${files.length + 2} files checked, ${left} left`);

await browser.close();
stop();

const tiles = files.filter(([p]) => p.startsWith("base/") || p.startsWith("terrain/"));
writeFileSync(join(OUT, "gate.json"), JSON.stringify({ results, audits, recap: { id: rec.id, files: files.length, bytes: rec.bytes, kinds: rec.kinds, tiles: hike.tiles } }, null, 2));
console.log(`\nrecap: ${files.length} files, ${(rec.bytes / 1048576).toFixed(2)} MB; base tiles ${hike.tiles.base.count}, terrain tiles ${hike.tiles.terrain.count} (${tiles.length} files); track ${hike.track.length} points`);
console.log(`audits: ${audits.length} captures, lowest contrast ${Math.min(...audits.map((a) => a.min)).toFixed(2)}:1`);
console.log(`screenshots: ${SHOTS}`);
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
