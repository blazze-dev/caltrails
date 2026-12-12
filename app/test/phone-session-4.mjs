// Phase 4 batched phone session, in the same layout as app/test/phone-session.mjs
// (<session dir>/<step>/, screens/, index.json) so docs/review/build.mjs reads it.
//   node app/test/phone-session-4.mjs <app dir> <session dir> <step,step,...>
//   node app/test/phone-session-4.mjs <app dir> <session dir> index      (rebuild index.json only)
// Steps: push, open-app, gate-4-you, share-key, gate-4. Waits for an idle phone first (no call,
// the launcher or CalTrails in front, for 10 s). Start app/test/unlock-watch.mjs before it, and
// write the watcher's release file after the last step: this runner never releases the hold.
// Never sends input itself; the gates do, through requireFocus. A step that loses adb is rerun
// from its start, never resumed. Headless captures may sit beside the steps (headless/, themes/)
// and are indexed with them.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const [appArg, sessArg, stepArg] = process.argv.slice(2);
const APP = resolve(appArg);
const sessionDir = resolve(sessArg);
const T = join(APP, "app", "test");
mkdirSync(sessionDir, { recursive: true });
const want = stepArg === "index" ? [] : stepArg.split(",");

if (want.length) {
  const sh = (...a) => spawnSync("adb", ["shell", ...a], { encoding: "utf8" }).stdout ?? "";
  let quietSince = 0, said = false;
  for (;;) {
    const call = /mCallState=(\d)/.exec(sh("dumpsys", "telephony.registry"))?.[1] ?? "0";
    const focus = /mCurrentFocus=(.*)/.exec(sh("dumpsys", "window"))?.[1] ?? "";
    const idle = call === "0" && /launcher|nexuslauncher|com\.reductivist\.switchback\//i.test(focus);
    if (idle) { quietSince ||= Date.now(); if (Date.now() - quietSince >= 10_000) break; }
    else { quietSince = 0; if (!said) console.log(`session: waiting for an idle phone (call ${call}, front: ${focus.trim() || "none"})`); said = true; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log("session: the phone is idle; starting");
}

const node = (script, ...args) => [process.execPath, [join(T, script), ...args]];
const all = {
  push: { cmd: node("push-packs.mjs", join(APP, "pipeline", "out", "norcal")) },
  "open-app": { cmd: ["adb", ["shell", "am", "start", "-W", "-n", "com.reductivist.switchback/.MainActivity"]] },
  "gate-4-you": { dir: true, cmd: (d) => node("phone-gate-4-you.mjs", d) },
  "share-key": { cmd: node("set-share-key.mjs") },
  "gate-4": { dir: true, cmd: (d) => node("phone-gate-4.mjs", d) },
};
const logFile = join(sessionDir, "steps.json");
const log = existsSync(logFile) ? JSON.parse(readFileSync(logFile, "utf8")) : [];
let failed = null;
for (const name of want) {
  const s = all[name];
  const dir = join(sessionDir, name);
  if (s.dir) mkdirSync(dir, { recursive: true });
  const [bin, args] = typeof s.cmd === "function" ? s.cmd(dir) : s.cmd;
  const t = Date.now();
  console.log(`session: ${name} ...`);
  const r = spawnSync(bin, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 1 << 26 });
  writeFileSync(join(sessionDir, `${name}.output.txt`), `${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  const entry = { step: name, exit: r.status, ms: Date.now() - t, out: s.dir ? relative(sessionDir, dir) : null, tail: (r.stdout ?? "").trim().split("\n").slice(-3) };
  log.push(entry);
  console.log(`session: ${name} exit ${r.status} in ${Math.round(entry.ms / 1000)} s`);
  if (r.status !== 0) {
    failed = name;
    console.log((r.stdout ?? "").split("\n").slice(-25).join("\n"));
    console.log((r.stderr ?? "").split("\n").slice(-10).join("\n"));
    break;
  }
}
writeFileSync(logFile, JSON.stringify(log, null, 2));

const screens = join(sessionDir, "screens");
mkdirSync(screens, { recursive: true });
const index = [];
const walk = (dir) => {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { if (full !== screens) walk(full); }
    else if (name.endsWith(".png")) {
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
console.log(`session: ${failed ? `stopped at ${failed}` : `${want.length} steps passed`}; ${index.length} screenshots`);
process.exit(failed ? 1 : 0);
