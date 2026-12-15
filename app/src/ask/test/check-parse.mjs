#!/usr/bin/env node
// The parser corpus: every phrasing in corpus.mjs must give the intent it names. The rules must
// pass 90% before any UI is built on them (plan, build step 1); this check holds the bar at 90%
// and prints each miss. It also checks normalizeIntent against bad input and the follow-ups.
//
//   node app/src/ask/test/check-parse.mjs
import "../../live/test/ts-resolve.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CORPUS, TODAY } from "./corpus.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const { parseAsk, refineIntent, isFollowUp, asksForMore } = await import(join(HERE, "../parse.ts"));
const { normalizeIntent, emptyIntent, hasConstraint } = await import(join(HERE, "../intent.ts"));

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};

const same = (want, got) => {
  if (Array.isArray(want)) return Array.isArray(got) && want.length === got.length && want.every((x) => got.includes(x));
  if (want && typeof want === "object") return !!got && Object.entries(want).every(([k, v]) => same(v, got[k]));
  if (typeof want === "number") return typeof got === "number" && Math.abs(want - got) <= Math.max(1e-6, Math.abs(want) * 0.005);
  return want === got;
};

// ---- corpus ---------------------------------------------------------------------------------
let ok = 0;
const misses = [];
const t0 = performance.now();
for (const [text, want] of CORPUS) {
  const got = parseAsk(text, TODAY);
  const bad = Object.entries(want).filter(([k, v]) => !same(v, got[k]));
  if (bad.length) misses.push(`  "${text}"\n${bad.map(([k, v]) => `      ${k}: want ${JSON.stringify(v)}, got ${JSON.stringify(got[k])}`).join("\n")}`);
  else ok++;
}
const ms = (performance.now() - t0) / CORPUS.length;
for (const m of misses) console.log(`miss${m.slice(4)}`);
const rate = ok / CORPUS.length;
console.log(`corpus: ${ok} of ${CORPUS.length} exact (${(rate * 100).toFixed(1)}%), ${ms.toFixed(2)} ms per phrase`);
check(CORPUS.length >= 150, `corpus holds at least 150 phrasings (${CORPUS.length})`);
check(rate >= 0.9, "rules alone pass 90% of the corpus");
check(ms < 10, "a phrase parses in under 10 ms");

// ---- the plan's example ---------------------------------------------------------------------
{
  const i = parseAsk("suggest a quick hike after work, something easy, in the shade", TODAY);
  check(i.unparsed.length === 0, `the plan's example leaves no word unparsed (${JSON.stringify(i.unparsed)})`);
  check(hasConstraint(i), "the example has constraints");
}
check(!hasConstraint(parseAsk("Muir Woods", TODAY)) || parseAsk("Muir Woods", TODAY).near === null, "a plain name search has no constraint");
check(!hasConstraint(emptyIntent()), "an empty intent has no constraint");
check(parseAsk("zzxq flarbl", TODAY).unparsed.length === 2, "unknown words are reported as unparsed");

// ---- normalizeIntent ------------------------------------------------------------------------
{
  const n = normalizeIntent({ difficulty: ["easy", "banana"], maxHours: -3, minHours: 2, maxDistanceM: "far", near: "x".repeat(100), start: { kind: "clock" }, shape: "loop", evil: true, dogs: "yes" });
  check(n.difficulty.length === 1 && n.difficulty[0] === "easy", "normalize drops an unknown difficulty");
  check(n.maxHours === null && n.minHours === 2, "normalize drops a negative number and keeps a good one");
  check(n.maxDistanceM === null, "normalize drops a string where a number belongs");
  check(n.near === null, "normalize drops an overlong place name");
  check(n.start === null, "normalize drops a clock start with no hour");
  check(n.shape.length === 0 && !("evil" in n) && n.dogs === false, "normalize drops a bad list, unknown keys and truthy non-booleans");
  check(normalizeIntent(null).difficulty.length === 0 && normalizeIntent("hi").soft.length === 0, "normalize survives null and strings");
  const r = normalizeIntent({ minHours: 5, maxHours: 2 });
  check(r.minHours === null && r.maxHours === 2, "normalize drops a range that points backwards");
}

// ---- follow-ups -----------------------------------------------------------------------------
{
  const base = parseAsk("easy hike under 2 hours within 30 minutes", TODAY);
  const shorter = refineIntent(base, "shorter", TODAY);
  check(Math.abs(shorter.maxHours - 1.4) < 1e-9 && shorter.difficulty[0] === "easy", "shorter scales the time and keeps the rest");
  const closer = refineIntent(base, "closer", TODAY);
  check(closer.maxDriveMin === 15, "closer halves the drive");
  const view = refineIntent(base, "with a view", TODAY);
  check(view.soft.includes("views") && view.maxHours === 2, "with a view adds a lean and keeps the time");
  const dog = refineIntent(base, "dog friendly", TODAY);
  check(dog.dogs && dog.difficulty[0] === "easy", "dog friendly adds the flag");
  const harder = refineIntent(base, "harder", TODAY);
  check(harder.difficulty.includes("hard") && !harder.difficulty.includes("easy"), "harder replaces easy");
  check(["shorter", "with a view", "dog friendly", "no, easier", "closer please"].every(isFollowUp), "short refinements read as follow-ups");
  check(!isFollowUp("easy loop near Mill Valley") && !isFollowUp("hike to a waterfall"), "fresh requests do not read as follow-ups");
  check(["something else", "another one", "show me another option"].every(asksForMore) && !asksForMore("easy hike"), "asks for more are found");
}

console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
