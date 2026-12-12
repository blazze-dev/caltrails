// Helpers for lane Y's phone gates, run by the overseer in the phase's batched phone session:
// adb, the page over the Chrome DevTools Protocol (the plugin is reachable only while the page is
// on screen), and the system UI through uiautomator, so a document picker or a share sheet can be
// driven unattended. Never installs, uninstalls, clears data or toggles radios.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PKG = "com.reductivist.switchback";
export const OWNER_TRACKS = ["20261128-120158", "20261128-135940"];
export const REMOTE_FILES = `/sdcard/Android/data/${PKG}/files`;

const ADB = (() => {
  const sdk = join(process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk"), "platform-tools/adb");
  return existsSync(sdk) ? sdk : "adb";
})();

export function adb(...args) {
  return execFileSync(ADB, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
}

export function adbBuffer(...args) {
  return execFileSync(ADB, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
}

/** A synchronous pause, without a shell sleep. */
export function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Refuses to run unless the app is in front and the phone unlocked. */
export function checkReady() {
  const window = adb("shell", "dumpsys", "window");
  const focus = /mCurrentFocus=.*\}/.exec(window)?.[0] ?? "";
  const locked = /isKeyguardShowing=true|mDreamingLockscreen=true/.test(window);
  if (locked) throw new Error("the phone is locked; unlock it and open the app");
  if (!focus.includes(PKG)) throw new Error(`the app is not in front (${focus.trim() || "no focus"}); open it`);
}

export function sha256OnPhone(path) {
  // adb shell joins its arguments into one command line, so a name with a space ("Hike
  // 20261128-120158.gpx", found on the phone 2026-11-29) must be quoted for the phone's shell.
  return adb("shell", `sha256sum '${path.replace(/'/g, "'\\''")}'`).trim().split(/\s+/)[0];
}

// ---- the page --------------------------------------------------------------------------------

/** Connects to the app's WebView. `evaluate(expr)` awaits promises and returns plain values. */
export async function connectPage(port = 9333) {
  const pid = adb("shell", "pidof", PKG).trim().split(/\s+/)[0];
  if (!pid) throw new Error("the app is not running");
  adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = list.find((p) => p.type === "page");
  if (!page) throw new Error("no page in the WebView");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("DevTools socket did not open"));
  });
  let next = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}, timeoutMs = 120_000) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression, timeoutMs) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.error) throw new Error(r.error.message);
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result.result.value;
  };
  /** Calls a plugin method; resolves { ok, value } or { ok: false, code, message }. */
  const plugin = (method, options = {}, timeoutMs) =>
    evaluate(
      `(async () => { try { return { ok: true, value: await Capacitor.Plugins.Recorder.${method}(${JSON.stringify(options)}) }; }` +
        ` catch (e) { return { ok: false, code: e.code ?? null, message: e.message ?? String(e) }; } })()`,
      timeoutMs,
    );
  const close = () => {
    try {
      ws.close();
    } catch {}
    try {
      adb("forward", "--remove", `tcp:${port}`);
    } catch {}
  };
  return { evaluate, plugin, close };
}

// ---- the system UI ---------------------------------------------------------------------------

/** Every node on screen, with its text, description, id, package and centre. */
export function dumpUi() {
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const out = adb("exec-out", "uiautomator", "dump", "/dev/tty");
      const start = out.indexOf("<?xml");
      const end = out.lastIndexOf("</hierarchy>");
      if (start >= 0 && end > start) return parseNodes(out.slice(start, end + 12));
      last = new Error(out.slice(0, 200));
    } catch (e) {
      last = e;
    }
    pause(700);
  }
  throw new Error(`uiautomator dump failed: ${last?.message}`);
}

const ATTR = /([\w-]+)="([^"]*)"/g;
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function parseNodes(xml) {
  const nodes = [];
  for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const a = {};
    for (const [, k, v] of m[1].matchAll(ATTR)) a[k] = unescape(v);
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(a.bounds ?? "");
    if (!b) continue;
    const [x1, y1, x2, y2] = b.slice(1).map(Number);
    nodes.push({
      text: a.text ?? "",
      desc: a["content-desc"] ?? "",
      id: a["resource-id"] ?? "",
      pkg: a.package ?? "",
      cls: a.class ?? "",
      selected: a.selected === "true",
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
      w: x2 - x1,
      h: y2 - y1,
    });
  }
  return nodes;
}

/** Polls the screen until `find(nodes)` returns something, or throws after `timeoutMs`. */
export function waitFor(find, timeoutMs, label) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const nodes = dumpUi();
    const hit = find(nodes);
    if (hit) return hit;
    if (Date.now() > until) throw new Error(`timed out waiting for ${label}`);
    pause(600);
  }
}

/** The window that has focus now, as dumpsys prints it ("" when none). */
export function currentFocus() {
  return /mCurrentFocus=(.*)/.exec(adb("shell", "dumpsys", "window"))?.[1]?.trim() ?? "";
}

/** CalTrails itself, or Android's document picker. Nothing else ever gets input from a gate. */
export const INPUT_OK = /com\.reductivist\.switchback\/|documentsui/;

/**
 * Throws unless CalTrails or the document picker has focus. Every tap, swipe and keyevent a gate
 * sends goes through this first: on 2026-11-29 an end-call tap from a gate cut off a call the
 * owner was making. A moment with no focus (a window opening) is waited out for up to 3 s.
 */
export function requireFocus(what = "input") {
  // A ringing or live call never takes focus (its heads-up buttons sit over any app), so the
  // call state is checked first: no input at all while one is in progress.
  const call = /mCallState=(\d)/.exec(adb("shell", "dumpsys", "telephony.registry"))?.[1] ?? "0";
  if (call !== "0") throw new Error(`refusing ${what}: a call is ringing or in progress`);
  const until = Date.now() + 3_000;
  for (;;) {
    const focus = currentFocus();
    if (INPUT_OK.test(focus)) return focus;
    if (Date.now() > until || (focus && !/=null|^null/.test(focus))) {
      throw new Error(`refusing ${what}: the focused window is not CalTrails or the picker (${focus || "none"})`);
    }
    pause(300);
  }
}

export function tap(node) {
  requireFocus("a tap");
  adb("shell", "input", "tap", String(node.x), String(node.y));
}

export function longPress(node) {
  requireFocus("a long press");
  adb("shell", "input", "swipe", String(node.x), String(node.y), String(node.x), String(node.y), "900");
}

/** Brings CalTrails to the front without any input: singleTask closes whatever sits over it. */
export function bringAppToFront() {
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.MainActivity`);
}

/**
 * A row in a scrolling list, found by its exact text. Drags down the list one step at a time and
 * turns round at either end, so a row above the current position is found too. A row near the
 * bottom edge is dragged up first, so a tap never lands on the gesture bar. A full Downloads
 * folder puts files below the fold (found on the phone, 2026-11-29).
 */
export function findRow(text, timeoutMs, label) {
  // uiautomator bounds and `input` use the override size when one is set, else the physical one.
  const sizes = adb("shell", "wm", "size");
  const [w, h] = ((/Override size:\s*(\d+)x(\d+)/.exec(sizes) ?? /(\d+)x(\d+)/.exec(sizes)) ?? [0, 1080, 2400]).slice(1).map(Number);
  // A drag that holds still before it lifts, so the list stops where the finger stops. An `input
  // swipe` lifts while moving and flings the list past the row (found on the phone, 2026-11-29).
  const drag = (from, to) => {
    requireFocus("a drag");
    const x = Math.round(w / 2);
    const ys = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(h * (from + (to - from) * f)));
    const moves = ys.slice(1).map((y) => `input motionevent MOVE ${x} ${y}`).join("; ");
    adb("shell", `input motionevent DOWN ${x} ${ys[0]}; ${moves}; sleep 0.35; input motionevent MOVE ${x} ${ys[4]}; input motionevent UP ${x} ${ys[4]}`);
  };
  const end = Date.now() + timeoutMs;
  let dir = 1; // 1 drags further down the list, -1 back towards the top
  let before = null; // the screen before the last drag
  let lowY = -1;
  while (Date.now() < end) {
    const nodes = dumpUi();
    const hit = nodes.find((n) => n.text === text);
    if (hit && (hit.y < h * 0.8 || hit.y === lowY)) return hit; // the same y twice: the list's end
    if (hit) {
      lowY = hit.y;
      drag(0.7, 0.45);
      pause(500);
      continue;
    }
    const seen = nodes.map((n) => n.text).join("|");
    if (before !== null && seen === before) dir = -dir; // the last drag moved nothing: an end
    before = seen;
    if (dir > 0) drag(0.75, 0.3);
    else drag(0.3, 0.75);
    pause(600);
  }
  throw new Error(`timed out waiting for ${label ?? text}`);
}

export function back() {
  requireFocus("a back key");
  adb("shell", "input", "keyevent", "KEYCODE_BACK");
}

export function screenshot(dir, name) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, adbBuffer("exec-out", "screencap", "-p"));
  return path;
}

export function foregroundPackage() {
  const nodes = dumpUi();
  const counts = new Map();
  for (const n of nodes) counts.set(n.pkg, (counts.get(n.pkg) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** Points of a recorder track file's text (t, lat, lon, alt), the same rule as stats.ts. */
export function parseLines(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      if (typeof f.t === "number" && typeof f.lat === "number" && typeof f.lon === "number") out.push(f);
    } catch {}
  }
  return out;
}

export const e7 = (v) => Math.round(v * 1e7);

/**
 * Picks files by name in Android's document picker, already opening or open: finds them on screen
 * or opens Show roots, then Downloads. One file is a tap; several are a long press, taps, Select.
 */
export function pickInPicker(names, shot) {
  const isPicker = (nodes) => nodes.some((n) => /documentsui/.test(n.pkg));
  waitFor((n) => isPicker(n) || null, 20_000, "the document picker");
  if (shot) shot("picker-open");
  const findAll = (nodes) => {
    const hits = names.map((nm) => nodes.find((n) => n.text === nm));
    return hits.every(Boolean) ? hits : null;
  };
  // Only when the picker shows neither the file nor a Downloads title is the roots drawer opened.
  const shown = dumpUi();
  let files = findAll(shown);
  const inDownloads = !!files || shown.some((n) => /documentsui/.test(n.pkg) && /^downloads?$/i.test(n.text) && n.y < 400);
  if (!files && !inDownloads) {
    const roots = waitFor((n) => n.find((x) => /show roots/i.test(x.desc)) ?? null, 8_000, "the Show roots button");
    tap(roots);
    const dl = waitFor((n) => n.find((x) => /documentsui/.test(x.pkg) && /^downloads?$/i.test(x.text)) ?? null, 8_000, "Downloads in the roots");
    tap(dl);
  }
  if (!files) files = [findRow(names[0], 30_000, `${names[0]} in Downloads`)];
  if (names.length === 1) {
    tap(files[0]);
    return;
  }
  longPress(findRow(names[0], 30_000, `${names[0]} in Downloads`));
  pause(800);
  for (const nm of names.slice(1)) tap(findRow(nm, 30_000, `${nm} in Downloads`));
  pause(600);
  if (shot) shot("picker-selected");
  tap(waitFor((n) => n.find((x) => /documentsui/.test(x.pkg) && (/^select$/i.test(x.text) || /^select$/i.test(x.desc) || /action_menu_select/.test(x.id))) ?? null, 8_000, "the Select button"));
}

/** Night mode as `cmd uimode night` reports it ("yes", "no", "auto" or "custom"). */
export function nightMode() {
  return /Night mode:\s*(\w+)/.exec(adb("shell", "cmd", "uimode", "night"))?.[1] ?? "no";
}

export function setNightMode(value) {
  adb("shell", "cmd", "uimode", "night", value);
  pause(1500);
}

// ---- the owner's user data ---------------------------------------------------------------------

const MIRROR = "sb.settings.v1";

/**
 * A user-data document as a gate writes it to disk: the share secret (Phase 4, `share.secret`)
 * blanked, everything else as it was. Restores use the copy in memory, never the file, and
 * app/test/set-share-key.mjs puts the secret back after a restore by hand.
 */
export function blankSecret(doc) {
  const copy = structuredClone(doc);
  const share = copy?.data?.share;
  if (share && typeof share === "object" && "secret" in share) share.secret = "(blanked; app/test/set-share-key.mjs puts it back)";
  return copy;
}

/**
 * Saves the owner's user data and settings mirror to <out> before a gate touches anything, and
 * returns a restore() that puts both back over a fresh DevTools connection (a dead or wedged page
 * cannot stop it), confirms them by re-reading, and prints pass or FAIL. Cleanups registered with
 * onCleanup (trash a test track, night mode back) run first. restore() runs on Ctrl-C, SIGTERM,
 * an uncaught error and a rejected promise as well; the gate calls it itself at the end.
 */
export async function guardOwnerData(out, label) {
  mkdirSync(out, { recursive: true });
  const first = await connectPage(9333);
  let doc;
  let mirror;
  try {
    const r = await first.plugin("getUserData");
    if (!r.ok) throw new Error(`getUserData: ${r.code} ${r.message}`);
    doc = r.value;
    mirror = await first.evaluate(`localStorage.getItem(${JSON.stringify(MIRROR)})`);
  } finally {
    first.close();
  }
  const docFile = join(out, "userdata-before.json");
  const mirrorFile = join(out, "settings-mirror-before.json");
  writeFileSync(docFile, JSON.stringify(blankSecret(doc), null, 2));
  writeFileSync(mirrorFile, JSON.stringify(mirror));
  console.log(`note  the owner's user data (revision ${doc.revision}) and settings mirror saved to ${docFile} and ${mirrorFile}`);

  const cleanups = [];
  let done = null;
  const restore = () =>
    (done ??= (async () => {
      let p = null;
      try {
        p = await connectPage(9334);
        for (const fn of cleanups.reverse()) {
          try {
            await fn(p);
          } catch (e) {
            console.log(`note  cleanup step failed: ${e.message}`);
          }
        }
        const now = await p.plugin("getUserData");
        if (!now.ok) throw new Error(`getUserData: ${now.code} ${now.message}`);
        const want = JSON.stringify(doc.data);
        if (JSON.stringify(now.value.data) !== want) {
          const put = await p.plugin("setUserData", { data: doc.data, expectRevision: now.value.revision });
          if (!put.ok) throw new Error(`setUserData: ${put.code} ${put.message}`);
          console.log(`note  ${label}: the user data changed during the run (revision ${doc.revision} to ${now.value.revision}) and was put back`);
        }
        await p.evaluate(`(() => { const v = ${JSON.stringify(mirror)}; if (v === null) localStorage.removeItem(${JSON.stringify(MIRROR)}); else localStorage.setItem(${JSON.stringify(MIRROR)}, v); return 1; })()`);
        const back = await p.plugin("getUserData");
        const mirrorBack = await p.evaluate(`localStorage.getItem(${JSON.stringify(MIRROR)})`);
        const ok = back.ok && JSON.stringify(back.value.data) === want && mirrorBack === mirror;
        console.log(`${ok ? "pass" : "FAIL"}  the owner's user data and settings mirror are as they were, re-read over a fresh connection${ok ? "" : `; restore by hand from ${docFile}`}`);
        return ok;
      } catch (e) {
        console.log(`FAIL  the owner's user data could not be put back (${e.message}); restore by hand from ${docFile} and ${mirrorFile}`);
        return false;
      } finally {
        p?.close();
      }
    })());
  const bail = (code, why) => {
    console.log(`note  ${label}: stopping (${why}); restoring first`);
    void restore().finally(() => process.exit(code));
  };
  process.once("SIGINT", () => bail(130, "Ctrl-C"));
  process.once("SIGTERM", () => bail(143, "SIGTERM"));
  process.once("uncaughtException", (e) => bail(1, `uncaught: ${e?.message ?? e}`));
  process.once("unhandledRejection", (e) => bail(1, `unhandled: ${e?.message ?? e}`));
  return { doc, mirror, onCleanup: (fn) => cleanups.push(fn), restore };
}
