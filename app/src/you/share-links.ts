// Deleting a hike takes its public recap link down (Jon, 2026-12-22). These two changes to the
// user data are kept apart from the sheet so they can be checked without a browser.
import type { UserData } from "../shared/userdata";
import type { ShareRecord } from "../share";

const sharesOf = (data: UserData) => ({ ...((data.shares ?? {}) as Record<string, ShareRecord>) });
const pendingOf = (data: UserData) => (Array.isArray(data.pendingDeletes) ? (data.pendingDeletes as string[]) : []);

/** Moves a hike's link to pendingDeletes. Returns the record dropped, or null if it had none. */
export function dropShare(data: UserData, hikeId: string): ShareRecord | null {
  const shares = sharesOf(data);
  const record = shares[hikeId];
  if (!record?.id) return null;
  delete shares[hikeId];
  data.shares = shares;
  data.pendingDeletes = [...new Set([...pendingOf(data), record.id])];
  return record;
}

/** Undo: puts the link back, only while the server has not been told to delete it. */
export function restoreShare(data: UserData, hikeId: string, record: ShareRecord): boolean {
  const pending = pendingOf(data);
  if (!pending.includes(record.id)) return false;
  const left = pending.filter((id) => id !== record.id);
  if (left.length) data.pendingDeletes = left;
  else delete data.pendingDeletes;
  data.shares = { ...sharesOf(data), [hikeId]: record };
  return true;
}
