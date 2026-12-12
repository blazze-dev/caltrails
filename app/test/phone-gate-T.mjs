// Phone half of job T's gate (docs/themes/HANDOFF.md section 5, items 4 to 6), for the overseer's
// batched phone session. Unattended.
//
//   node app/test/phone-gate-T.mjs <out dir> [--apk <path>]
//   node app/test/phone-gate-T.mjs --out <out dir> [--apk <path>]     (how phone-session.mjs runs --y)
//
// The APK defaults to android/app/build/outputs/apk/debug/app-debug.apk, the one the session's
// --install step puts on the phone. It is reinstalled only when it is byte for byte the APK the
// phone already has, so the build under test never changes.
//
// 1. Persistence. Liberty Cap is chosen through Settings: it is dark while the gate holds the phone
//    in light, so a leak from the phone shows, and its ground is far from Trailhead's white and the
//    WebView's white. Then a force stop and a cold start, then `adb install -r` of the same APK and
//    a cold start. After each: the stored choice, the boot log line (the settings mirror applied
//    before any tab draws), the earliest DevTools read, the status band in a capture, and the first
//    animation frame of a fresh page load, read by an init script as gate-T.mjs does headless.
// 2. A 30 s pan on the Map tab over Mount Tamalpais at z14 with real swipes, Trailhead light then
//    Liberty Cap, same camera: Liberty Cap holds within 5% of Trailhead's fps.
// 3. Every look (Trailhead light and dark, then the eleven named themes): Map and Explore, then the
//    live screen while a debug replay records. A fixed look must not follow the phone, so each look
//    is set with the phone in its own scheme and captured with the phone flipped to the other. In
//    every capture the status band (top safe area) and the gesture band (bottom safe area) are read
//    from the PNG: band colour, icon colour, their contrast, and whether the icons are light on dark
//    or dark on light as the look's scheme needs.
// 4. The swirl: running on Explore in Liberty Cap, stopped while the replay records (live screen
//    and Explore), running again once it stops.
//
// Owner safety, as phone-gate-3.mjs: the owner's two tracks are hashed before and after; their user
// data and settings mirror are saved first and put back on any exit (native/phone/lib.mjs
// guardOwnerData), with the app's remembered map view and recent hikes; the test hike goes to the
// trash through the plugin; night mode goes back to the owner's and is read back; then a fresh
// launch proves the owner's theme, user data, mirror and map view are as they were. Stay-on is put
// back by phone-cdp.mjs's exit trap, as for every phone gate. The only input sent to the phone is
// the pan's swipes, each one after requireFocus and only with CalTrails itself in front. It never
// uninstalls, clears data or touches the radios.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { phoneSession, sleep } from "./phone-cdp.mjs";
import {
  OWNER_TRACKS,
  PKG,
  REMOTE_FILES,
  adb,
  bringAppToFront,
  currentFocus,
  guardOwnerData,
  requireFocus,
  sha256OnPhone,
} from "../../native/phone/lib.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP = resolve(HERE, "..", "..");
const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const outArg = opt("--out") ?? (argv[0] && !argv[0].startsWith("--") ? argv[0] : null);
if (!outArg) {
  console.error("usage: phone-gate-T.mjs <out dir> | --out <out dir> [--apk <path>]");
  process.exit(2);
}
const APK = resolve(opt("--apk", join(APP, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk")));

const THEMES = JSON.parse(readFileSync(new URL("../../docs/themes/themes.json", import.meta.url), "utf8"));
const NAMED = THEMES.filter((t) => t.id !== "trailhead");
const BY_ID = new Map(NAMED.map((t) => [t.id, t]));
const LOOKS = ["light", "dark", ...NAMED.map((t) => t.id)];
const KNOWN = new Set(["system", ...LOOKS]);
// Trailhead's grounds: style.css --paper, and in its dark block (as gate-T.mjs).
const TRAILHEAD = { light: "#ffffff", dark: "#1c211e" };
const schemeOf = (look) => BY_ID.get(look)?.scheme ?? look;
const paperOf = (look) => BY_ID.get(look)?.ui.paper[0] ?? TRAILHEAD[look];
const nameOf = (look) => BY_ID.get(look)?.name ?? `Trailhead ${look}`;
const PERSIST = "libertycap";
const MOUNT_TAM = { center: [-122.5776, 37.9293], zoom: 14 };
// The app's own remembered map view and last viewed hikes (phone-cdp.mjs OWNER_KEYS).
const LOCAL_KEYS = ["sb.map.camera", "sb.explore.recent"];
const MIRROR = "sb.settings.v1";
// Android draws the system bar icons in its own tint; the app only picks light or dark icons. The
// clock is text, so the pass line is 4.5:1, and every capture under 7:1 is listed in the result.
const ICON_MIN = 4.5;
const TRACKS = `${REMOTE_FILES}/tracks`;
const READY = "window.__sb && window.__sb.packs && window.__sb.packs.state.phase === 'ready' && window.__sb.live";

const session = phoneSession(outArg, "phone-gate-T", { radios: false }); // gate T never switches radios
const { OUT, result, save } = session;
const checks = (result.checks = []);
const check = (ok, what, detail = "") => {
  checks.push({ ok: Boolean(ok), what, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
  save();
  return Boolean(ok);
};
const note = (msg) => console.log(`note  ${msg}`);
result.looks = [];

// ---- the phone ----------------------------------------------------------------------------------
const appInFront = async () => {
  for (let i = 0; i < 20; i++) {
    if (/com\.reductivist\.switchback\//.test(currentFocus())) return true;
    await sleep(500);
  }
  return false;
};
/** Only CalTrails is ever captured; returns the PNG's path, or null when something else was in front. */
const shot = async (name) => {
  if (!(await appInFront())) {
    check(false, `capture ${name}: CalTrails was not in front, nothing captured`, currentFocus());
    return null;
  }
  session.shot(name);
  return join(OUT, `${name}.png`);
};
/** requireFocus (no call, a known window in front), narrowed to CalTrails itself: the picker gets nothing here. */
const requireSwitchback = (what) => {
  const focus = requireFocus(what);
  if (!/com\.reductivist\.switchback\//.test(focus)) throw new Error(`refusing ${what}: the focused window is not CalTrails (${focus})`);
  return focus;
};
const pidOf = () => spawnSync("adb", ["shell", "pidof", PKG], { encoding: "utf8" }).stdout?.trim() ?? "";
const callState = () => /mCallState=(\d)/.exec(adb("shell", "dumpsys", "telephony.registry"))?.[1] ?? "0";
const exists = (path) => spawnSync("adb", ["shell", `test -f '${path}' && echo yes`], { encoding: "utf8" }).stdout.trim() === "yes";
const ownerFiles = OWNER_TRACKS.flatMap((id) => [`${TRACKS}/${id}.jsonl`, `${TRACKS}/${id}.meta.json`]);
const hashOwner = () => Object.fromEntries(ownerFiles.map((f) => [f, exists(f) ? sha256OnPhone(f) : null]));
const stampId = (tag) => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${tag}`;
};
const screenSize = () => {
  const s = adb("shell", "wm", "size");
  const m = /Override size:\s*(\d+)x(\d+)/.exec(s) ?? /Physical size:\s*(\d+)x(\d+)/.exec(s);
  if (!m) throw new Error(`no screen size in: ${s.trim()}`);
  return m.slice(1).map(Number);
};
/** The status and navigation bar frames from the window manager, in device pixels. */
const insetsFromDumpsys = () => {
  const w = adb("shell", "dumpsys", "window");
  const frame = (re) => {
    const m = re.exec(w);
    return m ? Number(m[4]) - Number(m[2]) : 0;
  };
  return {
    top: frame(/type=(?:statusBars|ITYPE_STATUS_BAR)[^\n]*?frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\]/),
    bottom: frame(/type=(?:navigationBars|ITYPE_NAVIGATION_BAR)[^\n]*?frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\]/),
  };
};

// ---- colour -------------------------------------------------------------------------------------
const lin = (c) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const toHex = (rgb) => (rgb ? "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("") : null);
const rgb = (css) => {
  if (!css) return null;
  const m = /rgba?\(([^)]+)\)/.exec(css);
  if (m) return m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map((v) => Math.round(Number(v)));
  let h = css.trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((x) => x + x).join("");
  return /^[0-9a-f]{6}/i.test(h) ? [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) : null;
};
// A capture can come back a step or two off the CSS value; 3 per channel is still the same colour.
const near = (a, b, tol = 3) => Boolean(a && b) && a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** An 8-bit RGB or RGBA PNG, as `adb exec-out screencap -p` writes it. */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (name === "IDAT") idat.push(data);
    else if (name === "IEND") break;
    pos += 12 + len;
  }
  if (depth !== 8 || (type !== 2 && type !== 6) || interlace) throw new Error(`PNG depth ${depth}, colour type ${type}, interlace ${interlace} not handled`);
  const bpp = type === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[out + x - bpp] : 0;
      const b = y ? px[out - stride + x] : 0;
      const c = x >= bpp && y ? px[out - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[out + x] = v & 255;
    }
  }
  return { width, height, bpp, stride, px };
}

/**
 * Rows y0 to y1 of a capture: the band's own colour is its most common pixel; the icons are the
 * pixels at 1.5:1 or more against it. The icon colour is taken at the 90th percentile of their
 * contrast, so glyph cores count and antialiased edges or a stray coloured dot do not.
 */
function readBand(img, y0, y1) {
  const counts = new Map();
  let total = 0;
  for (let y = Math.max(0, y0); y < Math.min(img.height, y1); y++) {
    for (let x = 0; x < img.width; x++) {
      const i = y * img.stride + x * img.bpp;
      const k = (img.px[i] << 16) | (img.px[i + 1] << 8) | img.px[i + 2];
      counts.set(k, (counts.get(k) ?? 0) + 1);
      total++;
    }
  }
  if (!total) return null;
  const rgbOf = (k) => [k >> 16, (k >> 8) & 255, k & 255];
  let key = 0;
  let most = 0;
  for (const [k, n] of counts) if (n > most) [key, most] = [k, n];
  const band = rgbOf(key);
  const L = lum(band);
  const icons = [];
  let iconPixels = 0;
  for (const [k, n] of counts) {
    const c = rgbOf(k);
    const r = contrast(lum(c), L);
    if (r >= 1.5) {
      icons.push({ c, r, n });
      iconPixels += n;
    }
  }
  const out = { rows: [y0, y1], band: toHex(band), solid: +(most / total).toFixed(3), iconPixels };
  if (!iconPixels) return { ...out, icon: null, ratio: 1, max: 1, lighter: null };
  icons.sort((a, b) => a.r - b.r);
  let seen = 0;
  let p90 = icons[icons.length - 1];
  for (const e of icons) {
    seen += e.n;
    if (seen >= 0.9 * iconPixels) {
      p90 = e;
      break;
    }
  }
  return { ...out, icon: toHex(p90.c), ratio: +p90.r.toFixed(2), max: +icons[icons.length - 1].r.toFixed(2), lighter: lum(p90.c) > L };
}

let insets = null; // { css: { top, bottom, width }, sys: { top, bottom } }
/** Both system bar bands of a capture. The page's safe areas set their height; the window manager's frames if the page has none. */
function readBars(file) {
  const img = decodePng(readFileSync(file));
  const scale = img.width / insets.css.width;
  const top = insets.css.top > 0 ? Math.floor(insets.css.top * scale) : insets.sys.top;
  const bottom = insets.css.bottom > 0 ? Math.floor(insets.css.bottom * scale) : insets.sys.bottom;
  // One row short at each inner edge, so no row of the screen beside the band is read.
  return {
    size: [img.width, img.height],
    bandsPx: { top, bottom, from: insets.css.top > 0 ? "page safe area" : "window manager" },
    top: top > 2 ? readBand(img, 0, top - 1) : null,
    bottom: bottom > 2 ? readBand(img, img.height - bottom + 1, img.height) : null,
  };
}

/** Light icons on a dark look's band, dark icons on a light one's, at ICON_MIN or better. */
function judge(bars, look) {
  const want = schemeOf(look) === "dark" ? "light" : "dark";
  const one = (b, required, what) => {
    if (!b) return { ok: !required, text: "no band" };
    if (b.solid < 0.5) return { ok: !required, text: `not one colour (${Math.round(b.solid * 100)}% ${b.band}), not judged` };
    // No handle can mean a hidden handle as well as an unreadable one; the status band always has a clock.
    if (!b.icon) return { ok: !required, text: `no ${what} visible on ${b.band}` };
    const tone = b.lighter ? "light" : "dark";
    return { ok: tone === want && b.ratio >= ICON_MIN, text: `${tone} ${what} ${b.icon} on ${b.band}, ${b.ratio}:1${tone === want ? "" : `, ${want} needed`}` };
  };
  const top = one(bars.top, true, "icons");
  const bottom = one(bars.bottom, false, "handle");
  return { ok: top.ok && bottom.ok, top, bottom };
}

// ---- the page -----------------------------------------------------------------------------------
// The ground as the screen paints it: --paper resolved to a colour.
const PAPER_EXPR = `(() => { const i = document.createElement("i"); i.style.color = "var(--paper)"; document.documentElement.append(i); const c = getComputedStyle(i).color; i.remove(); return c; })()`;
const LOOK_JS = `(() => ({ theme: document.documentElement.dataset.theme ?? "system", paper: ${PAPER_EXPR}, phoneDark: matchMedia("(prefers-color-scheme: dark)").matches }))()`;
const EARLY_JS = `(() => ({ readyState: document.readyState, theme: document.documentElement.dataset.theme ?? "system", paper: ${PAPER_EXPR}, sinceLoadMs: Math.round(performance.now()), paints: performance.getEntriesByType("paint").map((p) => [p.name, Math.round(p.startTime)]) }))()`;
const STORED_JS = `(async () => { const d = await Capacitor.Plugins.Recorder.getUserData(); let m = null; try { m = JSON.parse(localStorage.getItem(${JSON.stringify(MIRROR)}) || "null"); } catch {} return { saved: d.data?.settings?.theme ?? null, mirror: m?.theme ?? null }; })()`;
const LOCAL_JS = `(() => Object.fromEntries(${JSON.stringify(LOCAL_KEYS)}.map((k) => [k, localStorage.getItem(k)])))()`;
const setLocalJs = (vals) => `(() => { const s = ${JSON.stringify(vals)}; for (const [k, v] of Object.entries(s)) v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); return 1; })()`;
// Read in the first animation frame of a new document, before anything is painted (gate-T.mjs).
const PROBE = `requestAnimationFrame(() => { window.__sbFirstFrame = { theme: document.documentElement.dataset.theme ?? "system", paper: ${PAPER_EXPR}, atMs: Math.round(performance.now()) }; });`;
const INSETS_JS = `(() => { const d = document.createElement("div"); d.style.cssText = "position:fixed;left:0;top:0;width:1px;visibility:hidden;pointer-events:none;height:var(--safe-top)"; document.body.append(d); const top = d.getBoundingClientRect().height; d.style.height = "var(--safe-bottom)"; const bottom = d.getBoundingClientRect().height; d.remove(); return { top, bottom, width: innerWidth, height: innerHeight, dpr: devicePixelRatio }; })()`;
// The swirl is the CSS animation on body::before (themes.css); its clock is read twice, 1 s apart.
const MOTION_JS = `(async () => {
  const pick = () => document.getAnimations().filter((a) => a.effect && a.effect.target === document.body && a.effect.pseudoElement === "::before");
  const anims = pick();
  const t0 = anims.map((a) => Number(a.currentTime));
  await new Promise((r) => setTimeout(r, 1000));
  const t1 = anims.map((a) => Number(a.currentTime));
  const cs = getComputedStyle(document.body, "::before");
  return {
    kind: document.documentElement.dataset.motionKind ?? null,
    name: cs.animationName,
    playState: cs.animationPlayState,
    anims: anims.map((a) => a.playState),
    advancedMs: anims.length ? Math.round(Math.max(...t1.map((v, i) => v - t0[i]))) : 0,
    reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
    hidden: document.hidden,
  };
})()`;
const running = (m) => Boolean(m) && m.anims.includes("running") && m.advancedMs > 500;
// Stopped means the layer and its animation are gone (themes.css takes the layer away), or an
// animation that does not advance. The "runs" checks require a live animation, so a swirl that
// never attached still fails there.
const stopped = (m) => Boolean(m) && (m.anims.length === 0 || m.advancedMs < 50);
const motionText = (m) => (m ? `${m.kind ?? "no motion"}, ${m.name} ${m.playState}, ${m.anims.join("/") || "no animation"}, moved ${m.advancedMs} ms in 1 s${m.reduced ? ", reduced motion" : ""}` : "not read");
// Like phone-gate-2.8.mjs's mapIdle, after a restyle: the new style loaded, then tiles idle.
const MAP_SETTLED = `(async () => {
  const h = await window.__sb.mapReady;
  const m = h.map;
  await new Promise((r) => setTimeout(r, 300));
  for (let i = 0; i < 100 && !m.isStyleLoaded(); i++) await new Promise((r) => setTimeout(r, 100));
  if (!m.loaded() || !m.areTilesLoaded()) await new Promise((r) => { m.once("idle", r); m.triggerRepaint(); });
  await new Promise((r) => setTimeout(r, 500));
  if (!m.areTilesLoaded()) await new Promise((r) => { m.once("idle", r); m.triggerRepaint(); });
  return { zoom: +m.getZoom().toFixed(2), center: m.getCenter().toArray().map((n) => +n.toFixed(4)), ...h.rendered() };
})()`;
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const sameMirror = (a, b) => {
  if (a === b) return true;
  try {
    return canon(JSON.parse(a)) === canon(JSON.parse(b));
  } catch {
    return false;
  }
};

// ---- owner safety, before anything changes -----------------------------------------------------
check(LOOKS.length === 13 && BY_ID.has(PERSIST), "thirteen looks from themes.json, Liberty Cap among them", LOOKS.join(", "));
const ownerBefore = hashOwner();
result.ownerHashesBefore = ownerBefore;
check(Object.values(ownerBefore).every(Boolean), "the owner's two tracks and their meta files are on the phone", Object.keys(ownerBefore).length + " files hashed");

await session.launch();
let cdp = await session.connect();
await cdp.until(READY, 600_000);
const guard = await guardOwnerData(join(OUT, "owner"), "gate T");
const js = (expr, ms) => cdp.evaluate(expr, ms);
const live = (call, ms) => js(`(async () => window.__sb.live.${call})()`, ms);
const rec = (method, options = {}, ms) =>
  js(`(async () => { try { return { ok: true, value: await Capacitor.Plugins.Recorder.${method}(${JSON.stringify(options)}) }; } catch (e) { return { ok: false, code: e.code ?? null, message: e.message ?? String(e) }; } })()`, ms);
const ownerLocal = await js(LOCAL_JS);
writeFileSync(join(OUT, "owner", "local-before.json"), JSON.stringify(ownerLocal, null, 2));
const ownerTheme = KNOWN.has(guard.doc.data?.settings?.theme) ? guard.doc.data.settings.theme : "system";
const testHikes = [];
guard.onCleanup(async (p) => {
  // Any test hike still outside the trash goes there through the plugin, never rm (HANDOFF).
  const list = await p.plugin("listTracks");
  const left = list.ok ? list.value.tracks.map((t) => t.hikeId) : [];
  for (const id of testHikes) {
    if (!left.includes(id)) continue;
    const st = await p.plugin("status");
    if (st.ok && st.value.recording && st.value.hikeId === id) await p.plugin("stop");
    const del = await p.plugin("deleteTrack", { hikeId: id });
    note(`cleanup: ${id} to the trash: ${del.ok ? "done" : `${del.code} ${del.message}`}`);
  }
});
guard.onCleanup(async (p) => {
  // The page's own copy of the settings goes back to the owner's look before the user data does,
  // so no later save from this page can write a test look; then the map view and recent hikes.
  await p.evaluate(`(() => { if (window.__sbSetLook) window.__sbSetLook(${JSON.stringify(ownerTheme)}); return 1; })()`);
  await p.evaluate(setLocalJs(ownerLocal));
});
const units = (await js(`(() => { try { return JSON.parse(localStorage.getItem(${JSON.stringify(MIRROR)}) || '{}').units || 'imperial'; } catch { return 'imperial'; } })()`)) || "imperial";

const night = async (dark) => {
  adb("shell", "cmd", "uimode", "night", dark ? "yes" : "no");
  await cdp.until(`${dark ? "" : "!"}matchMedia("(prefers-color-scheme: dark)").matches`, 10_000, 100).catch(() => note(`the page did not see night mode ${dark ? "yes" : "no"} within 10 s`));
  await sleep(600);
};
const setLook = async (look) => {
  await js(`(() => { window.__sbSetLook(${JSON.stringify(look)}); return 1; })()`);
  await sleep(400);
};
const toMap = async () => {
  await js("(window.__sb.frame.show('map'), 1)");
  await js(`(async () => { const { map } = await window.__sb.mapReady; map.jumpTo(${JSON.stringify(MOUNT_TAM)}); return 1; })()`);
  return js(MAP_SETTLED, 120_000);
};
const show = async (screen) => {
  if (screen === "map") return { map: await toMap() };
  if (screen === "explore") {
    await js("(window.__sb.frame.show('explore'), 1)");
    await sleep(900);
    return {};
  }
  await js("(window.__sb.frame.show('record'), 1)");
  const liveMap = await live("mapIdle()", 60_000).catch((e) => `not idle: ${e.message}`);
  await sleep(700);
  return { liveMap };
};

/** One look on the named screens: set in its own scheme, captured with the phone flipped, bars read. */
const shootLook = async (look, screens) => {
  const dark = schemeOf(look) === "dark";
  await night(dark);
  await setLook(look);
  await night(!dark);
  for (const screen of screens) {
    const shown = await show(screen);
    const onScreen = await js(LOOK_JS);
    const file = await shot(`T-${screen}-${look}`);
    if (!file) continue;
    let bars = null;
    let error = null;
    try {
      bars = readBars(file);
    } catch (e) {
      error = e.message;
    }
    const verdict = bars ? judge(bars, look) : null;
    const lookOk = onScreen.theme === look && near(rgb(onScreen.paper), rgb(paperOf(look))) && near(rgb(bars?.top?.band), rgb(paperOf(look)));
    result.looks.push({ look, screen, file, onScreen, ...shown, bars, verdict, error });
    check(
      lookOk && verdict?.ok,
      `${nameOf(look)}, ${screen}: the look holds with the phone in ${dark ? "light" : "dark"} mode, and the system bar icons read`,
      error
        ? `capture unreadable: ${error}`
        : `theme ${onScreen.theme}, ground ${toHex(rgb(onScreen.paper))} (want ${paperOf(look)}); status ${verdict.top.text}; gesture ${verdict.bottom.text}`,
    );
  }
};

/** A cold start: am force-stop, am start -W, the earliest DevTools read, the boot log, a capture. */
const coldStart = async (label) => {
  const since = adb("shell", "date", "+%s").trim();
  cdp.close();
  const launched = await session.launch();
  cdp = await session.connect();
  let early = null;
  for (let i = 0; i < 40 && !early; i++) {
    early = await js(EARLY_JS).catch(() => null);
    if (!early) await sleep(100);
  }
  await cdp.until(READY, 600_000);
  let boot = null;
  try {
    // Only this process's lines since the launch, and only the SB_ boot line is kept.
    const log = adb("logcat", "-d", `--pid=${pidOf().split(/\s+/)[0]}`, "-v", "epoch", "-t", `${since}.000`);
    const lines = [...log.matchAll(/SB_SETTINGS_BOOT (\{[^\n]*?\})\s*$/gm)];
    boot = lines.length ? JSON.parse(lines[lines.length - 1][1]) : null;
  } catch (e) {
    note(`logcat read failed: ${String(e.message).split("\n")[0]}`);
  }
  const stored = await js(STORED_JS);
  await sleep(800);
  const file = await shot(`T-coldstart-${label}-${PERSIST}`);
  const bars = file ? readBars(file) : null;
  return { label, launched, early, boot, stored, file, statusBand: bars?.top?.band ?? null };
};

/** The first animation frame of a fresh page load in the phone's own WebView, read by an init script. */
const firstFrame = async () => {
  await cdp.send("Page.enable");
  const added = await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });
  const id = added.result?.identifier;
  try {
    await js("(delete window.__sbFirstFrame, 1)");
    await cdp.send("Page.reload", {});
    await cdp.until("window.__sbFirstFrame", 30_000, 100);
    const first = await js("window.__sbFirstFrame");
    await cdp.until(READY, 600_000);
    return first;
  } finally {
    if (id) await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: id }).catch(() => {});
  }
};

const persisted = (label, c, first) => {
  const want = rgb(paperOf(PERSIST));
  const bootOk = c.boot ? c.boot.from === "mirror" && c.boot.theme === PERSIST : true;
  check(
    c.stored.saved === PERSIST && c.stored.mirror === PERSIST && c.early?.theme === PERSIST && near(rgb(c.early?.paper), want) && bootOk && near(rgb(c.statusBand), want),
    `after ${label}, the choice is kept and the cold start comes up in Liberty Cap`,
    `stored ${c.stored.saved}, mirror ${c.stored.mirror}; boot log ${c.boot ? JSON.stringify(c.boot) : "not found (only the reads below count)"}; earliest read ${c.early?.theme} ${toHex(rgb(c.early?.paper))} at ${c.early?.sinceLoadMs} ms; status band ${c.statusBand}; start ${c.launched.totalTimeMs} ms`,
  );
  check(
    first?.theme === PERSIST && near(rgb(first?.paper), want),
    `after ${label}, the first animation frame of a fresh page load draws Liberty Cap`,
    `${first?.theme} ${toHex(rgb(first?.paper))} at ${first?.atMs} ms (want ${paperOf(PERSIST)})`,
  );
};

try {
  if (!(await js("typeof window.__sbSetLook === 'function'"))) throw new Error("this build has no window.__sbSetLook; job T is not in it");
  insets = { css: await js(INSETS_JS), sys: insetsFromDumpsys() };
  result.insets = insets;
  note(`safe areas ${insets.css.top} / ${insets.css.bottom} CSS px at ${insets.css.width} px wide; window manager ${insets.sys.top} / ${insets.sys.bottom} px`);

  // ---- 1. persistence: Settings, force stop, adb install -r ------------------------------------
  await night(false);
  await js("(window.__sbMarker = 'no reload', 1)");
  await js("window.__sb.live.openSettings()");
  const radio = `document.querySelector('.you-radio[name="you-theme"][value="${PERSIST}"]')`;
  await cdp.until(radio, 20_000);
  await js(`(() => { const r = ${radio}; r.scrollIntoView({ block: "center" }); r.click(); return r.checked; })()`);
  for (let i = 0; i < 60; i++) {
    const s = await js(STORED_JS);
    if (s.saved === PERSIST && s.mirror === PERSIST) break;
    await sleep(250);
  }
  await sleep(600);
  const chosen = { ...(await js(STORED_JS)), ...(await js(LOOK_JS)), marker: await js("window.__sbMarker ?? null") };
  await shot(`T-settings-${PERSIST}`);
  result.persistence = { chosen };
  check(
    chosen.saved === PERSIST && chosen.mirror === PERSIST && chosen.theme === PERSIST && near(rgb(chosen.paper), rgb(paperOf(PERSIST))) && chosen.marker === "no reload",
    "Liberty Cap chosen in Settings is saved to the user data and the mirror, and repaints with no restart",
    `stored ${chosen.saved}, mirror ${chosen.mirror}, on screen ${chosen.theme} ${toHex(rgb(chosen.paper))}, page ${chosen.marker === "no reload" ? "not reloaded" : "reloaded"}`,
  );

  const afterStop = await coldStart("forcestop");
  const firstAfterStop = await firstFrame();
  result.persistence.forceStop = { ...afterStop, firstFrame: firstAfterStop };
  persisted("a force stop", afterStop, firstAfterStop);

  const localSha = existsSync(APK) ? createHash("sha256").update(readFileSync(APK)).digest("hex") : null;
  const installed = adb("shell", "pm", "path", PKG).split("\n").map((l) => l.trim().replace(/^package:/, "")).find((p) => /\/base\.apk$/.test(p)) ?? null;
  let phoneSha = null;
  try {
    phoneSha = installed ? sha256OnPhone(installed) : null;
  } catch (e) {
    note(`the installed APK could not be hashed: ${String(e.message).split("\n")[0]}`);
  }
  result.persistence.apk = { path: APK, localSha, installed, phoneSha };
  const sameApk = check(Boolean(localSha) && localSha === phoneSha, "the APK for adb install -r is byte for byte the one on the phone", localSha ? `${localSha.slice(0, 16)} here, ${phoneSha?.slice(0, 16) ?? "unread"} on the phone` : `no APK at ${APK}`);
  if (sameApk) {
    cdp.close();
    let out = "";
    try {
      out = adb("install", "-r", APK); // -r only: never an uninstall, never a data clear (rule 11)
    } catch (e) {
      out = `${e.stdout ?? ""}${e.stderr ?? e.message}`;
    }
    const installedOk = check(/Success/.test(out), "adb install -r with the same APK succeeded", out.trim().split("\n").pop());
    // The cold start relaunches the app either way, so a failed install still leaves a page to drive.
    const afterInstall = await coldStart("reinstall");
    if (installedOk) {
      const firstAfterInstall = await firstFrame();
      result.persistence.reinstall = { ...afterInstall, firstFrame: firstAfterInstall };
      persisted("adb install -r", afterInstall, firstAfterInstall);
    }
  }

  // ---- 2. a 30 s pan, Trailhead light then Liberty Cap, same camera -----------------------------
  const SWIPES = [
    [0.75, 0.55, 0.25, 0.45],
    [0.5, 0.7, 0.5, 0.3],
    [0.25, 0.45, 0.75, 0.55],
    [0.5, 0.3, 0.5, 0.7],
  ];
  const pan = async (look) => {
    await night(false);
    await setLook(look);
    const settled = await toMap();
    const onScreen = await js(LOOK_JS);
    const swirl = await js(MOTION_JS);
    const [w, h] = screenSize();
    const measuring = js("window.__sb.measurePan(30000)", 60_000);
    await sleep(200); // the request leaves before the swipes hold the event loop
    let swipes = 0;
    let interrupted = null;
    const end = Date.now() + 30_000;
    for (let i = 0; Date.now() < end; i++) {
      try {
        requireSwitchback("a pan swipe"); // never a swipe into another app (2026-11-29)
      } catch (e) {
        interrupted = e.message; // stop panning and let the gate finish, so everything is put back
        break;
      }
      const [x1, y1, x2, y2] = SWIPES[i % SWIPES.length];
      adb("shell", "input", "swipe", ...[x1 * w, y1 * h, x2 * w, y2 * h].map((v) => String(Math.round(v))), "450");
      swipes++;
    }
    return { look, settled, onScreen, swirl, swipes, interrupted, ...(await measuring) };
  };
  const th = await pan("light");
  const lc = await pan(PERSIST);
  const ratio = lc.avgFps / th.avgFps;
  result.pan = { trailhead: th, libertycap: lc, ratio: +ratio.toFixed(3) };
  check(
    !th.interrupted && !lc.interrupted && th.swipes > 0 && lc.swipes > 0 && th.onScreen.theme === "light" && lc.onScreen.theme === PERSIST && canon(th.settled.center) === canon(lc.settled.center) && th.settled.zoom === lc.settled.zoom,
    "both 30 s pans ran from the same camera with real swipes, each in its own look",
    `${th.swipes} and ${lc.swipes} swipes from ${JSON.stringify(th.settled.center)} z${th.settled.zoom}; ${th.settled.trails} / ${lc.settled.trails} trails drawn${th.interrupted || lc.interrupted ? `; interrupted: ${th.interrupted ?? lc.interrupted}` : ""}`,
  );
  check(
    ratio >= 0.95,
    "Liberty Cap's 30 s pan holds within 5% of Trailhead light's fps",
    `${lc.avgFps} fps against ${th.avgFps} fps (${(100 * ratio).toFixed(1)}%); map redraws ${lc.renderFps} / ${th.renderFps} per s; longest frame ${lc.longestFrameMs} / ${th.longestFrameMs} ms`,
  );
  check(lc.swirl.kind === "swirl" && stopped(lc.swirl), "Liberty Cap's swirl is stopped on the Map tab during the pan", motionText(lc.swirl));

  // ---- 3. every look on Map and Explore ----------------------------------------------------------
  for (const look of LOOKS) await shootLook(look, ["map", "explore"]);

  // ---- 4. the swirl and the live screen, while a debug replay records ---------------------------
  await night(false);
  await setLook(PERSIST);
  await js("(window.__sb.frame.show('explore'), 1)");
  await sleep(600);
  const swirlBefore = await js(MOTION_JS);
  if (swirlBefore.reduced) note("the phone asks for reduced motion, so the swirl never runs; only its stop while recording is checked");
  else check(swirlBefore.kind === "swirl" && running(swirlBefore), "Liberty Cap's swirl runs on Explore while nothing records", motionText(swirlBefore));

  // 300 fixes 2 s apart, walking east from the Mount Tamalpais camera, at 1x: ten minutes, no route,
  // no voice, so nothing is said or alerted while the live screen is captured.
  const [lon0, lat0] = MOUNT_TAM.center;
  const step = 2.6 / (111_320 * Math.cos((lat0 * Math.PI) / 180));
  const t0 = Date.now();
  const fixes = Array.from({ length: 300 }, (_, i) => ({ t: t0 + i * 2000, lat: +(lat0 + 0.00001 * Math.sin(i * 0.7)).toFixed(7), lon: +(lon0 + i * step).toFixed(7), alt: null, acc: 5, spd: 1.3, brg: 90, hPa: null }));
  const HIKE = stampId("theme");
  testHikes.push(HIKE);
  await js("(window.__sb.frame.show('record'), 1)");
  const replay = await live(`replay(${JSON.stringify({ hikeId: HIKE, fixes, speed: 1, route: null, activity: "hike", voice: false, units })})`, 60_000);
  const isLive = await cdp.until("document.querySelector('.panel-record.is-live')", 30_000).then(() => true, () => false);
  // The Record tab learns the service is recording from its next status poll, which can land a
  // moment after the live screen is up (2026-11-30: read once, too early), so wait for it.
  let st = await live("state()");
  for (let i = 0; i < 40 && !st?.recording; i++) {
    await sleep(500);
    st = await live("state()");
  }
  result.replay = { hikeId: HIKE, fixes: fixes.length, result: replay, state: st };
  if (!check(isLive && st?.recording, "a debug replay is recording and the live screen is up", `${HIKE}, recording ${st?.recording}`)) throw new Error("no recording, so the swirl and live screen cannot be checked");
  await sleep(1000);
  const swirlLive = await js(MOTION_JS);
  await js("(window.__sb.frame.show('explore'), 1)");
  await sleep(600);
  const swirlExplore = await js(MOTION_JS);
  result.swirl = { before: swirlBefore, live: swirlLive, explore: swirlExplore };
  check(swirlLive.kind === "swirl" && stopped(swirlLive) && stopped(swirlExplore), "Liberty Cap's swirl is stopped while a hike records, on the live screen and on Explore", `live screen: ${motionText(swirlLive)}; Explore: ${motionText(swirlExplore)}`);

  for (const look of LOOKS) await shootLook(look, ["live"]);

  await night(false);
  await js("(window.__sb.frame.show('record'), 1)");
  const stoppedRec = await live("stop()", 60_000);
  const del = await rec("deleteTrack", { hikeId: HIKE });
  check(stoppedRec?.recording === false && del.ok, "the replay stopped and its test hike went to the trash", del.ok ? "" : `${del.code} ${del.message}`);
  await setLook(PERSIST);
  await js("(window.__sb.frame.show('explore'), 1)");
  await sleep(600);
  const swirlAfter = await js(MOTION_JS);
  result.swirl.after = swirlAfter;
  if (!swirlBefore.reduced) check(running(swirlAfter), "Liberty Cap's swirl runs again once the recording stops", motionText(swirlAfter));

  const under7 = result.looks.filter((l) => l.bars?.top?.icon && l.bars.top.ratio < 7).map((l) => `${l.look} ${l.screen} ${l.bars.top.ratio}:1`);
  result.iconsUnder7 = under7;
  if (under7.length) note(`status icons under 7:1 (Android's own tint): ${under7.join(", ")}`);
} catch (e) {
  check(false, "the gate ran to the end", String(e?.stack ?? e).split("\n").slice(0, 3).join(" | "));
} finally {
  try {
    cdp.close();
  } catch {}
  // The restore talks to the page, which must be running and on screen; an install -r or a crash
  // leaves none, and nothing is brought to the front over a call.
  try {
    for (let i = 0; i < 450 && callState() !== "0"; i++) {
      if (i === 0) note("a call is in progress; waiting for it to end before bringing CalTrails back");
      await sleep(2000);
    }
    if (!pidOf()) await session.launch();
    else if (!/com\.reductivist\.switchback\//.test(currentFocus())) bringAppToFront();
    const c = await session.connect();
    await c.until("window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Recorder", 60_000);
    c.close();
  } catch (e) {
    note(`could not bring the app up for the restore: ${e.message}`);
  }
  const restored = await guard.restore();
  check(restored, "the owner's user data and settings mirror were put back");

  const ownerNight = result.ownerSettingsBefore?.night || "no";
  spawnSync("adb", ["shell", `cmd uimode night ${ownerNight}`], { encoding: "utf8" });
  await sleep(1500);
  const nightNow = adb("shell", "cmd", "uimode", "night").replace(/^Night mode:\s*/, "").trim();
  check(nightNow === ownerNight, "the phone's night mode is the owner's again, read back", `${nightNow} (the owner's ${ownerNight})`);

  // The proof: a fresh process boots from what was put back.
  let proof = null;
  try {
    await session.launch();
    cdp = await session.connect();
    await cdp.until(`window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Recorder && ${READY}`, 600_000);
    await js(setLocalJs(ownerLocal)); // over the fresh page as well, as restoreOwner does
    proof = await js(`(async () => { const d = await Capacitor.Plugins.Recorder.getUserData(); return { data: d.data, mirror: localStorage.getItem(${JSON.stringify(MIRROR)}), local: ${LOCAL_JS}, theme: document.documentElement.dataset.theme ?? "system" }; })()`);
  } catch (e) {
    note(`the fresh launch for the proof failed: ${e.message}`);
  } finally {
    try {
      cdp.close();
    } catch {}
  }
  result.restoreProof = proof && { theme: proof.theme, ownerTheme, dataSame: JSON.stringify(proof.data) === JSON.stringify(guard.doc.data), mirrorSame: sameMirror(proof.mirror, guard.mirror), localSame: canon(proof.local) === canon(ownerLocal) };
  const rp = result.restoreProof;
  check(
    rp && rp.dataSame && rp.mirrorSame && rp.localSame && rp.theme === ownerTheme,
    "after a fresh launch, the owner's theme, user data, settings mirror and map view are as before the gate",
    rp ? `theme ${rp.theme} (the owner's ${ownerTheme}), user data ${rp.dataSame ? "same" : "DIFFERENT"}, mirror ${rp.mirrorSame ? "same" : "DIFFERENT"}, map view and recent ${rp.localSame ? "same" : "DIFFERENT"}` : `no proof read; restore by hand from ${join(OUT, "owner")}`,
  );
  const after = hashOwner();
  result.ownerHashesAfter = after;
  check(JSON.stringify(after) === JSON.stringify(ownerBefore), "the owner's two tracks and meta files are byte for byte as before");

  const failed = checks.filter((c) => !c.ok).length;
  const tops = result.looks.filter((l) => l.bars?.top?.icon).map((l) => l.bars.top.ratio);
  const bottoms = result.looks.filter((l) => l.bars?.bottom?.icon).map((l) => l.bars.bottom.ratio);
  result.summary = {
    pan: result.pan && { trailheadFps: result.pan.trailhead.avgFps, libertycapFps: result.pan.libertycap.avgFps, ratio: result.pan.ratio },
    statusIconsLowest: tops.length ? Math.min(...tops) : null,
    gestureHandleLowest: bottoms.length ? Math.min(...bottoms) : null,
    captures: result.looks.length,
    shots: `${result.shots.length} in ${OUT}`,
  };
  result.finished = new Date().toISOString();
  result.passed = failed === 0;
  save();
  console.log(JSON.stringify(result.summary, null, 2));
  console.log(`gate T: ${checks.length - failed} of ${checks.length} checks pass`);
  process.exit(failed ? 1 : 0);
}
