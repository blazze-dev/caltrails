// Touch target audit for design job D.2: every visible control is at least 48 x 48 CSS px, the
// 7 mm floor in Wroblewski's rule 7. Reaches its states through the simplicity drive modules, so it
// sees what the gates see, and measures each at 360, 390 and 412 px.
//
//   node app/test/targets.mjs --url <app url> --drive app/test/simplicity-drive/explore.mjs [--drive ...]
//     [--playwright <path>] [--widths 360,390,412] [--floor 48]
//
// A control is a button, a link that is not inside running text, an input that is not inside a
// label (the label is the target then), a select, a label row, or anything with role button, tab,
// switch, radio or checkbox. Exits 1 when any control is under the floor.
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const every = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
const BASE = opt("--url");
const DRIVES = every("--drive").map((f) => resolve(f));
const FLOOR = Number(opt("--floor", "48"));
const HEIGHTS = { 360: 640, 390: 844, 412: 915 };
const WIDTHS = opt("--widths", "360,390,412")
  .split(",")
  .map((s) => ({ w: Number(s), h: HEIGHTS[Number(s)] ?? 844 }));
const PLAYWRIGHT = opt("--playwright", process.env.GATES_PLAYWRIGHT);
if (!BASE || !DRIVES.length || !PLAYWRIGHT) {
  console.error("usage: node targets.mjs --url <app url> --drive <module.mjs> [--drive ...] --playwright <path>");
  process.exit(2);
}
const { chromium } = await import(PLAYWRIGHT.endsWith(".mjs") ? resolve(PLAYWRIGHT) : join(PLAYWRIGHT, "index.mjs"));

/** Runs in the page: every visible control under the floor, with its size and a name. */
function small(floor) {
  const SEL = 'button, a[href], input:not([type="hidden"]), select, textarea, label, [role="button"], [role="tab"], [role="switch"], [role="radio"], [role="checkbox"]';
  const out = [];
  for (const el of document.querySelectorAll(SEL)) {
    if (!el.getClientRects().length) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.pointerEvents === "none" || el.closest("[hidden], [inert], [aria-hidden='true']")) continue;
    if (el.disabled) continue;
    // The label carries the tap for a control inside it; a label with no control is not a target.
    if (el.tagName !== "LABEL" && el.closest("label")) continue;
    if (el.tagName === "LABEL" && !el.querySelector("input, select, textarea")) continue;
    // A link inside running text is exempt (WCAG 2.5.8 inline exception), and so is the map's
    // attribution line, a sentence of credits MapLibre draws.
    if (el.closest(".maplibregl-ctrl-attrib")) continue;
    if (el.tagName === "A" && el.parentElement && /^(P|LI|SPAN|DD)$/.test(el.parentElement.tagName) && el.parentElement.textContent.trim() !== el.textContent.trim()) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight * 3 || r.right < 0 || r.left > innerWidth) continue;
    if (r.width >= floor - 0.5 && r.height >= floor - 0.5) continue;
    const c = (el.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".");
    const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ").slice(0, 40);
    out.push({ el: el.tagName.toLowerCase() + (c ? "." + c : ""), name, w: Math.round(r.width), h: Math.round(r.height) });
  }
  return out;
}

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const findings = new Map();
let views = 0;
let errors = 0;
for (const file of DRIVES) {
  const mod = await import(pathToFileURL(file).href);
  const group = basename(file, extname(file));
  const env = { base: BASE, url: (p = "") => new URL(p, BASE).href, out: "", widths: WIDTHS, themes: ["light"], group };
  const ctx = await browser.newContext({ viewport: { width: WIDTHS[0].w, height: WIDTHS[0].h }, deviceScaleFactor: 2, timezoneId: "America/Los_Angeles", ...(mod.context ?? {}) });
  if (mod.setup) await mod.setup(ctx, env);
  for (const view of mod.views ?? []) {
    const page = await ctx.newPage();
    try {
      await view.run(page, env);
    } catch (err) {
      console.log(`error  ${group}/${view.name}: ${String(err?.message ?? err).split("\n")[0]}`);
      errors++;
      await page.close();
      continue;
    }
    for (const { w, h } of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      if (view.prepare) await view.prepare(page, env);
      views++;
      for (const f of await page.evaluate(small, FLOOR)) {
        const key = `${f.el} "${f.name}"`;
        const seen = findings.get(key) ?? { ...f, where: new Set() };
        seen.w = Math.min(seen.w, f.w);
        seen.h = Math.min(seen.h, f.h);
        seen.where.add(`${group}/${view.name}@${w}`);
        findings.set(key, seen);
      }
    }
    await page.close();
  }
  await ctx.close();
}
await browser.close();

for (const [key, f] of findings) {
  const where = [...f.where];
  console.log(`small  ${key} ${f.w} x ${f.h} px in ${where.slice(0, 3).join(", ")}${where.length > 3 ? ` and ${where.length - 3} more` : ""}`);
}
console.log(`targets: ${views} view widths measured, ${findings.size} controls under ${FLOOR} px, ${errors} views not reached`);
process.exit(findings.size || errors ? 1 : 0);
