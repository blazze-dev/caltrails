// Runs every check that needs no phone, no map pack and no recorded tracks.
//   npm test
// The headless and phone gates under app/test and native/ need a built region pack and a
// browser or a device; they are run by hand (see CONTRIBUTING.md).
import { spawnSync } from "node:child_process";

const CHECKS = [
  "docs/themes/check.mjs",
  "recap/test/check-share.mjs",
  "app/src/shared/test/check-userdata.mjs",
  "app/src/shared/test/check-gpx.mjs",
  "app/src/shared/test/check-position.mjs",
  "pipeline/check-names.mjs",
  "pipeline/check-merge.mjs",
  "app/src/live/test/check-live.mjs",
  "app/src/packs/test/check-loader.mjs",
  "app/src/ask/test/check-parse.mjs",
  "app/src/ask/test/check-rank.mjs",
  "app/src/trail/test/check-weather.mjs",
  "app/src/trail/test/check-getting-there.mjs",
  "app/src/trail/test/check-back-by.mjs",
  "app/src/map/test/check-map.mjs",
  "app/src/you/test/check-first-hike.mjs",
  "app/src/you/test/check-weekly.mjs",
  "app/src/you/test/check-pace-bar.mjs",
  "app/src/you/test/check-share-links.mjs",
  "app/src/shared/test/make-stats-fixture.mjs --check",
];

let failed = 0;
for (const file of CHECKS) {
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", ...file.split(" ")], { encoding: "utf8" });
  const ok = run.status === 0 && !/\bFAIL\b/.test(run.stdout);
  console.log(`${ok ? "ok  " : "FAIL"} ${file}`);
  if (!ok) {
    failed++;
    console.log((run.stdout + run.stderr).split("\n").slice(-12).join("\n"));
  }
}
console.log(failed ? `${failed} of ${CHECKS.length} checks failed` : `all ${CHECKS.length} checks passed`);
process.exit(failed ? 1 : 0);
