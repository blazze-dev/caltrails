// Phone half of job 2.9's gate, for the overseer's batched phone session. Unattended.
//
//   node app/test/phone-gate-2.9.mjs <out dir>
//
// Assumes the app is installed from main and the pack, with its search file, is pushed and
// already copied into OPFS (phone-gate-2.8 does the first copy). In airplane mode from a cold
// start it measures how long the search file takes to load and parse (HANDOFF section 7 item 3:
// under 300 ms), types "tenn" and reads the first hike, and takes screenshots of the list, the
// search and the filter sheet, light and dark. Settings it changes are put back on exit.
import { adb, phoneSession, sleep } from "./phone-cdp.mjs";

const { OUT, result, save, connect, shot, launch } = phoneSession(process.argv[2], "phone-gate-2.9");

adb("shell", "cmd connectivity airplane-mode enable");
await sleep(3000);
result.airplane = adb("shell", "settings get global airplane_mode_on") === "1";

const runs = [];
for (let run = 0; run < 3; run++) {
  const launched = await launch();
  const cdp = await connect();
  await cdp.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 120_000, 100);
  const timing = await cdp.evaluate("(async () => (await window.__sb.exploreData)?.timing ?? null)()", 60_000);
  runs.push({ ...launched, ...timing, loadAndParseMs: timing ? timing.readMs + timing.parseMs : null });
  if (run < 2) cdp.close();
  else {
    result.parse = runs;
    result.parseUnder300 = runs.every((r) => r.loadAndParseMs !== null && r.loadAndParseMs < 300);
    for (const night of ["no", "yes"]) {
      adb("shell", `cmd uimode night ${night}`);
      await sleep(1500);
      const scheme = night === "yes" ? "dark" : "light";
      await cdp.evaluate("window.__sb.frame.show('explore')");
      await cdp.until("document.querySelector('.list-results .card')", 30_000);
      shot(`explore-list-${scheme}`);
      await cdp.evaluate(`(() => { const i = document.querySelector('.search-input'); i.value = 'tenn'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(800);
      result[`tenn_${scheme}`] = await cdp.evaluate("[...document.querySelectorAll('.list-results .card-name')].slice(0, 3).map((e) => e.textContent)");
      shot(`explore-tenn-${scheme}`);
      await cdp.evaluate(`(() => { const i = document.querySelector('.search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(500);
      await cdp.evaluate("document.querySelector('[data-act=\"filters\"]').click()");
      await sleep(800);
      shot(`explore-filters-${scheme}`);
      await cdp.evaluate("document.querySelector('.sheet-close').click()");
      await sleep(500);
    }
    result.tennFirstIsTennesseeValley = result.tenn_light?.[0] === "Tennessee Valley Trail";
    cdp.close();
  }
}

result.pass = result.airplane === true && result.parseUnder300 === true && result.tennFirstIsTennesseeValley === true;
result.finished = new Date().toISOString();
save();
console.log(JSON.stringify({ ...result, shots: `${result.shots.length} in ${OUT}` }, null, 2));
process.exit(result.pass ? 0 : 1);
