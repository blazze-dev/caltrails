#!/usr/bin/env node
// Check for simplicity.mjs: scans the two fixtures in simplicity-fixtures/ at 390 px and asserts
// that pass-1 has no FAIL, and that fail-1 is caught on sections 3, 4, 8, 11, 12 and 13 (FAIL, the
// spec words them MUST) and on 14 and 15 (WARN, the spec words them SHOULD). Then --drive on
// drive-1.mjs, light and dark: the module's init script ran, the state as loaded keeps one filled
// button, the sheet a tap opens is measured on its own (its two buttons of one fill, one level
// deep), and the dark scheme reached the page (its accent changes).
//
//   node apps/caltrails/app/test/simplicity.check.mjs [--out <dir>] [--playwright <dir>]
//
// Exits 1 when an assertion fails.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const OUT = resolve(opt("--out", join(tmpdir(), "caltrails-simplicity-check")));
const PW = opt("--playwright");
const FIX = join(HERE, "simplicity-fixtures");

execFileSync(
  process.execPath,
  [join(HERE, "simplicity.mjs"), "--html", join(FIX, "pass-1.html"), "--html", join(FIX, "fail-1.html"), "--widths", "390", "--theme", "light", "--out", OUT, ...(PW ? ["--playwright", PW] : [])],
  { stdio: ["ignore", "inherit", "inherit"] },
);
const report = JSON.parse(readFileSync(join(OUT, "simplicity.json"), "utf8"));
const view = (name) => report.views.find((v) => v.view === name && v.width === 390);

let passed = 0;
let failed = 0;
const check = (ok, text) => {
  ok ? passed++ : failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${text}`);
};

const calm = view("pass-1");
check(calm && !calm.error, `pass-1 at 390 scanned${calm?.error ? `: ${calm.error}` : ""}`);
if (calm && !calm.error) {
  const fails = Object.entries(calm.rules).filter(([, r]) => r.status === "fail");
  const warns = Object.entries(calm.rules).filter(([, r]) => r.status === "warn");
  check(!fails.length, `pass-1 has no FAIL${fails.length ? `: ${fails.map(([n, r]) => `§${n} ${r.count} (${r.detail})`).join("; ")}` : ""}`);
  console.log(`note  pass-1 warnings: ${warns.length ? warns.map(([n, r]) => `§${n} ${r.count}`).join(", ") : "none"}`);
}

const busy = view("fail-1");
check(busy && !busy.error, `fail-1 at 390 scanned${busy?.error ? `: ${busy.error}` : ""}`);
if (busy && !busy.error) {
  const want = { 3: "fail", 4: "fail", 8: "fail", 11: "fail", 12: "fail", 13: "fail", 14: "warn", 15: "warn" };
  const caught = [];
  for (const [n, status] of Object.entries(want)) {
    const r = busy.rules[n];
    const ok = r.status === status;
    if (ok) caught.push(n);
    check(ok, `fail-1 §${n} ${status.toUpperCase()}: got ${r.status} ${r.count}, ${r.detail}${r.offenders[0] ? `; first: ${r.offenders[0]}` : ""}`);
  }
  console.log(`note  fail-1 caught on ${caught.map((n) => `§${n}`).join(", ") || "nothing"} of §3, §4, §8, §11, §12, §13, §14, §15`);
}

// --drive: states a URL does not open, measured at each theme.
const DRIVE_OUT = join(OUT, "drive");
execFileSync(
  process.execPath,
  [join(HERE, "simplicity.mjs"), "--url", pathToFileURL(FIX).href + "/", "--drive", join(FIX, "drive-1.mjs"), "--widths", "390", "--theme", "light,dark", "--no-motion-diff", "--out", DRIVE_OUT, ...(PW ? ["--playwright", PW] : [])],
  { stdio: ["ignore", "inherit", "inherit"] },
);
const driven = JSON.parse(readFileSync(join(DRIVE_OUT, "simplicity.json"), "utf8")).views;
const at = (name, theme) => driven.find((v) => v.view === name && v.theme === theme && v.width === 390);
const scanned = ["drive-closed", "drive-sheet"].flatMap((n) => ["light", "dark"].map((t) => at(n, t)));
check(scanned.every((v) => v && !v.error), `drive: both views scanned in light and dark${scanned.filter((v) => v?.error).map((v) => `; ${v.view} ${v.theme}: ${v.error}`).join("")}`);
if (scanned.every((v) => v && !v.error)) {
  check(scanned.every((v) => v.title === "Simplicity drive 1 ready"), `drive: setup's init script ran before the page (title "${scanned[0].title}")`);
  const closed = at("drive-closed", "light").rules;
  const sheet = at("drive-sheet", "light").rules;
  const scope = at("drive-sheet", "light").scope;
  check(closed[3].status === "pass" && closed[3].count === 1 && sheet[3].status === "fail" && sheet[3].count === 2 && sheet[7].count >= 1 && scope === "div.sheet",
    `drive: the tapped sheet is what is measured, alone (closed §3 ${closed[3].status} ${closed[3].count}; sheet §3 ${sheet[3].status} ${sheet[3].count}, §7 ${sheet[7].count}, scope ${scope})`);
  const fills = ["light", "dark"].map((t) => at("drive-sheet", t).rules[3].detail);
  check(fills[0] !== fills[1], `drive: the dark scheme reached the page (fills ${fills.join(" against ")})`);
}
console.log(`simplicity.check: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
