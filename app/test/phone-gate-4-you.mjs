// Phase 4 phone gate for the You tab (lane M): milestones, park stamps and the hike summary, run by
// the overseer in the phase's batched phone session from a debug build of main:
//
//   node app/test/phone-gate-4-you.mjs <out dir> [--hike c-goga-gerbode-valley-loop-trail] [--metres 2000] [--speed 10]
//   node app/test/phone-gate-4-you.mjs --selftest <out dir> [--playwright <dir>]   (no phone: step 2 headless)
//
// Needs: the app open, the phone unlocked, the pack ready with norcal-parks.json in it, and the
// Mac on Wi-Fi (phone-cdp.mjs checks en0). It never switches radios.
//
// 1. A test hike: the curated hike followed by the plugin's debug replay over its first
//    --metres, stopped and saved through the Record tab. A replay never opens the summary by
//    itself, so the debug hook window.__sb.live.openSummary opens it later.
// 2. Measured in the phone's own WebView: reading norcal-parks.json and indexing it, with the JS
//    heap before and after (DevTools Runtime.getHeapUsage after a collection, and
//    performance.memory where the WebView has it), and the stamp lookup over the test hike's good
//    fixes, cold and warm. The code measured is app/src/you/stamps.ts itself, its types stripped
//    here and run in the page; its answer must equal the parks the You tab stored for the hike.
// 3. Captured in light and dark, each audited in the phone's own WebView (audit.mjs): the You tab
//    at Milestones, at the Park stamps strip, the stamps page, one stamp opened to its hikes, and
//    the test hike's summary, top and end. Shots are 4you-<state>-<scheme>.png in <out dir>.
// 4. The test hike goes to the trash through the app's own Delete; the owner's tracks are hashed
//    before and after; the owner's user data is saved first and put back (guardOwnerData, which
//    writes it to disk with the share secret blanked). The theme in use is put back as it was.
//
// Every input goes through requireFocus first, the DevTools clicks included: CalTrails (or the
// picker) in front and no call in progress. Other apps get no input, ever.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { audit } from "./audit.mjs";
import { phoneSession, sleep } from "./phone-cdp.mjs";
import { OWNER_TRACKS, PKG, REMOTE_FILES, currentFocus, guardOwnerData, requireFocus, sha256OnPhone } from "../../native/phone/lib.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP = resolve(HERE, "../..");
const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const SELFTEST = argv.includes("--selftest");
const outArg = SELFTEST ? opt("--selftest") : argv[0] && !argv[0].startsWith("--") ? argv[0] : null;
if (!outArg || outArg.startsWith("--")) {
  console.error("usage: phone-gate-4-you.mjs <out dir> [--hike c-goga-gerbode-valley-loop-trail] [--metres 2000] [--speed 10]\n       phone-gate-4-you.mjs --selftest <out dir> [--playwright <dir>]");
  process.exit(2);
}
const HIKE = opt("--hike", "c-goga-gerbode-valley-loop-trail");
const METRES = Number(opt("--metres", "2000"));
const SPEED = Number(opt("--speed", "10"));
const GGNRA = "p-golden-gate-national-recreation-area";
const note = (msg) => console.log(`note  ${msg}`);

// ---- step 2, shared by the phone and the self test ----------------------------------------------

/** app/src/you/stamps.ts as a script body: types stripped, `export` dropped. */
function stampsScript() {
  const ts = readFileSync(join(APP, "app/src/you/stamps.ts"), "utf8");
  return stripTypeScriptTypes(ts, { mode: "strip" }).replace(/^export\s+(?=(class|function|const|let|async)\b)/gm, "");
}

/**
 * Reads and indexes the park file in the page, then looks up a track's points twice (cold, with
 * the rings' bands built on first use, and warm). `fileExpr` gives the park file as a Blob,
 * `pointsExpr` the track's good fixes as [lon, lat]. The index stays on window.__sbGateParks until
 * dropParks, so the heap can be read with it held.
 */
const measureExpr = (fileExpr, pointsExpr) => `(async () => {
  ${stampsScript()}
  const f = await (${fileExpr});
  if (!f) return { error: "the pack has no parks file" };
  const memBefore = performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null;
  let t = performance.now();
  const text = await f.text();
  const readMs = performance.now() - t;
  t = performance.now();
  const index = ParkIndex.parse(text);
  const indexMs = performance.now() - t;
  const points = await (${pointsExpr});
  t = performance.now();
  const hits = index.stampsFor(points);
  const coldMs = performance.now() - t;
  t = performance.now();
  index.stampsFor(points);
  const warmMs = performance.now() - t;
  window.__sbGateParks = index;
  const memAfter = performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null;
  return { bytes: f.size, parks: index.size, sig: index.sig, readMs, indexMs, points: points.length, coldMs, warmMs, hits: hits.map((h) => h.id), names: hits.map((h) => h.name), memBefore, memAfter };
})()`;

/** Heap in use after a full collection, from DevTools. `send(method)` resolves the method's result. */
async function heapNow(send) {
  await send("HeapProfiler.collectGarbage").catch(() => {});
  const h = await send("Runtime.getHeapUsage").catch(() => null);
  return h ? { usedMB: +(h.usedSize / 1048576).toFixed(1), totalMB: +(h.totalSize / 1048576).toFixed(1) } : null;
}

/** Step 2 against any page: heap, read and index, lookup, heap with the index held, heap after. */
async function measure(evaluate, send, fileExpr, pointsExpr) {
  const heapBefore = await heapNow(send);
  const m = await evaluate(measureExpr(fileExpr, pointsExpr), 300_000);
  if (m?.error) return m;
  const heapHeld = await heapNow(send);
  await evaluate("(() => { delete window.__sbGateParks; return 1; })()");
  const heapAfter = await heapNow(send);
  const round = (v) => +v.toFixed(1);
  return {
    ...m,
    readMs: round(m.readMs),
    indexMs: round(m.indexMs),
    coldMs: round(m.coldMs),
    warmMs: round(m.warmMs),
    heap: { before: heapBefore, withIndex: heapHeld, dropped: heapAfter, indexMB: heapBefore && heapHeld ? +(heapHeld.usedMB - heapBefore.usedMB).toFixed(1) : null },
  };
}

// ---- the self test: step 2 in headless Chromium on this Mac's pack ------------------------------
if (SELFTEST) {
  const OUT = resolve(outArg);
  mkdirSync(OUT, { recursive: true });
  const PLAYWRIGHT = opt("--playwright", process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
  const { decode } = await import(join(APP, "app/src/you/test/fixtures.mjs"));
  const search = JSON.parse(readFileSync(join(APP, "pipeline/out/norcal/norcal-search.json"), "utf8"));
  const geometry = readFileSync(join(APP, "pipeline/out/norcal/norcal-geometry.jsonl"));
  const h = search.hikes.find((x) => x.id === HIKE);
  const line = JSON.parse(geometry.subarray(h.detail[0], h.detail[0] + h.detail[1]).toString("utf8")).lines.flatMap(decode);
  // Points every 2.6 m over the first --metres of the line, as the phone's replay walks it.
  const pts = [];
  let d = 0;
  for (let i = 1; i < line.length && d <= METRES; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const seg = Math.hypot((b[0] - a[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110_574);
    for (let s = 0; s < seg && d + s <= METRES; s += 2.6) pts.push([a[0] + ((b[0] - a[0]) * s) / seg, a[1] + ((b[1] - a[1]) * s) / seg]);
    d += seg;
  }
  const server = spawn(process.execPath, [join(HERE, "serve.mjs"), OUT, "4640"], { stdio: "ignore" });
  await sleep(500);
  const { chromium } = await import(join(PLAYWRIGHT, "index.mjs"));
  const browser = await chromium.launch();
  let ok = false;
  try {
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:4640/packs/manifest.json");
    const cdp = await page.context().newCDPSession(page);
    const r = await measure((expr) => page.evaluate(expr), (m, p) => cdp.send(m, p), 'fetch("/packs/norcal-parks.json").then((r) => (r.ok ? r.blob() : null))', JSON.stringify(pts));
    writeFileSync(join(OUT, "phone-gate-4-you-selftest.json"), JSON.stringify(r, null, 2));
    ok = !r.error && r.hits.includes(GGNRA) && r.parks > 0 && r.heap.before && r.heap.withIndex;
    console.log(`${ok ? "pass" : "FAIL"}  self test, headless on this Mac: stamps.ts runs in a page as the phone gate runs it`, JSON.stringify({ parks: r.parks, readMs: r.readMs, indexMs: r.indexMs, points: r.points, coldMs: r.coldMs, warmMs: r.warmMs, hits: r.names, heap: r.heap, memory: r.memBefore ? "present" : "absent" }));
  } catch (e) {
    console.log(`FAIL  self test: ${e.message}`);
  } finally {
    await browser.close();
    server.kill();
  }
  process.exit(ok ? 0 : 1);
}

// ---- the phone ------------------------------------------------------------------------------------
const TRACKS = `${REMOTE_FILES}/tracks`;
const session = phoneSession(outArg, "phone-gate-4-you", { radios: false });
const { OUT, result, save } = session;
const checks = (result.checks = []);
const check = (ok, what, detail = "") => {
  checks.push({ ok: Boolean(ok), what, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
  save();
  return Boolean(ok);
};
const exists = (path) => spawnSync("adb", ["shell", `test -f '${path}' && echo yes`], { encoding: "utf8" }).stdout.trim() === "yes";
const stampId = (tag) => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${tag}`;
};
const night = (on) => {
  spawnSync("adb", ["shell", "cmd", "uimode", "night", on ? "yes" : "no"]);
  return sleep(1800);
};
const R = 6371008.8;
const hav = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

// ---- owner safety --------------------------------------------------------------------------------
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${TRACKS}/${id}.jsonl`, `${TRACKS}/${id}.meta.json`]);
const hashOwner = () => Object.fromEntries(ownerFiles.map((f) => [f, exists(f) ? sha256OnPhone(f) : null]));
const ownerBefore = hashOwner();
result.ownerHashesBefore = ownerBefore;
check(Object.values(ownerBefore).every(Boolean), "the owner's two tracks and their meta files are on the phone", `${Object.keys(ownerBefore).length} files hashed`);

await session.launch();
let cdp = await session.connect();
await cdp.until("window.__sb && window.__sb.packs && window.__sb.packs.state.phase === 'ready' && window.__sb.live && window.__sb.live.openSummary && window.__sbYou", 600_000);
const guard = await guardOwnerData(join(OUT, "owner"), "gate 4 you");
const testHikes = [];
// The theme in use when the gate began: Light and Dark captures need Same as the phone, and the
// cleanup puts the theme back (the settings mirror and user data are guardOwnerData's).
const themeBefore = await cdp.evaluate("document.documentElement.dataset.theme || 'system'");
result.themeBefore = themeBefore;
guard.onCleanup(async (p) => {
  await p.evaluate(`(() => { window.__sbSetLook && window.__sbSetLook(${JSON.stringify(themeBefore)}); return 1; })()`).catch(() => {});
  const list = await p.plugin("listTracks");
  const live = list.ok ? list.value.tracks.map((t) => t.hikeId) : [];
  for (const id of testHikes) {
    if (!live.includes(id)) continue;
    const st = await p.plugin("status");
    if (st.ok && st.value.recording && st.value.hikeId === id) await p.plugin("stop");
    const del = await p.plugin("deleteTrack", { hikeId: id });
    note(`cleanup: ${id} to the trash: ${del.ok ? "done" : `${del.code} ${del.message}`}`);
  }
});

const js = (expr, ms) => cdp.evaluate(expr, ms);
const live = (call, ms) => js(`(async () => window.__sb.live.${call})()`, ms);
const send = async (method, params) => (await cdp.send(method, params))?.result;
/** A click in the page, the app's own button, after the same focus check as any tap. */
const click = async (selector, what) => {
  requireFocus(what);
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  if (!ok) throw new Error(`${what}: ${selector} is not on screen`);
};
/** Waits for the You tab's work: facts, the page shown, maps drawn. */
const youIdle = async () => {
  await cdp.until("document.querySelector('#panel-you') && document.querySelector('#panel-you').dataset.ready === 'true'", 180_000);
  await js("(async () => { await window.__sbYou.idle(); await (window.__sbYouMapsIdle ? window.__sbYouMapsIdle() : 0); return 1; })()", 180_000);
  await sleep(600);
};
const shot = async (name) => {
  for (let i = 0; i < 20 && !new RegExp(`${PKG}/`).test(currentFocus()); i++) await sleep(500);
  if (!new RegExp(`${PKG}/`).test(currentFocus())) {
    check(false, `capture ${name}: CalTrails was not in front, nothing captured`, currentFocus());
    return false;
  }
  session.shot(name);
  return true;
};
const audits = (result.audits = []);
const auditNow = async (label) => {
  const a = await js(`(${audit.toString()})()`);
  audits.push({ state: label, min: a.min, fails: a.fails, wraps: a.wraps, overflowX: a.overflowX, clipped: a.clipped, checked: a.checked });
  if (a.fails.length || a.wraps.length || a.overflowX || a.clipped.length) note(`audit ${label}: min ${a.min}, ${a.fails.length} under 7:1, ${a.wraps.length} short wraps, ${a.clipped.length} clipped, overflow ${a.overflowX}`);
};
/** A pair, light then dark, each audited; `prepare` puts the state on screen again after the switch. */
const shots = async (name, prepare = async () => true) => {
  for (const scheme of ["light", "dark"]) {
    await night(scheme === "dark");
    await sleep(500);
    if (!(await prepare())) {
      note(`${name}-${scheme}: the state is not on screen, not captured`);
      continue;
    }
    await youIdle().catch(() => {});
    if (!(await shot(`4you-${name}-${scheme}`))) continue;
    await auditNow(`${name}-${scheme}`).catch((e) => audits.push({ state: `${name}-${scheme}`, min: 0, fails: [{ error: e.message }], wraps: [], overflowX: false, clipped: [], checked: 0 }));
  }
  await night(false);
};
// "start" keeps the element's top below the status bar band (body::after, --safe-top high, drawn over
// the page), so a section's own heading is in the shot (found on the phone, 2026-11-30).
const scrollTo = (selector, block = "start") => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; if (${JSON.stringify(block)} === "start") el.style.scrollMarginTop = "calc(var(--safe-top) + 12px)"; el.scrollIntoView({ block: ${JSON.stringify(block)} }); return true; })()`);

try {
  await night(false);
  if (themeBefore !== "system") await js("(() => { window.__sbSetLook('system'); return 1; })()");

  // ---- 1. the test hike: a replay of the curated hike's first metres ----------------------------
  const planned = await live(`followHike(${JSON.stringify(HIKE)})`, 180_000);
  check(planned && planned.lengthM > 1000, "the curated hike is planned", JSON.stringify(planned));
  const route = await live("plannedRoute()");
  const walk = [];
  let t = Date.now();
  let d = 0;
  let next = 0;
  for (let i = 1; i < route.line.length && d <= METRES; i++) {
    const a = { lon: route.line[i - 1][0], lat: route.line[i - 1][1] };
    const b = { lon: route.line[i][0], lat: route.line[i][1] };
    const seg = hav(a, b);
    while (next <= d + seg && next <= METRES) {
      const f = seg ? (next - d) / seg : 0;
      const wob = 1.2 * Math.sin(walk.length * 0.7);
      walk.push({ t, lat: +(a.lat + f * (b.lat - a.lat) + (wob / R) * (180 / Math.PI)).toFixed(7), lon: +(a.lon + f * (b.lon - a.lon)).toFixed(7), alt: null, acc: 5, spd: 1.3, brg: null, hPa: null });
      t += 2000;
      next += 2.6;
    }
    d += seg;
  }
  const T = stampId("you");
  testHikes.push(T);
  const replay = await live(`replay(${JSON.stringify({ hikeId: T, fixes: walk, speed: SPEED, route: null, activity: "hike", voice: false })})`, 60_000);
  check(replay && replay.fixes === walk.length, "the debug replay started", JSON.stringify(replay));
  const total = ((replay?.durationS ?? 120) + 60) * 1000;
  const startAt = Date.now();
  for (;;) {
    const s = (await js("Capacitor.Plugins.Recorder.navState()")) ?? {};
    if (!s.recording || (s.stats?.fixes ?? 0) >= walk.length) break;
    if (Date.now() - startAt > total) throw new Error("the replay never finished");
    await sleep(1500);
  }
  await sleep(2000);
  await live("stop()", 60_000);
  await sleep(1500);
  const view = await js("window.__sbYou.state().view");
  check(view !== "summary", "Stop and save on a replay did not open the summary by itself", view);

  // The You tab reads the new hike and its parks.
  await js("(() => { window.__sb.frame.show('you'); window.__sbYou.list(); return 1; })()");
  await cdp.until(`window.__sbYou.state().hikes.some((h) => h.hikeId === ${JSON.stringify(T)} && h.facts && h.facts.parks)`, 180_000);
  await youIdle();
  const stored = await js(`window.__sbYou.state().hikes.find((h) => h.hikeId === ${JSON.stringify(T)}).facts.parks`);
  result.storedParks = stored;
  check(stored.hits.some((p) => p.id === GGNRA), "the You tab stamped the test hike Golden Gate National Recreation Area", stored.hits.map((p) => p.name).join("; "));

  // ---- 2. the park file and the lookup, measured in the phone's WebView ----------------------------
  const pointsExpr = `(async () => { let off = 0, text = ""; for (;;) { const r = await Capacitor.Plugins.Recorder.readSince({ byteOffset: off, hikeId: ${JSON.stringify(T)} }); text += r.text; if (!r.more || r.nextOffset === off) break; off = r.nextOffset; } return text.split("\\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((f) => f && typeof f.acc === "number" && f.acc <= 30).map((f) => [f.lon, f.lat]); })()`;
  const m = await measure(js, send, "window.__sb.packs.file('parks')", pointsExpr);
  result.measure = m;
  if (check(!m.error, "the pack on the phone has norcal-parks.json", m.error ?? `${(m.bytes / 1e6).toFixed(1)} MB, ${m.parks} parks, ${m.sig}`)) {
    note(`on the phone: read ${m.readMs} ms, parse and index ${m.indexMs} ms; lookup over ${m.points} fixes ${m.coldMs} ms cold, ${m.warmMs} ms warm`);
    note(`JS heap (DevTools, after a collection): ${m.heap.before?.usedMB} MB before, ${m.heap.withIndex?.usedMB} MB with a second index held (+${m.heap.indexMB} MB), ${m.heap.dropped?.usedMB} MB once dropped; performance.memory ${m.memBefore ? `${(m.memBefore.used / 1048576).toFixed(1)} to ${(m.memAfter.used / 1048576).toFixed(1)} MB` : "absent"}`);
    check(m.indexMs < 1000 && m.coldMs < 200, "the park file indexes in under a second and the lookup takes under 200 ms on the phone", `${m.indexMs} ms, ${m.coldMs} ms`);
    check(JSON.stringify([...m.hits].sort()) === JSON.stringify(stored.hits.map((p) => p.id).sort()), "stamps.ts in the page finds the same parks the You tab stored for the hike", m.names.join("; "));
  }

  // ---- 3. the screens, light and dark ------------------------------------------------------------------
  const toList = async () => {
    await js("(() => { window.__sb.frame.show('you'); window.__sbYou.list(); return 1; })()");
    await youIdle();
    return true;
  };
  await toList();
  check(await scrollTo(".you-ms"), "the You tab shows Milestones");
  await shots("milestones", async () => (await toList()) && scrollTo(".you-ms"));
  check(await scrollTo(".you-stamp-strip", "center"), "the You tab shows the Park stamps strip");
  await shots("stamp-strip", async () => (await toList()) && scrollTo(".you-stamps-sec", "center"));

  const toStamps = async () => {
    await js("(() => { window.__sb.frame.show('you'); window.__sbYou.stamps(); return 1; })()");
    await cdp.until("document.querySelector('.you-stamps:not([hidden]) .you-stamp-item')", 30_000);
    await js("document.querySelector('#panel-you').scrollTo(0, 0), 1");
    return true;
  };
  await toStamps();
  const listed = await js("[...document.querySelectorAll('.you-stamp-item')].map((i) => i.dataset.park)");
  check(listed.includes(GGNRA), "the stamps page lists Golden Gate National Recreation Area", `${listed.length} stamps`);
  await shots("stamps", toStamps);
  const row = `.you-stamp-item[data-park="${GGNRA}"] .you-stamp-row`;
  await toStamps();
  await click(row, "Open the Golden Gate stamp");
  await sleep(500);
  const opened = await js(`(() => { const r = document.querySelector(${JSON.stringify(row)}); return { expanded: r.getAttribute("aria-expanded"), hikes: [...r.nextElementSibling.querySelectorAll(".you-stamp-hike")].map((b) => b.dataset.hike) }; })()`);
  check(opened.expanded === "true" && opened.hikes.includes(T), "the Golden Gate stamp opens to its hikes, the test hike among them", JSON.stringify(opened));
  await shots("stamp-open", async () => scrollTo(row, "start"));

  const sum = await live(`openSummary(${JSON.stringify(T)})`, 120_000);
  check(sum.open && sum.hikeId === T, "the debug hook opens the test hike's summary", JSON.stringify(sum));
  const earned = await js("[...document.querySelectorAll('.you-earned-item')].map((i) => i.dataset.park ?? i.dataset.record ?? i.dataset.series + ':' + i.dataset.n)");
  result.summaryEarned = earned;
  note(`the test hike's summary shows ${earned.length ? earned.join(", ") : "nothing earned"}`);
  await shots("summary", async () => (await js("document.querySelector('#panel-you').scrollTo(0, 0), 1")) && true);
  await shots("summary-end", async () => (await js("(() => { const el = document.querySelector('#panel-you'); el.scrollTo(0, el.scrollHeight); return 1; })()")) && true);

  // ---- 4. the test hike to the trash, through the app's own Delete --------------------------------------
  await live(`openHikePage(${JSON.stringify(T)})`, 120_000);
  await click(".you-delete", "Delete the test hike");
  await sleep(2000);
  const after = (await js("Capacitor.Plugins.Recorder.listTracks()")).tracks.map((x) => x.hikeId);
  if (check(!after.includes(T), "the test hike went to the trash through the app")) testHikes.splice(testHikes.indexOf(T), 1);

  const bad = audits.filter((a) => a.fails.length || a.wraps.length || a.overflowX || a.clipped.length);
  const lowest = Math.min(...audits.map((a) => a.min));
  check(audits.length >= 12 && bad.length === 0, "every captured state passes 7:1, wraps, clipping and overflow in the phone's own WebView", `${audits.length} audits, lowest ${lowest.toFixed(2)}:1, ${bad.length} with a failure${bad.length ? `: ${bad.map((a) => a.state).join(", ")}` : ""}`);
} catch (e) {
  check(false, "the gate ran to the end", String(e?.stack ?? e).split("\n").slice(0, 3).join(" | "));
} finally {
  try {
    cdp.close();
  } catch {}
  const restored = await guard.restore();
  const after = hashOwner();
  result.ownerHashesAfter = after;
  check(restored, "the owner's user data and settings mirror were put back");
  check(JSON.stringify(after) === JSON.stringify(ownerBefore), "the owner's two tracks and meta files are byte for byte as before");
  const failed = checks.filter((c) => !c.ok).length;
  result.finished = new Date().toISOString();
  result.passed = failed === 0;
  save();
  console.log(`gate 4 you on the phone: ${checks.length - failed} of ${checks.length} checks pass`);
  process.exit(failed ? 1 : 0);
}
