#!/usr/bin/env node
// Gate for D.8: runs the simplicity scanner (simplicity.mjs) over every app view the drive
// groups reach, and fails when any blocking section of the `simplicity` block in
// .github/gates/rules.json (sections 3, 8, 11 and 12) fails on any view, width or theme. A named
// exception in that block (the recap flyover, section 13) is honoured by view name only.
//
//   node app/test/gate-simplicity.mjs --url <app url> --playwright <dir> [--out <dir>] [--full]
//        [--recap-url <served recap page>]
//
// Default scans at 390 px, light. --full scans 360, 390 and 412 px, light and dark.
// --recap-url adds the recap page as the view "recap", so its exception applies.
// Exits 1 when a blocking rule fails or a scan errors.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const URL_ = opt("--url");
const PW = opt("--playwright");
const OUT = resolve(opt("--out", join(tmpdir(), "caltrails-simplicity-gate")));
const FULL = args.includes("--full");
const RECAP = opt("--recap-url");
if (!URL_ || !PW) {
  console.error("usage: node app/test/gate-simplicity.mjs --url <app url> --playwright <dir> [--out <dir>] [--full] [--recap-url <url>]");
  process.exit(2);
}
const R = JSON.parse(readFileSync(join(REPO, ".github/gates/rules.json"), "utf8")).simplicity;
const drives = readdirSync(join(HERE, "simplicity-drive")).filter((f) => f.endsWith(".mjs")).flatMap((f) => ["--drive", join(HERE, "simplicity-drive", f)]);
execFileSync(
  process.execPath,
  [join(HERE, "simplicity.mjs"), "--url", URL_, ...drives, ...(RECAP ? ["--views", `recap=${RECAP}`] : []), "--widths", FULL ? "360,390,412" : "390", "--theme", FULL ? "light,dark" : "light", "--out", OUT, "--playwright", PW],
  { stdio: ["ignore", "ignore", "inherit"] },
);
const report = JSON.parse(readFileSync(join(OUT, "simplicity.json"), "utf8"));
let failed = 0;
const say = (ok, msg, more = "") => {
  console.log(`${ok ? "pass" : "FAIL"}  ${msg}${more ? `: ${more}` : ""}`);
  if (!ok) failed++;
};
const errors = report.views.filter((v) => v.error);
say(!errors.length, `${report.views.length} scans ran`, errors.map((v) => `${v.view} ${v.error}`).slice(0, 3).join(" | "));
const exempt = (view, n) => R.exceptions.some((e) => e.view === view && e.section === n);
for (const n of R.blocking) {
  const bad = report.views.filter((v) => !v.error && v.rules[n].status === "fail" && !exempt(v.view, n));
  say(!bad.length, `section ${n} passes on every view`, bad.slice(0, 4).map((v) => `${v.view} ${v.width}px ${v.theme} (${v.rules[n].offenders.slice(0, 1).join("; ").slice(0, 120)})`).join(" | "));
}
for (const n of R.reported) {
  const worse = report.views.filter((v) => !v.error && ["fail", "warn"].includes(v.rules[n].status) && !exempt(v.view, n)).length;
  console.log(`note  section ${n} reported: ${worse} of ${report.views.length} scans warn or fail (not blocking)`);
}
console.log(failed ? `gate simplicity: ${failed} FAILED` : "gate simplicity: pass");
process.exit(failed ? 1 : 0);
