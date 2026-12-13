#!/usr/bin/env node
// Check for app/src/shared/userdata.ts: writes keep other keys, retry when another screen saved
// first, and a matched track fills Completed once.
//   node apps/caltrails/app/src/shared/test/check-userdata.mjs
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { updateUserData, markCompletedFromTrack, localDate } = await import(join(HERE, "../userdata.ts"));
let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};

// A store like the plugin's: whole-document writes against a revision.
let doc = { data: { lists: [{ id: "saved", name: "Saved", hikes: [] }], settings: { units: "metric" } }, revision: 7, savedAt: null };
let interfere = 1; // the first write loses to another screen's save
const store = {
  async getUserData() {
    return structuredClone(doc);
  },
  async setUserData({ data, expectRevision }) {
    if (interfere > 0) {
      interfere--;
      doc = { data: { ...doc.data, lists: [{ id: "saved", name: "Saved", hikes: [{ id: "c-x", name: "X", addedAt: 1 }] }] }, revision: doc.revision + 1, savedAt: 1 };
    }
    if (expectRevision !== doc.revision) throw Object.assign(new Error("CONFLICT"), { code: "CONFLICT" });
    doc = { data: structuredClone(data), revision: doc.revision + 1, savedAt: 2 };
    return structuredClone(doc);
  },
};
const added = await markCompletedFromTrack(store, { hikeId: "w12172874", name: "Tennessee Valley Trail", trackId: "20261126-091012", startedAt: new Date(2026, 10, 26, 9, 10).getTime() });
check(added && doc.data.completed?.length === 1 && doc.data.completed[0].date === "2026-11-26", "a matched track fills Completed", JSON.stringify(doc.data.completed));
check(doc.data.lists[0].hikes.length === 1 && doc.data.settings.units === "metric", "the retry after CONFLICT keeps the other screen's save and every other key", `revision ${doc.revision}`);
const again = await markCompletedFromTrack(store, { hikeId: "w12172874", name: "Tennessee Valley Trail", trackId: "20261126-091012", startedAt: 0 });
check(!again && doc.data.completed.length === 1, "the same track never fills Completed twice");
let calls = 0;
const stubborn = { getUserData: store.getUserData, async setUserData() { calls++; throw Object.assign(new Error("CONFLICT"), { code: "CONFLICT" }); } };
let threw = false;
try {
  await updateUserData(stubborn, (d) => { d.x = 1; });
} catch {
  threw = true;
}
check(threw && calls === 5, "it gives up after five conflicts and says so", `${calls} tries`);
let wrote = 0;
const broken = { async getUserData() { return { data: {}, revision: 0, savedAt: null, unreadable: true }; }, async setUserData() { wrote++; return doc; } };
let refused = "";
try {
  await updateUserData(broken, (d) => { d.settings = { units: "imperial" }; });
} catch (e) {
  refused = e.code;
}
check(refused === "UNREADABLE" && wrote === 0, "an unreadable saved document is never replaced by an empty one", `${refused}, ${wrote} writes`);
check(localDate(new Date(2026, 0, 5, 23, 59).getTime()) === "2026-01-05", "local dates");
console.log(failed ? `${failed} FAILED` : "all checks pass");
process.exit(failed ? 1 : 0);
