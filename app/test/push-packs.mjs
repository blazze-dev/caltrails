// Pushes a region pack to the phone, into the folder the app itself created (rule 13: never make
// it with adb), and checks every file's SHA-256 on the phone against the manifest.
//
//   node app/test/push-packs.mjs [pipeline/out/norcal]
//
// Until R2 exists (Phase 5) this is how packs reach the phone. The app copies them into OPFS on
// its next start. Prints one JSON line with the sizes, times and hash results.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const dir = resolve(process.argv[2] ?? join(APP, "pipeline", "out", "norcal"));
const DEST = "/sdcard/Android/data/com.reductivist.switchback/files/packs";
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });

const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const exists = adb("shell", `[ -d ${DEST} ] && echo yes || echo no`).trim();
if (exists !== "yes") {
  console.error(`push-packs: ${DEST} is missing. Open the app once so Android creates it, then run this again.`);
  process.exit(2);
}

const out = { region: manifest.id, files: [], pushedBytes: 0 };
const t0 = Date.now();
for (const f of manifest.files) {
  const local = join(dir, f.name);
  if (statSync(local).size !== f.bytes) throw new Error(`${f.name}: local size differs from the manifest`);
  const remoteSize = adb("shell", `stat -c %s ${DEST}/${f.name} 2>/dev/null || echo 0`).trim();
  const remoteSha = remoteSize === String(f.bytes) ? adb("shell", `sha256sum ${DEST}/${f.name}`).split(/\s+/)[0] : "";
  let pushedMs = 0;
  if (remoteSha !== f.sha256) {
    const t = Date.now();
    adb("push", local, `${DEST}/${f.name}`);
    pushedMs = Date.now() - t;
    out.pushedBytes += f.bytes;
  }
  const sha = pushedMs ? adb("shell", `sha256sum ${DEST}/${f.name}`).split(/\s+/)[0] : remoteSha;
  out.files.push({ name: f.name, bytes: f.bytes, pushedMs, shaMatches: sha === f.sha256 });
}
adb("push", join(dir, "manifest.json"), `${DEST}/manifest.json`);
out.ms = Date.now() - t0;
out.allMatch = out.files.every((f) => f.shaMatches);
console.log(JSON.stringify(out));
process.exit(out.allMatch ? 0 : 1);
