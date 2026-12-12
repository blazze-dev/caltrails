// Headless check for the live strip's sunset and turn-around marks (D.6 job 3).
//
//   node app/test/strip-check.mjs <built web root> <playwright module> <out dir> [packs dir]
//
// strip.ts is loaded into the built app's page (so it has the app's colours) and drawn at 360,
// 390 and 412 px, light and dark, for a 9 km route with: both marks mid-route, the turn mark near
// the start, the sunset mark near the end, the two marks close together, only a sunset mark, and
// no marks. Each label must sit inside the strip, the two labels must not touch, a rule must sit
// at the metre asked for, and the drawing is audited for contrast and overflow.
import { spawn } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOOKS, applyLook, lookAudit } from "./looks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [webRoot, playwrightPath, outDir, packsArg] = process.argv.slice(2);
const packs = resolve(packsArg ?? join(HERE, "..", "..", "pipeline", "out", "marin"));
const OUT = resolve(outDir);
const SHOTS = join(OUT, "shots");
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(resolve(playwrightPath));
const code = stripTypeScriptTypes(readFileSync(join(HERE, "..", "src", "live", "strip.ts"), "utf8")).replace(/^export /gm, "");
const server = spawn(process.execPath, [join(HERE, "serve.mjs"), resolve(webRoot), "4691", packs], { stdio: "ignore" });
process.on("exit", () => server.kill());
await new Promise((r) => setTimeout(r, 600));

const N = 181; // a 9 km route, a point every 50 m, up then down
const d = Array.from({ length: N }, (_, i) => i * 50);
const e = d.map((m) => 100 + 300 * Math.sin((Math.PI * m) / 9000));
const CASES = [
  ["both mid-route", { sunsetM: 6200, turnM: 3500, turnLabel: "Turn by 3:40 PM" }],
  ["turn near the start", { sunsetM: 5000, turnM: 150, turnLabel: "Turn by 2:10 PM" }],
  ["sunset near the end", { sunsetM: 8900, turnM: 6000, turnLabel: "Turn by 4:05 PM" }],
  ["marks close together", { sunsetM: 4300, turnM: 4100, turnLabel: "Turn by 4:20 PM" }],
  ["sunset only", { sunsetM: 7000, turnM: null, turnLabel: "" }],
  ["no marks", null],
];

const ctx = await chromium.launchPersistentContext(join(OUT, "profile"), { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"], viewport: { width: 390, height: 844 } });
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto("http://127.0.0.1:4691/");
await page.waitForFunction(() => window.__sb?.packs.state.phase === "ready", null, { timeout: 600_000 });
await page.evaluate((src) => {
  const fn = new Function(`${src}; return { drawStrip };`)();
  window.__strip = fn.drawStrip;
  document.body.innerHTML = '<div style="padding:16px;background:var(--paper)"><section class="live-strip"><h2 class="live-strip-title">Gerbode Valley Loop Trail</h2><svg class="live-strip-svg"></svg></section></div>';
}, code);
const results = [];
const checks = {};
for (const [name, marks] of CASES) {
  for (const [w, h] of [[360, 780], [390, 844], [412, 915]]) {
    for (const scheme of LOOKS) {
      await page.setViewportSize({ width: w, height: h });
      await applyLook(page, scheme);
      await page.evaluate(([dd, ee, m]) => window.__strip(document.querySelector(".live-strip-svg"), { d: dd, e: ee }, 1500, m), [d, e, marks]);
      const a = await lookAudit(page, scheme);
      const info = await page.evaluate(() => {
        const svg = document.querySelector(".live-strip-svg");
        const box = svg.getBoundingClientRect();
        const rel = (el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left - box.left, right: r.right - box.left, top: r.top - box.top };
        };
        return {
          w: box.width,
          labels: [...svg.querySelectorAll(".strip-flag-label")].map((t) => ({ text: t.textContent, ...rel(t) })),
          rules: [...svg.querySelectorAll(".strip-flag-rule")].map((l) => ({ cls: l.getAttribute("class"), x: Number(l.getAttribute("x1")), vb: svg.viewBox.baseVal.width })),
        };
      });
      const inside = info.labels.every((l) => l.left >= -0.5 && l.right <= info.w + 0.5);
      const apart = info.labels.every((p, i) => info.labels.every((q, j) => i >= j || p.right + 4 <= q.left || q.right + 4 <= p.left));
      const want = marks ? [marks.turnM, marks.sunsetM].filter((v) => v !== null).length : 0;
      const key = `${name} ${scheme} ${w}`;
      checks[`${key}: ${want} labels`] = info.labels.length === want;
      checks[`${key}: labels inside`] = inside;
      checks[`${key}: labels apart`] = apart;
      if (marks?.sunsetM) {
        const r = info.rules.find((x) => x.cls.includes("strip-sunset"));
        checks[`${key}: sunset rule at its metre`] = !!r && Math.abs(r.x / r.vb - marks.sunsetM / 9000) < 0.01;
      }
      if (scheme === "light" && w === 360) await page.locator(".live-strip").screenshot({ path: join(SHOTS, `${name.replace(/ /g, "-")}.png`) });
      results.push({ name, scheme, width: w, ...a });
    }
  }
}
await ctx.close();
server.kill();
const bad = results.filter((r) => r.fails.length || r.wraps.length || r.clipped.length || r.overflowX);
const failedChecks = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
const pass = !bad.length && !failedChecks.length;
const summary = { cases: CASES.length, captures: results.length, failingCaptures: bad.length, failedChecks: failedChecks.slice(0, 10), pass };
writeFileSync(join(OUT, "strip-check.json"), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
for (const f of bad.slice(0, 8)) console.log("FAIL", f.name, f.scheme, f.width, JSON.stringify({ fails: f.fails.slice(0, 2), wraps: f.wraps.slice(0, 2), clipped: f.clipped.slice(0, 2), overflowX: f.overflowX }).slice(0, 300));
process.exit(pass ? 0 : 1);
