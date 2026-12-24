// Contrast gate for the theme picker: every pair in every theme at 7:1 or better.
//   node apps/caltrails/docs/themes/check.mjs
import { readFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const themes = JSON.parse(readFileSync(new URL("themes.json", here), "utf8"));
const src = readFileSync(new URL("contrast.js", here), "utf8");
const { themeContrast } = new Function(`${src}; return { themeContrast };`)();

let bad = 0;
for (const t of themes) {
  const c = themeContrast(t);
  const low = c.lowest;
  console.log(`${t.name.padEnd(12)} ${c.count} pairs, lowest ${low.ratio.toFixed(2)}:1 (${low.what} ${low.fg} on ${low.bg})`);
  for (const f of c.failing) {
    bad++;
    console.log(`  FAIL ${f.ratio.toFixed(2)}:1 ${f.what} ${f.fg} on ${f.bg}`);
  }
}
// Map rules beyond contrast: roads are neutral greys, and on a dark map "hard" is not white,
// which would read as a road. pipeline/check-contrast.mjs checks the distances between colours.
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
for (const t of themes) {
  const m = t.map;
  for (const k of ["road", "roadEdge"]) {
    const c = m[k] && rgb(m[k]);
    if (c && Math.max(...c) - Math.min(...c) <= 24) continue;
    bad++;
    console.log(`  FAIL ${t.name}: ${k} ${m[k]} is not a neutral grey`);
  }
  if (t.scheme === "dark" && [m.hard, t.ui.hard].some((h) => Math.min(...rgb(h)) >= 215)) {
    bad++;
    console.log(`  FAIL ${t.name}: hard reads as white on a dark map`);
  }
}
console.log(bad ? `${bad} failures` : "all pairs at 7:1 or better, map rules pass");
process.exit(bad ? 1 : 0);
