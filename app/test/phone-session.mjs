// The overseer's batched phone session, in order, stopping at the first failure:
//
//   node app/test/phone-session.mjs <session dir> [--install <apk>] [--packs <dir>]
//        [--y <lane Y script> ...] [--skip-push] [--from <step>]
//   node app/test/phone-session.mjs <session dir> --phase 3 --hike <curated id> [--install <apk>]
//        [--watch <watcher dir>] [--push] [--from gate-3 --gate-from follow]
//
// With --watch, waits for app/test/unlock-watch.mjs to report the owner's unlock (<dir>/unlocked)
// before any step, and writes <dir>/release when the session ends, pass or fail, so the watcher
// puts the owner's screen timeout back.
//
// Phase 3: install, open the app (push the pack only with --push: Phase 3 adds no pack files),
// then phone-gate-3.mjs (parity, the debug-replay smoke gate, every live state light and dark).
//
// Phase 2:
//   1. install   adb install -r <apk>, only with --install (never an uninstall)
//   2. push      open the app once (so Android makes its packs folder), then push-packs.mjs
//   3. gate-2.8  phone-gate-2.8.mjs: first copy into OPFS, airplane cold start, 30 s pan, tabs
//   4. gate-2.9  phone-gate-2.9.mjs: search file parse time, "tenn"
//   5. gate-2.10 phone-gate-2.10.mjs: five hikes, forecast online then kept offline
//   6. gate-2.11 phone-gate-2.11.mjs: lists through a force stop and a reinstall with -r
//   7. each --y script, run as given with `--out <its folder>` (lane Y's, never edited here)
//   8. phase-2   phone-gate-phase-2.mjs: the Phase 2 gate, light and dark
//
// Each step writes into its own folder under <session dir>. Every screenshot is then copied into
// <session dir>/screens/ as <step>--<name>.png, and <session dir>/index.json lists them with
// their step, state and scheme, plus each step's exit code and time. The phone must be unlocked
// and on the cable, with the Mac on Wi-Fi (each gate checks and refuses otherwise).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP = resolve(HERE, "..", "..");
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const many = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));
if (!argv[0] || argv[0].startsWith("--")) {
  console.error("usage: phone-session.mjs <session dir> [--install <apk>] [--packs <dir>] [--y <script> ...] [--skip-push] [--from <step>]");
  process.exit(2);
}
const sessionDir = resolve(argv[0]);
const packs = resolve(opt("--packs") ?? join(APP, "pipeline", "out", "norcal"));
const apk = opt("--install");
const from = opt("--from");
mkdirSync(sessionDir, { recursive: true });

const phase = opt("--phase") ?? "2";
const watch = opt("--watch") ? resolve(opt("--watch")) : null;
if (phase === "3" && !opt("--hike")) {
  console.error("phone-session: --phase 3 needs --hike <curated hike id>");
  process.exit(2);
}
// The watcher is released however this ends, the wait for the unlock included. Node skips
// "exit" on a signal it does not handle, so those exit through it too.
const release = () => {
  if (watch) writeFileSync(join(watch, "release"), new Date().toISOString() + "\n");
};
process.on("exit", release);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));
if (watch) {
  console.log(`session: waiting for the owner's unlock (${join(watch, "unlocked")})`);
  while (!existsSync(join(watch, "unlocked"))) await new Promise((r) => setTimeout(r, 500));
  console.log("session: unlocked");
}

// Never open the app over something the owner is doing: no call in progress, and nothing but
// the home screen or CalTrails in front, held for 10 s, before the first step (a gate's end-call
// tap cut off one of the owner's calls on 2026-11-29). Waits as long as it takes.
{
  const sh = (...a) => spawnSync("adb", ["shell", ...a], { encoding: "utf8" }).stdout ?? "";
  let quietSince = 0;
  let said = false;
  for (;;) {
    const call = /mCallState=(\d)/.exec(sh("dumpsys", "telephony.registry"))?.[1] ?? "0";
    const focus = /mCurrentFocus=(.*)/.exec(sh("dumpsys", "window"))?.[1] ?? "";
    const idle = call === "0" && /launcher|nexuslauncher|com\.reductivist\.switchback\//i.test(focus);
    if (idle) {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= 10_000) break;
    } else {
      quietSince = 0;
      if (!said) console.log(`session: waiting for the phone to be idle (call state ${call}, in front: ${focus.trim() || "none"})`);
      said = true;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log("session: the phone is idle; starting");
}

const node = (script, ...args) => [process.execPath, [join(HERE, script), ...args]];
const steps = [];
if (apk) steps.push({ name: "install", cmd: ["adb", ["install", "-r", resolve(apk)]] });
if (phase === "3") {
  steps.push({ name: "open-app", cmd: ["adb", ["shell", "am", "start", "-W", "-n", "com.reductivist.switchback/.MainActivity"]] });
  if (argv.includes("--push")) steps.push({ name: "push", cmd: node("push-packs.mjs", packs) });
  steps.push({ name: "gate-3", dir: true, cmd: (d) => node("phone-gate-3.mjs", d, "--hike", opt("--hike"), ...(opt("--gate-from") ? ["--from", opt("--gate-from")] : [])) });
} else if (!argv.includes("--skip-push")) {
  steps.push({ name: "open-app", cmd: ["adb", ["shell", "am", "start", "-W", "-n", "com.reductivist.switchback/.MainActivity"]] });
  steps.push({ name: "push", cmd: node("push-packs.mjs", packs) });
}
if (phase !== "3") {
  steps.push({ name: "gate-2.8", dir: true, cmd: (d) => node("phone-gate-2.8.mjs", d) });
  steps.push({ name: "gate-2.9", dir: true, cmd: (d) => node("phone-gate-2.9.mjs", d) });
  steps.push({ name: "gate-2.10", dir: true, cmd: (d) => node("phone-gate-2.10.mjs", d, packs) });
  steps.push({ name: "gate-2.11", dir: true, cmd: (d) => node("phone-gate-2.11.mjs", d, ...(apk ? [resolve(apk)] : [])) });
  for (const y of many("--y")) {
    const script = resolve(y);
    steps.push({ name: `y-${basename(script, ".mjs")}`, dir: true, cmd: (d) => [process.execPath, [script, "--out", d]] });
  }
  steps.push({ name: "phase-2", dir: true, cmd: (d) => node("phone-gate-phase-2.mjs", d) });
}

const log = [];
let started = !from;
let failed = null;
for (const s of steps) {
  if (!started && s.name === from) started = true;
  if (!started) continue;
  const dir = join(sessionDir, s.name);
  if (s.dir) mkdirSync(dir, { recursive: true });
  const [bin, args] = typeof s.cmd === "function" ? s.cmd(dir) : s.cmd;
  const t = Date.now();
  console.log(`session: ${s.name} ...`);
  const r = spawnSync(bin, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 1 << 26 });
  if (s.dir) writeFileSync(join(dir, "output.txt"), `${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  const entry = { step: s.name, exit: r.status, ms: Date.now() - t, out: s.dir ? relative(sessionDir, dir) : null, tail: (r.stdout ?? "").trim().split("\n").slice(-3) };
  log.push(entry);
  console.log(`session: ${s.name} exit ${r.status} in ${Math.round(entry.ms / 1000)} s`);
  if (r.status !== 0) {
    failed = s.name;
    console.log((r.stdout ?? "").split("\n").slice(-15).join("\n"));
    console.log((r.stderr ?? "").split("\n").slice(-10).join("\n"));
    break;
  }
}

// Every screenshot in one folder, with an index of what each one shows.
const screens = join(sessionDir, "screens");
mkdirSync(screens, { recursive: true });
const index = [];
const walk = (dir) => {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (full !== screens) walk(full);
    } else if (name.endsWith(".png")) {
      const step = relative(sessionDir, dir).split(/[\\/]/)[0];
      const file = `${step}--${name}`;
      copyFileSync(full, join(screens, file));
      const label = name.replace(/\.png$/, "");
      const scheme = /(^|-)dark(-|$)/.test(label) ? "dark" : /(^|-)light(-|$)/.test(label) ? "light" : null;
      index.push({ file: `screens/${file}`, step, state: label.replace(/-(light|dark)(?=-|$)/, ""), scheme });
    }
  }
};
walk(sessionDir);
index.sort((a, b) => a.file.localeCompare(b.file));
writeFileSync(join(sessionDir, "index.json"), JSON.stringify({ finished: new Date().toISOString(), failed, steps: log, screens: index }, null, 2));
console.log(`session: ${failed ? `stopped at ${failed}` : `${log.length} steps run, all passed`}; ${index.length} screenshots in ${screens}, index.json beside them`);
process.exit(failed ? 1 : 0);
