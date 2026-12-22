#!/usr/bin/env node
// A map update never costs the map that works. The loader runs here against an in-memory stand-in
// for the phone's storage: killed at every write it makes, fed a bad file, and run out of room.
//
//   node --experimental-strip-types app/src/packs/test/check-loader.mjs
import { createHash } from "node:crypto";
import { Packs } from "../loader.ts";

let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  if (!ok || process.env.VERBOSE) console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};
const say = console.log;
console.log = (...a) => void (String(a[0]).startsWith("SB_") || say(...a));

// ---- the phone ----------------------------------------------------------------------------------

let clock = 1;
const phone = { root: new Map(), steps: 0, killAt: Infinity, dead: false, quota: 1e9, failWrite: false, source: null };
const alive = () => {
  if (phone.dead) throw new Error("app killed");
};
/** Every change to storage is one step; the app can be killed just before any of them. */
const step = () => {
  alive();
  if (++phone.steps >= phone.killAt) phone.dead = true;
  alive();
};
const notFound = () => Object.assign(new Error("not found"), { name: "NotFoundError" });

const fileHandle = (node, name) => ({
  kind: "file",
  async getFile() {
    alive();
    const data = node.data;
    const blob = (from, to) => ({ arrayBuffer: async () => new Uint8Array(data.subarray(from, to)).buffer });
    return { name, size: data.length, lastModified: node.mtime, text: async () => data.toString(), slice: blob };
  },
  async createWritable() {
    alive();
    const parts = [];
    return {
      async write(x) {
        alive();
        if (phone.failWrite && name.endsWith(".pmtiles")) throw new DOMException("full", "QuotaExceededError");
        parts.push(Buffer.from(x));
      },
      async close() {
        step();
        node.data = Buffer.concat(parts);
        node.mtime = clock++;
      },
      async abort() {},
    };
  },
});

const dirHandle = (map) => ({
  kind: "directory",
  async getDirectoryHandle(name, o) {
    alive();
    if (!map.has(name)) {
      if (!o?.create) throw notFound();
      step();
      map.set(name, { dir: new Map() });
    }
    return dirHandle(map.get(name).dir);
  },
  async getFileHandle(name, o) {
    alive();
    if (!map.has(name)) {
      if (!o?.create) throw notFound();
      step();
      map.set(name, { data: Buffer.alloc(0), mtime: clock++ });
    }
    return fileHandle(map.get(name), name);
  },
  async removeEntry(name) {
    alive();
    if (!map.has(name)) throw notFound();
    step();
    map.delete(name);
  },
  async *entries() {
    alive();
    for (const [name, node] of [...map]) yield [name, node.dir ? dirHandle(node.dir) : fileHandle(node, name)];
  },
});

const used = (map) => [...map.values()].reduce((n, x) => n + (x.dir ? used(x.dir) : x.data.length), 0);
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { storage: { getDirectory: async () => dirHandle(phone.root), estimate: async () => ({ usage: used(phone.root), quota: phone.quota }) } },
});
globalThis.location = { search: "" };
globalThis.document = { baseURI: "http://phone.test/" };
globalThis.fetch = async (url) => {
  alive();
  const data = phone.source?.[decodeURIComponent(String(url).split("/").pop())];
  return data === undefined ? new Response(null, { status: 404 }) : new Response(data);
};
globalThis.Worker = class {
  hashes = new Map();
  post(data) {
    queueMicrotask(() => this.onmessage({ data }));
  }
  postMessage(m) {
    if (m.type === "begin") this.hashes.set(m.id, createHash("sha256"));
    else if (m.type === "chunk") {
      this.hashes.get(m.id).update(new Uint8Array(m.buf));
      this.post({ type: "ack", id: m.id });
    } else if (m.type === "end") this.post({ type: "digest", id: m.id, sha256: this.hashes.get(m.id).digest("hex") });
    else {
      let node = { dir: phone.root };
      for (const part of m.path) node = node.dir.get(part);
      this.post({ type: "digest", id: m.id, sha256: createHash("sha256").update(node.data).digest("hex") });
    }
  }
  terminate() {}
};

// ---- the packs ----------------------------------------------------------------------------------

const sha = (s) => createHash("sha256").update(s).digest("hex");
/** A region folder: `files` maps a kind to its content. */
function region(files, built) {
  const list = Object.entries(files).map(([kind, body]) => ({ kind, name: `${kind}.pmtiles`, bytes: Buffer.byteLength(body), sha256: sha(body) }));
  const out = { "manifest.json": JSON.stringify({ id: "marin", name: "Marin", box: [0, 0, 1, 1], built, files: list }) };
  for (const [kind, body] of Object.entries(files)) out[`${kind}.pmtiles`] = body;
  return out;
}
const OLD = { base: "base one", trails: "trails one, unchanged", terrain: "terrain one" };
const NEW = { base: "base two is longer", trails: "trails one, unchanged", terrain: "terrain TWO" };
const v1 = region(OLD, "2026-11-01");
const v2 = region(NEW, "2026-12-01");

/** Starts the app: a new loader over whatever storage holds. */
async function boot(source) {
  Object.assign(phone, { source, dead: false, steps: 0 });
  const packs = new Packs();
  const states = [];
  packs.subscribe((s) => states.push(s));
  await packs.load();
  return { packs, states };
}
async function content(packs) {
  const out = {};
  for (const kind of Object.keys(OLD)) out[kind] = await packs.file(kind)?.text();
  return JSON.stringify(out);
}
const stored = () => [...(phone.root.get("packs")?.dir.get("marin")?.dir.keys() ?? [])].sort();
const snapshot = () => {
  const copy = (m) => new Map([...m].map(([k, v]) => [k, v.dir ? { dir: copy(v.dir) } : { ...v }]));
  return copy(phone.root);
};
const reset = (root = new Map()) => Object.assign(phone, { root: new Map(root), killAt: Infinity, quota: 1e9, failWrite: false });

reset();
let app = await boot(v1);
check(app.packs.state.phase === "ready" && (await content(app.packs)) === JSON.stringify(OLD), "a first install is ready");
const installed = snapshot();
const installedNames = stored().join();
const fresh = () => {
  const keep = phone.root;
  phone.root = installed;
  const out = snapshot();
  phone.root = keep;
  reset(out);
};

// An update that goes through.
fresh();
app = await boot(v2);
const steps = phone.steps;
check(app.states.find((s) => s.phase !== "checking")?.phase === "ready", "the old map is ready before any copying", app.states.map((s) => s.phase).join());
check(!app.states.slice(2).some((s) => s.phase !== "ready") && (await content(app.packs)) === JSON.stringify(OLD), "the old map stays on screen through the update");
app = await boot(v2);
check(app.packs.state.phase === "ready" && (await content(app.packs)) === JSON.stringify(NEW), "the next start shows the new map", app.packs.state.phase);
check(stored().length === 5, "the replaced files are cleaned up", stored().join());
app = await boot(null);
check((await content(app.packs)) === JSON.stringify(NEW), "the new map opens with the region folder gone");

// Killed at every step, then opened with and without the region folder.
for (let k = 1; k <= steps; k++) {
  fresh();
  phone.killAt = k;
  await boot(v2);
  phone.killAt = Infinity;
  const left = snapshot();
  app = await boot(null);
  const got = app.packs.state.phase === "ready" ? await content(app.packs) : app.packs.state.phase;
  check(got === JSON.stringify(OLD) || got === JSON.stringify(NEW), `killed at step ${k} of ${steps}, offline: a whole map opens`, got);
  reset(left);
  await boot(v2);
  app = await boot(v2);
  check((await content(app.packs)) === JSON.stringify(NEW) && stored().length === 5, `killed at step ${k} of ${steps}: the update finishes and tidies`, stored().join());
}

// A file that does not match its checksum.
fresh();
app = await boot({ ...v2, "terrain.pmtiles": "terrain BAD" });
let s = app.packs.state;
check(s.phase === "ready" && s.problem?.phase === "failed" && s.problem.reason === "checksum", "a bad file is reported", JSON.stringify(s.problem ?? s.phase));
check((await content(app.packs)) === JSON.stringify(OLD), "a bad file leaves the old map in use");
app = await boot(null);
check((await content(app.packs)) === JSON.stringify(OLD), "a bad file leaves the old map for the next start");

// Not enough room for both copies.
fresh();
phone.quota = used(phone.root) + 5;
app = await boot(v2);
s = app.packs.state;
check(s.phase === "ready" && s.problem?.phase === "space" && s.problem.need === 29, "too little room is reported with the need", JSON.stringify(s.problem ?? s.phase));
check((await content(app.packs)) === JSON.stringify(OLD) && stored().join() === installedNames, "too little room touches no file", stored().join());

// Room freed, then "Check again" in the same session.
phone.quota = 1e9;
await app.packs.load();
check(app.packs.state.phase === "ready" && !app.packs.state.problem && (await content(app.packs)) === JSON.stringify(OLD), "Check again fetches the update and keeps the open map");
app = await boot(v2);
check((await content(app.packs)) === JSON.stringify(NEW), "and the next start shows it");

// Storage fills up in the middle of a write.
fresh();
phone.failWrite = true;
app = await boot(v2);
s = app.packs.state;
check(s.phase === "ready" && s.problem?.phase === "space" && (await content(app.packs)) === JSON.stringify(OLD), "a full disk mid-copy keeps the old map", JSON.stringify(s.problem ?? s.phase));
phone.failWrite = false;
app = await boot(null);
check((await content(app.packs)) === JSON.stringify(OLD), "and it still opens next time");

// The record of what passed its check never got written (a full phone): the old map is checked
// again and stays in use.
fresh();
phone.root.get("packs").dir.get("marin").dir.delete("verified.json");
phone.quota = used(phone.root) + 5;
app = await boot(v2);
s = app.packs.state;
check(s.phase === "ready" && s.problem?.phase === "space" && (await content(app.packs)) === JSON.stringify(OLD), "an unrecorded old map is checked and kept", JSON.stringify(s.problem ?? s.phase));

say(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
