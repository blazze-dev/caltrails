// The Phase 2 gate on the phone, for the overseer's batched session. Unattended.
//
//   node app/test/phone-gate-phase-2.mjs <out dir>
//
// Runs app/test/phase-2-flow.mjs twice, light then dark, each from a cold start in airplane
// mode: find a hike by name and by a filter, open its page, drag its profile, save it, open You
// and open the past hike 20261128-120158 (read only: nothing is written to the owner's tracks).
// The owner's user-data document is copied first and written back at the end, so the save leaves
// no trace. Airplane mode, night mode and screen stay-on are put back by the exit trap.
// Exit code 1 when any step fails.
import { adb, phoneSession, restoreOwner, sleep, snapshotOwner } from "./phone-cdp.mjs";
import { runPhase2 } from "./phase-2-flow.mjs";

const session = phoneSession(process.argv[2], "phone-gate-phase-2");
const { OUT, result, save, connect, shot, launch } = session;
let cdp = null;

const driver = {
  async coldStart() {
    cdp?.close();
    const launched = await launch();
    cdp = await connect();
    return launched;
  },
  eval: (expr) => cdp.evaluate(expr),
  until: (expr, ms) => cdp.until(expr, ms, 150),
  async drag(x0, y0, x1, y1) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= 12; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 12, y: y0 + ((y1 - y0) * i) / 12 }] });
      await sleep(30);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  },
  async shot(label) {
    shot(label);
    return `${label}.png`;
  },
};

let snap = null;
try {
  // The owner's lists, settings and app state, on disk (owner-before.json) before anything changes.
  await driver.coldStart();
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 120_000, 150);
  snap = await snapshotOwner(cdp, OUT);

  adb("shell", "cmd connectivity airplane-mode enable");
  await sleep(3000);
  result.airplane = adb("shell", "settings get global airplane_mode_on") === "1";
  result.steps = [];
  for (const night of ["no", "yes"]) {
    adb("shell", `cmd uimode night ${night}`);
    await sleep(1500);
    result.steps.push(...(await runPhase2(driver, night === "yes" ? "dark" : "light")));
    save();
  }
  result.pass = result.airplane && result.steps.length === 16 && result.steps.every((s) => s.ok);
} finally {
  // Put everything back over a fresh launch and connection, and confirm it by reading it back.
  cdp?.close();
  if (snap) {
    try {
      result.restored = await restoreOwner(session, snap);
    } catch (e) {
      result.restoreError = String(e);
    }
  }
  result.finished = new Date().toISOString();
  save();
  for (const s of result.steps ?? []) console.log(`${s.ok ? "pass" : "FAIL"} ${s.scheme} ${s.step} ${s.ms} ms ${JSON.stringify(s.detail)}`);
  console.log(`phone gate phase 2: ${result.pass ? "pass" : "fail"} (${OUT})`);
}
const restored = result.restored?.userData === true && result.restored?.local === true;
if (!restored) console.log(`phone gate phase 2: the owner's data was NOT confirmed restored; ${OUT}/owner-before.json holds it`);
process.exit(result.pass && restored ? 0 : 1);
