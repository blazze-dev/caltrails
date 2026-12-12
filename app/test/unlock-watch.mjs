// Waits for the owner to unlock the phone, then holds the screen on until the session is done.
// Start it before asking for the unlock, so the 60 s screen timeout never races the session.
//
//   node app/test/unlock-watch.mjs <session dir> [--timeout-min 45]
//
// 1. Saves the owner's stay-on, screen timeout, airplane and night settings to <dir>/owner-settings.json.
// 2. Polls `dumpsys window` until the keyguard is gone and the screen is awake, then at once runs
//    `svc power stayon ac` (the Mac's port reports AC power on this phone) and writes <dir>/unlocked.
// 3. Holds stay-on until <dir>/release appears (the session runner writes it, pass or fail).
// 4. Puts back the owner's stay-on and night mode, and reports airplane mode without touching it
//    (rule 12: no radio toggles here). Also runs on Ctrl-C, SIGTERM and a timeout.
// Waits for the phone to appear on adb first, so it can start before the cable goes in.
// Sends no input to the phone, ever.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
if (!argv[0] || argv[0].startsWith("--")) {
  console.error("usage: unlock-watch.mjs <session dir> [--timeout-min 45]");
  process.exit(2);
}
const dir = resolve(argv[0]);
const t = argv.indexOf("--timeout-min");
const timeoutMin = t >= 0 && Number(argv[t + 1]) > 0 ? Number(argv[t + 1]) : 45;
mkdirSync(dir, { recursive: true });
// A release or unlocked file from an earlier run would end this hold at once, or start the
// session before the owner unlocks: clear both.
for (const f of ["release", "unlocked", "restored.json"]) rmSync(join(dir, f), { force: true });

const ADB = (() => {
  const sdk = join(process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk"), "platform-tools/adb");
  return existsSync(sdk) ? sdk : "adb";
})();
const adb = (...args) => execFileSync(ADB, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString();
const say = (msg) => console.log(`${stamp()} unlock-watch: ${msg}`);

// The phone may not be on the cable yet when the watcher starts: wait for it first.
say("waiting for the phone on adb");
execFileSync(ADB, ["wait-for-device"], { stdio: "ignore", timeout: timeoutMin * 60_000 });

const before = {
  stayOn: adb("shell", "settings", "get", "global", "stay_on_while_plugged_in"),
  screenOffTimeout: adb("shell", "settings", "get", "system", "screen_off_timeout"),
  airplane: adb("shell", "settings", "get", "global", "airplane_mode_on"),
  night: adb("shell", "cmd", "uimode", "night").replace(/^Night mode:\s*/, "").trim(),
  savedAt: stamp(),
};
writeFileSync(join(dir, "owner-settings.json"), JSON.stringify(before, null, 2));
say(`owner settings saved: stay-on ${before.stayOn}, timeout ${before.screenOffTimeout} ms, airplane ${before.airplane}, night ${before.night}`);

let restored = false;
function restore(why) {
  if (restored) return;
  restored = true;
  const notes = [];
  try {
    adb("shell", "settings", "put", "global", "stay_on_while_plugged_in", /^\d+$/.test(before.stayOn) ? before.stayOn : "0");
    notes.push(`stay-on ${adb("shell", "settings", "get", "global", "stay_on_while_plugged_in")}`);
  } catch (e) {
    notes.push(`stay-on NOT restored (${e.message.split("\n")[0]})`);
  }
  try {
    if (before.night) adb("shell", "cmd", "uimode", "night", before.night);
    notes.push(`night ${adb("shell", "cmd", "uimode", "night").replace(/^Night mode:\s*/, "").trim()}`);
  } catch (e) {
    notes.push(`night NOT restored (${e.message.split("\n")[0]})`);
  }
  try {
    const air = adb("shell", "settings", "get", "global", "airplane_mode_on");
    notes.push(air === before.airplane ? `airplane ${air} as before` : `airplane is ${air}, was ${before.airplane}: left alone (rule 12)`);
  } catch {}
  const done = { why, restoredAt: stamp(), notes };
  writeFileSync(join(dir, "restored.json"), JSON.stringify(done, null, 2));
  say(`restored (${why}): ${notes.join(", ")}`);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
  restore(sig);
  process.exit(130);
});
process.on("exit", () => restore("exit"));

const unlocked = () => {
  let win;
  let power;
  try {
    win = adb("shell", "dumpsys", "window");
    power = adb("shell", "dumpsys", "power");
  } catch {
    return false; // the cable moved or adb restarted: keep polling
  }
  // Unlocked only on a positive reading: the keyguard reported gone, not merely unmentioned.
  const gone = /isKeyguardShowing=false/.test(win) && !/mDreamingLockscreen=true/.test(win);
  const awake = /mWakefulness=Awake/.test(power);
  return awake && gone;
};

const end = Date.now() + timeoutMin * 60_000;
say("waiting for the owner to unlock the phone");
while (!unlocked()) {
  if (Date.now() > end) {
    say(`no unlock in ${timeoutMin} min; giving up`);
    process.exit(3);
  }
  await sleep(500);
}
adb("shell", "svc", "power", "stayon", "ac");
writeFileSync(join(dir, "unlocked"), stamp() + "\n");
say("unlocked; screen held on with svc power stayon ac");

while (!existsSync(join(dir, "release"))) {
  if (Date.now() > end + 120 * 60_000) {
    say("held for over two hours past the wait; releasing");
    break;
  }
  await sleep(1000);
}
restore(existsSync(join(dir, "release")) ? "release file" : "hold timeout");
process.exit(0);
