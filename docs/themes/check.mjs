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
console.log(bad ? `${bad} pairs under 7:1` : "all pairs at 7:1 or better");
process.exit(bad ? 1 : 0);
