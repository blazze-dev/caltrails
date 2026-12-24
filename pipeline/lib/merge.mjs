// One hike listed twice: candidates in one park whose names differ only by "Trail" or "Loop"
// and whose lines touch become one, before shape, distance and climb are worked out.
import { normalizeName } from "./hikes.mjs";
import { haversine, lineLength, mergeLines } from "./osm.mjs";

const TOUCH_M = 15;
const FILLER = new Set(["trail", "loop"]);

export const baseName = (name) => normalizeName(name).split(" ").filter((w) => !FILLER.has(w)).join(" ");

/** True when two sets of ways share a node, or a way end of one lies within 15 m of a point of the other. */
export function touching(a, b) {
  const nodes = new Set(a.flatMap((w) => w.ids));
  if (b.some((w) => w.ids.some((id) => nodes.has(id)))) return true;
  const endNear = (from, to) =>
    from.some((w) => [0, w.coords.length - 2].some((i) =>
      to.some((o) => {
        for (let j = 0; j < o.coords.length; j += 2) if (haversine(w.coords[i], w.coords[i + 1], o.coords[j], o.coords[j + 1]) <= TOUCH_M) return true;
        return false;
      })));
  return endNear(a, b) || endNear(b, a);
}

const metres = (item) => item.wayList.reduce((m, w) => m + lineLength(w.coords), 0);
const number = (id) => Number(id.slice(1));

function joined(members) {
  // A route relation keeps its id and name; otherwise the lowest way id and the longest name.
  const route = members.filter((m) => m.hike.source === "route").sort((a, b) => metres(b) - metres(a))[0];
  const lead = route ?? [...members].sort((a, b) => number(a.hike.id) - number(b.hike.id))[0];
  const named = route ?? [...members].sort((a, b) => metres(b) - metres(a))[0];
  const wayList = [...new Map(members.flatMap((m) => m.wayList).map((w) => [w.id, w])).values()];
  const hike = {
    ...lead.hike,
    name: named.hike.name,
    ways: wayList.map((w) => w.id),
    lines: mergeLines(wayList),
    mergedIds: members.filter((m) => m !== lead).map((m) => m.hike.id).sort(),
  };
  return { ...lead, hike, wayList };
}

/** The park and base name a candidate may be merged under, or null. */
export const mergeKey = (item) => {
  const base = baseName(item.hike.name);
  return item.park && base ? `${item.park}|${base}` : null;
};

/** items: [{ hike, wayList, park }] (park a string or null). Returns { items, groups }. */
export function mergeCandidates(items) {
  const keyed = new Map();
  for (const item of items) {
    const key = mergeKey(item);
    if (!key) continue;
    if (!keyed.has(key)) keyed.set(key, []);
    keyed.get(key).push(item);
  }
  const gone = new Set();
  const added = [];
  const groups = [];
  for (const list of keyed.values()) {
    if (list.length < 2) continue;
    const left = new Set(list);
    for (const first of list) {
      if (!left.delete(first)) continue;
      const members = [first];
      for (let i = 0; i < members.length; i++) {
        for (const other of left) {
          if (!touching(members[i].wayList, other.wayList)) continue;
          left.delete(other);
          members.push(other);
        }
      }
      if (members.length < 2) continue;
      for (const m of members) gone.add(m);
      const one = joined(members);
      added.push(one);
      groups.push({ id: one.hike.id, name: one.hike.name, park: first.park.split("|")[0], from: members.map((m) => ({ id: m.hike.id, name: m.hike.name })) });
    }
  }
  return { items: [...items.filter((i) => !gone.has(i)), ...added], groups };
}
