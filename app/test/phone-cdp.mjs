// Shared by the phone gate scripts (app/test/phone-gate-*.mjs): preconditions, an exit trap that
// puts back every phone setting a gate changes, a small Chrome DevTools Protocol client over the
// WebView's devtools socket, screenshots and app launches. Never uninstalls or clears data.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { blankSecret } from "../../native/phone/lib.mjs";

export const PKG = "com.reductivist.switchback";
const PORT = 9238;
export const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Checks the Mac and the phone, installs the exit trap, keeps the screen on. With
 * `{ radios: false }` the trap never touches airplane mode (a gate that never switches radios
 * must not undo a change the owner makes during the session).
 */
export function phoneSession(outArg, name, { radios = true } = {}) {
  const OUT = resolve(outArg ?? name);
  mkdirSync(OUT, { recursive: true });
  const result = { started: new Date().toISOString(), shots: [] };
  const save = () => writeFileSync(join(OUT, `${name}.json`), JSON.stringify(result, null, 2));

  // --- preconditions ----------------------------------------------------------------------------
  const route = spawnSync("route", ["-n", "get", "default"], { encoding: "utf8" }).stdout;
  if (!/interface:\s*en0/.test(route)) {
    console.error("phone-gate: the Mac is not on Wi-Fi (en0). Refusing to touch airplane mode.");
    process.exit(2);
  }
  if (/isKeyguardShowing=true/.test(adb("shell", "dumpsys window"))) {
    console.error("phone-gate: the phone is locked. It needs the owner to unlock it first.");
    process.exit(2);
  }

  // --- restore everything on the way out ------------------------------------------------------
  // What the owner had, put back exactly on the way out.
  const nightBefore = adb("shell", "cmd uimode night").replace(/^Night mode:\s*/, "").trim(); // yes | no | auto
  const airplaneBefore = adb("shell", "settings get global airplane_mode_on");
  const stayOnBefore = adb("shell", "settings get global stay_on_while_plugged_in");
  result.ownerSettingsBefore = { night: nightBefore, airplane: airplaneBefore, stayOn: stayOnBefore };
  let restored = false;
  function restore() {
    if (restored) return;
    restored = true;
    const run = (...a) => spawnSync("adb", a, { encoding: "utf8" });
    if (radios) run("shell", `cmd connectivity airplane-mode ${airplaneBefore === "1" ? "enable" : "disable"}`);
    run("shell", `cmd uimode night ${nightBefore || "no"}`);
    run("shell", `settings put global stay_on_while_plugged_in ${/^\d+$/.test(stayOnBefore) ? stayOnBefore : "0"}`);
    run("forward", "--remove", `tcp:${PORT}`);
  }
  process.on("exit", restore);
  // When a gate has its own handlers (guardOwnerData puts the owner's data back, then exits),
  // this one must not exit first, or theirs never run; the exit trap above still runs after them.
  const others = (ev) => process.listenerCount(ev) > 1;
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
    if (!others(sig)) process.exit(130);
  });
  process.on("uncaughtException", (e) => {
    result.error = String(e?.stack ?? e);
    save();
    console.error(e);
    if (!others("uncaughtException")) process.exit(1);
  });
  adb("shell", "svc power stayon ac"); // the Mac's port reports AC power on this phone
  // Every gate starts in light, whatever the owner runs: a shot named light must be light (the
  // owner's phone is in dark mode, found 2026-11-29). The exit trap puts their mode back.
  adb("shell", "cmd uimode night no");

  // --- a small CDP client over the WebView's devtools socket ------------------------------------
  async function connect() {
    let pid = "";
    for (let i = 0; i < 40 && !pid; i++) {
      pid = spawnSync("adb", ["shell", "pidof", PKG], { encoding: "utf8" }).stdout.trim();
      if (!pid) await sleep(250);
    }
    let socket = "";
    for (let i = 0; i < 40 && !socket; i++) {
      const unix = adb("shell", "cat /proc/net/unix");
      socket = unix.match(new RegExp(`@(webview_devtools_remote_${pid})\\b`))?.[1] ?? "";
      if (!socket) await sleep(250);
    }
    if (!socket) throw new Error("no webview devtools socket");
    adb("forward", `tcp:${PORT}`, `localabstract:${socket}`);
    let target;
    for (let i = 0; i < 40 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
        target = list.find((t) => t.type === "page");
      } catch {
        /* not up yet */
      }
      if (!target) await sleep(250);
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    };
    // A closed socket drops sends silently, so refuse at once instead of waiting for a timeout.
    const send = (method, params = {}) =>
      new Promise((r, j) => {
        if (ws.readyState !== WebSocket.OPEN) return j(new Error(`devtools socket is closed (${method})`));
        const n = ++id;
        waiting.set(n, r);
        ws.send(JSON.stringify({ id: n, method, params }));
      });
    const evaluate = async (expression, timeoutMs = 120_000) => {
      const reply = await Promise.race([
        send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
        sleep(timeoutMs).then(() => ({ timeout: true })),
      ]);
      if (reply.timeout) throw new Error(`evaluate timed out: ${expression.slice(0, 80)}`);
      if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails).slice(0, 400));
      return reply.result?.result?.value;
    };
    const until = async (expression, timeoutMs = 600_000, everyMs = 250) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (await evaluate(`(() => { try { return Boolean(${expression}); } catch { return false; } })()`).catch(() => false)) return;
        await sleep(everyMs);
      }
      throw new Error(`timed out waiting for ${expression}`);
    };
    return { evaluate, until, send, close: () => ws.close() };
  }

  function shot(name) {
    const file = join(OUT, `${name}.png`);
    const png = execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 27 });
    writeFileSync(file, png);
    result.shots.push(file);
  }

  async function launch() {
    adb("shell", "am", "force-stop", PKG);
    await sleep(500);
    const am = adb("shell", "am", "start", "-W", "-n", `${PKG}/.MainActivity`);
    return { totalTimeMs: Number(am.match(/TotalTime:\s*(\d+)/)?.[1] ?? NaN) };
  }


  return { OUT, result, save, connect, shot, launch };
}

const OWNER_KEYS = ["sb.map.camera", "sb.explore.recent"];

/**
 * Before a gate changes anything of the owner's: the user-data document (lists, completed,
 * settings) and the app's own remembered map view and last viewed hikes, written to
 * <out>/owner-before.json so they can be put back by hand if everything else fails.
 */
export async function snapshotOwner(cdp, out) {
  const userData = await cdp.evaluate("window.Capacitor.Plugins.Recorder.getUserData()");
  const local = await cdp.evaluate(`(() => Object.fromEntries(${JSON.stringify(OWNER_KEYS)}.map((k) => [k, localStorage.getItem(k)])))()`);
  const snap = { takenAt: new Date().toISOString(), userData, local };
  // On disk without the share secret; restoreOwner uses the snapshot in memory.
  writeFileSync(join(out, "owner-before.json"), JSON.stringify({ ...snap, userData: blankSecret(userData) }, null, 2));
  return snap;
}

/** Puts the snapshot back over a fresh launch and connection, and reads it back to confirm. */
export async function restoreOwner(session, snap) {
  const cdp = await (async () => {
    await session.launch();
    return session.connect();
  })();
  try {
    await cdp.until("window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Recorder", 30_000);
    const now = await cdp.evaluate("window.Capacitor.Plugins.Recorder.getUserData()");
    if (JSON.stringify(now.data) !== JSON.stringify(snap.userData.data))
      await cdp.evaluate(`window.Capacitor.Plugins.Recorder.setUserData({ data: ${JSON.stringify(snap.userData.data)}, expectRevision: ${now.revision} })`);
    await cdp.evaluate(`(() => { const s = ${JSON.stringify(snap.local)}; for (const [k, v] of Object.entries(s)) v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); })()`);
    const back = await cdp.evaluate("window.Capacitor.Plugins.Recorder.getUserData()");
    const local = await cdp.evaluate(`(() => Object.fromEntries(${JSON.stringify(OWNER_KEYS)}.map((k) => [k, localStorage.getItem(k)])))()`);
    return { userData: JSON.stringify(back.data) === JSON.stringify(snap.userData.data), local: JSON.stringify(local) === JSON.stringify(snap.local) };
  } finally {
    cdp.close();
  }
}
