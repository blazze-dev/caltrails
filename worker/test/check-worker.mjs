#!/usr/bin/env node
// Node checks for the Worker against a recording R2 bucket, for what local R2 cannot show: the
// order of deletes inside DELETE, and the answer when R2 throws midway. The Worker is bundled
// with the esbuild that wrangler ships, then called with a fake env.
//
//   node apps/caltrails/worker/test/check-worker.mjs
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("..", import.meta.url));
const esbuild = await import(join(WORKER, "node_modules/esbuild/lib/main.js"));
const out = await esbuild.build({ entryPoints: [join(WORKER, "src/index.ts")], bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false, logLevel: "silent" });
// workerd has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
const worker = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`)).default;

let failed = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};

const ID = "ab".repeat(16);
const SECRET = "s".repeat(40);

/** An R2 bucket in memory that records every delete and can fail on cue. Cursors are key based, as R2's are. */
class Bucket {
  constructor(keys, { failList = 0, failPut = false } = {}) {
    this.keys = new Set(keys);
    this.deletes = [];
    this.lists = 0;
    this.failList = failList;
    this.failPut = failPut;
  }
  async list({ prefix, cursor, limit = 1000 }) {
    this.lists++;
    if (this.lists === this.failList) throw new Error("R2 list failed");
    const all = [...this.keys].filter((k) => k.startsWith(prefix) && (!cursor || k > cursor)).sort();
    const page = all.slice(0, Math.min(limit, 1000));
    return { objects: page.map((key) => ({ key })), truncated: all.length > page.length, cursor: page[page.length - 1] };
  }
  async delete(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    this.deletes.push(list);
    for (const k of list) this.keys.delete(k);
  }
  async head(key) {
    return this.keys.has(key) ? { key } : null;
  }
  async get(key) {
    if (!this.keys.has(key)) return null;
    return { key, size: 1, httpEtag: '"e"', body: "x", writeHttpMetadata() {}, json: async () => ({}) };
  }
  async put(key) {
    if (this.failPut) throw new Error("R2 put failed");
    this.keys.add(key);
    return { key };
  }
}

const env = (bucket) => ({ RECAPS: bucket, SHARE_SECRET: SECRET, ASSETS: { fetch: async () => new Response("<!doctype html><title>Hike recap</title>", { headers: { "Content-Type": "text/html" } }) } });
const call = (bucket, method, path, headers = {}) => worker.fetch(new Request(`https://recap.test${path}`, { method, headers: { Authorization: `Bearer ${SECRET}`, ...headers } }), env(bucket));

const tiles = [];
for (let x = 2600; tiles.length < 2500; x++) for (let y = 6300; y < 6350 && tiles.length < 2500; y++) tiles.push(`r/${ID}/base/14/${x}/${y}.mvt`);
const done = `r/${ID}/done`;

// DELETE removes `done` before anything else, then pages through the rest (review finding 3).
{
  const b = new Bucket([...tiles, `r/${ID}/hike.json`, done]);
  const res = await call(b, "DELETE", `/api/r/${ID}`);
  const first = b.deletes[0];
  check(res.status === 200 && first.length === 1 && first[0] === done, "DELETE removes done first", `first delete ${JSON.stringify(first.slice(0, 2))}, ${b.deletes.length} delete calls`);
  check(b.keys.size === 0, "DELETE pages through 2,502 objects and leaves nothing", `${b.keys.size} left after ${b.lists} list pages`);
}

// R2 failing on the second list page: done is already gone, so nothing serves; the phone reads a
// 500 with CORS headers, not a bare network error (findings 3 and 4).
{
  const b = new Bucket([...tiles, done], { failList: 2 });
  const res = await call(b, "DELETE", `/api/r/${ID}`);
  const tileRes = await worker.fetch(new Request(`https://recap.test/r/${ID}/base/14/2649/6349.mvt`), env(b));
  check(res.status === 500 && res.headers.get("access-control-allow-origin") === "*", "an R2 failure inside DELETE answers 500 with CORS", `${res.status} ${res.headers.get("access-control-allow-origin")}`);
  check(!b.keys.has(done) && b.keys.size > 0 && tileRes.status === 404, "a DELETE cut short has already stopped the recap serving", `${b.keys.size} objects left, a remaining tile answers ${tileRes.status}`);
}

// R2 failing on a PUT: 500 with CORS and noindex, never Cloudflare's error page (finding 4).
{
  const b = new Bucket([], { failPut: true });
  const res = await worker.fetch(new Request(`https://recap.test/api/r/${ID}/hike.json`, { method: "PUT", headers: { Authorization: `Bearer ${SECRET}`, "Content-Length": "2" }, body: "{}" }), env(b));
  check(res.status === 500 && res.headers.get("access-control-allow-origin") === "*" && /noindex/.test(res.headers.get("x-robots-tag") ?? ""), "an R2 failure on PUT answers 500 with CORS and noindex", `${res.status}`);
}

// No bucket call at all without the right bearer.
{
  const b = new Bucket([...tiles.slice(0, 5), done]);
  const res = await worker.fetch(new Request(`https://recap.test/api/r/${ID}`, { method: "DELETE", headers: { Authorization: `Bearer ${SECRET}x` } }), env(b));
  check(res.status === 401 && b.deletes.length === 0 && b.lists === 0, "a wrong bearer touches nothing", `${res.status}`);
}

console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
