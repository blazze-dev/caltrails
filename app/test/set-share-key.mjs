#!/usr/bin/env node
// Puts the share server's address and key on the phone (Phase 4, recap/FORMAT.md "On the
// phone"): writes `share: { endpoint, secret }` into the app's user data over the Chrome
// DevTools Protocol, the way the phone gates reach the page (native/phone/lib.mjs connectPage).
//
//   node app/test/set-share-key.mjs [--check]
//
// Reads SB_SHARE_ENDPOINT and SB_SHARE_SECRET from apps/caltrails/.env.local (never from git,
// never into the APK) and refuses when either is missing. The secret is never printed: only the
// endpoint, and whether the phone's copy now equals the file's. --check writes nothing and says
// whether the phone already holds the same pair. The app must be open on the phone and unlocked;
// nothing here taps, swipes or switches anything on the phone.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { connectPage } from "../../native/phone/lib.mjs";

const ENV = fileURLToPath(new URL("../../.env.local", import.meta.url));
const check = process.argv.includes("--check");

function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

const env = readEnv(ENV);
const endpoint = (env.SB_SHARE_ENDPOINT ?? "").trim().replace(/\/+$/, "");
const secret = (env.SB_SHARE_SECRET ?? "").trim();
const missing = [!endpoint && "SB_SHARE_ENDPOINT", !secret && "SB_SHARE_SECRET"].filter(Boolean);
if (missing.length) {
  console.error(`set-share-key: ${missing.join(" and ")} missing from ${ENV}; nothing written.`);
  process.exit(2);
}
let url;
try {
  url = new URL(endpoint);
} catch {
  console.error("set-share-key: SB_SHARE_ENDPOINT is not a URL; nothing written.");
  process.exit(2);
}
if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) {
  console.error(`set-share-key: SB_SHARE_ENDPOINT must be an https origin with no path, such as https://recap.example.dev; nothing written.`);
  process.exit(2);
}
if (secret.length < 16) {
  console.error("set-share-key: SB_SHARE_SECRET is shorter than 16 characters; nothing written.");
  process.exit(2);
}

const page = await connectPage(9341);
let code = 0;
try {
  code = await run();
} finally {
  page.close();
}
process.exit(code);

async function run() {
  // The pair goes in as JSON inside the expression; the page answers only booleans and the endpoint.
  const pair = JSON.stringify({ endpoint, secret });
  const same = await page.evaluate(`(async () => {
    const want = ${pair};
    const doc = await Capacitor.Plugins.Recorder.getUserData();
    const s = doc.data && doc.data.share;
    return { same: !!s && s.endpoint === want.endpoint && s.secret === want.secret, had: !!s, endpoint: s ? s.endpoint ?? null : null };
  })()`);
  if (check) {
    console.log(`set-share-key: the phone ${same.same ? "holds" : "does not hold"} the pair from .env.local (endpoint on the phone: ${same.endpoint ?? "none"}).`);
    return same.same ? 0 : 1;
  }
  if (same.same) {
    console.log(`set-share-key: the phone already holds this pair for ${endpoint}; nothing written.`);
    return 0;
  }
  // Read, change, save against the revision read; on CONFLICT read again, as updateUserData does.
  const saved = await page.evaluate(`(async () => {
    const want = ${pair};
    const R = Capacitor.Plugins.Recorder;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const doc = await R.getUserData();
      const data = JSON.parse(JSON.stringify(doc.data || {}));
      data.share = { endpoint: want.endpoint, secret: want.secret };
      try {
        await R.setUserData({ data, expectRevision: doc.revision });
        const back = await R.getUserData();
        const s = back.data && back.data.share;
        return { ok: !!s && s.endpoint === want.endpoint && s.secret === want.secret, revision: back.revision };
      } catch (e) {
        if (e.code !== "CONFLICT" || attempt === 5) return { ok: false, code: e.code || null };
      }
    }
    return { ok: false, code: "CONFLICT" };
  })()`);
  if (!saved.ok) {
    console.error(`set-share-key: the phone did not save the pair (${saved.code ?? "read back differs"}).`);
    return 1;
  }
  console.log(`set-share-key: ${same.had ? "replaced" : "wrote"} the share pair for ${endpoint} (user data revision ${saved.revision}); read back equal.`);
  return 0;
}
