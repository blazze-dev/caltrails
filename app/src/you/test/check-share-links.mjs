// Deleting a hike queues its recap link for deletion, and Undo can take that back.
//   node --experimental-strip-types app/src/you/test/check-share-links.mjs
import { dropShare, restoreShare } from "../share-links.ts";

let failed = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${msg}`);
  if (!ok) failed++;
};

const record = { id: "a1", url: "https://example.invalid/r/a1/" };
const data = { shares: { h1: record, h2: { id: "b2", url: "u" } }, pendingDeletes: ["old"] };

check(dropShare(data, "none") === null && data.pendingDeletes.length === 1, "a hike with no link changes nothing");
check(dropShare(data, "h1") === record && !data.shares.h1 && !!data.shares.h2, "the deleted hike's link leaves shares alone for others");
check(data.pendingDeletes.join() === "old,a1", "its id waits in pendingDeletes");
check(restoreShare(data, "h1", record) && data.shares.h1 === record && data.pendingDeletes.join() === "old", "Undo puts the link back");

dropShare(data, "h1");
data.pendingDeletes = data.pendingDeletes.filter((id) => id !== "a1");
check(!restoreShare(data, "h1", record) && !data.shares.h1, "a link already taken down is not restored");

process.exit(failed ? 1 : 0);
