// Small helpers shared by the pipeline scripts: run a command, download with resume, hash a file.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, renameSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const UA = "caltrails-pipeline/1.0";

export const log = (...args) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);

export const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

export function seconds(t0) {
  return `${((performance.now() - t0) / 1000).toFixed(1)} s`;
}

// Run a command. Output is streamed to this process unless `capture` is set, in which case
// stdout and stderr are returned as one string. Rejects on a non-zero exit.
export function run(cmd, args, { capture = false, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
      env: env ? { ...process.env, ...env } : process.env,
      cwd,
    });
    let out = "";
    if (capture) {
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
    }
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} ${args.join(" ")} exited with ${code}${capture ? `\n${out.slice(-4000)}` : ""}`));
    });
  });
}

export async function hashFile(path, algorithm = "sha256") {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

// Download `url` to `dest`, resuming a `.part` file left by an interrupted run.
export async function download(url, dest) {
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const have = existsSync(part) ? statSync(part).size : 0;
  const headers = { "User-Agent": UA };
  if (have > 0) headers.Range = `bytes=${have}-`;
  const res = await fetch(url, { headers, redirect: "follow" });
  if (res.status === 416 && have > 0) {
    renameSync(part, dest);
    return;
  }
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  const resumed = res.status === 206;
  const total = Number(res.headers.get("content-length") || 0) + (resumed ? have : 0);
  log(`download ${url}${resumed ? ` (resuming at ${mb(have)})` : ""}${total ? `, ${mb(total)}` : ""}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part, { flags: resumed ? "a" : "w" }));
  renameSync(part, dest);
}

export async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  return res.text();
}

export function ageDays(path) {
  return existsSync(path) ? (Date.now() - statSync(path).mtimeMs) / 86_400_000 : Infinity;
}
