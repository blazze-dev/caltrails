// Pack loader (job 2.8). Copies every file a region's manifest lists from the app's packs folder
// into browser file storage (OPFS) once, checks each one's SHA-256 against the manifest, and
// hands out File objects the map reads with PMTiles FileSource. Capacitor's file server cannot
// answer range requests (job 0.3), so nothing is read from the packs folder after the copy.
//
// OPFS layout: packs/<region id>/<file name>, plus manifest.json (the copy that was verified) and
// verified.json (name -> sha256, size and lastModified of the OPFS file that passed the check).
// A cold start reads only those two small files and the sizes, so it costs no hashing.
import { Capacitor } from "@capacitor/core";

export type PackFile = { kind: string; name: string; bytes: number; sha256: string };
export type Manifest = { id: string; name: string; box: number[]; built: string; files: PackFile[] };
export type FileStatus = "waiting" | "copying" | "checking" | "ready" | "failed";
export type FileProgress = PackFile & { done: number; status: FileStatus };
export type Usage = { usage: number; quota: number };

export type PackState =
  | { phase: "checking" }
  | { phase: "copying"; manifest: Manifest; files: FileProgress[]; done: number; total: number }
  | { phase: "ready"; manifest: Manifest; files: FileProgress[]; usage: Usage | null; copiedBytes: number; ms: number }
  | { phase: "missing" }
  | { phase: "space"; manifest: Manifest | null; need: number; free: number | null }
  | { phase: "failed"; manifest: Manifest | null; file: PackFile | null; reason: "checksum" | "read" | "storage"; message: string };

/** The browser's way of saying storage is full. */
const isQuota = (err: unknown) => (err instanceof DOMException && err.name === "QuotaExceededError") || /quota/i.test(String(err));
const freeSpace = async () => {
  const e = await navigator.storage.estimate().catch(() => null);
  return e?.quota ? e.quota - (e.usage ?? 0) : null;
};

type Verified = Record<string, { sha256: string; bytes: number; lastModified: number }>;

// The folder MainActivity has Android create with getExternalFilesDir("packs").
const NATIVE_PACKS = "file:///storage/emulated/0/Android/data/com.reductivist.switchback/files/packs/";
const BATCH = 4 << 20;

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);

/** Where the source files are: the packs folder on the phone, or ./packs/ (or ?packs=) in a browser. */
function sourceBase(): string {
  if (Capacitor.isNativePlatform()) return Capacitor.convertFileSrc(NATIVE_PACKS);
  const param = new URLSearchParams(location.search).get("packs");
  return new URL(param ?? "packs/", document.baseURI).href.replace(/\/?$/, "/");
}

async function readJson<T>(read: () => Promise<Response | File>): Promise<T | null> {
  try {
    const res = await read();
    if (res instanceof Response && !res.ok) return null;
    return JSON.parse(await res.text()) as T;
  } catch {
    return null;
  }
}

async function writeJson(dir: FileSystemDirectoryHandle, name: string, value: unknown) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(JSON.stringify(value));
  await w.close();
}

/** Directory entries; TS 5.9's DOM lib types the async iterator only in DOM.AsyncIterable. */
function entries(dir: FileSystemDirectoryHandle): AsyncIterable<[string, FileSystemHandle]> {
  return (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
}

async function fileIn(dir: FileSystemDirectoryHandle, name: string): Promise<File | null> {
  try {
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

function validManifest(m: Manifest | null): m is Manifest {
  return Boolean(m && typeof m.id === "string" && Array.isArray(m.files) && m.files.every((f) => f.name && f.sha256 && f.bytes >= 0));
}

class Hasher {
  private worker = new Worker(new URL("./hash-worker.ts", import.meta.url), { type: "module" });
  private next = 1;
  private waiting = new Map<number, { resolve: (hex: string) => void; reject: (e: Error) => void; progress?: (n: number) => void }>();
  private acked = new Map<number, number>();
  private wake: (() => void) | null = null;

  constructor() {
    this.worker.onmessage = (e: MessageEvent<{ type: string; id: number; sha256?: string; bytes?: number; error?: string }>) => {
      if (e.data.type === "ack") {
        this.acked.set(e.data.id, (this.acked.get(e.data.id) ?? 0) + 1);
        this.wake?.();
        return;
      }
      const job = this.waiting.get(e.data.id);
      if (!job) return;
      if (e.data.type === "progress") job.progress?.(e.data.bytes ?? 0);
      else {
        this.waiting.delete(e.data.id);
        if (e.data.type === "digest") job.resolve(e.data.sha256 ?? "");
        else job.reject(new Error(e.data.error ?? "hash failed"));
      }
    };
  }

  stream() {
    const id = this.next++;
    this.worker.postMessage({ type: "begin", id });
    let sent = 0;
    return {
      // Waits while more than 8 chunks (32 MB) are queued, so a fast disk never piles up memory.
      push: async (chunk: Uint8Array<ArrayBuffer>) => {
        this.worker.postMessage({ type: "chunk", id, buf: chunk.buffer }, [chunk.buffer]);
        sent++;
        while (sent - (this.acked.get(id) ?? 0) > 8) await new Promise<void>((r) => (this.wake = r));
      },
      end: () =>
        new Promise<string>((resolve, reject) => {
          this.waiting.set(id, { resolve, reject });
          this.worker.postMessage({ type: "end", id });
        }),
    };
  }

  file(path: string[], progress: (n: number) => void) {
    const id = this.next++;
    return new Promise<string>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, progress });
      this.worker.postMessage({ type: "file", id, path });
    });
  }

  close() {
    this.worker.terminate();
  }
}

export class Packs {
  state: PackState = { phase: "checking" };
  private files = new Map<string, File>();
  private listeners = new Set<(s: PackState) => void>();
  private running: Promise<void> | null = null;
  private readyWaiters: Array<() => void> = [];

  subscribe(fn: (s: PackState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  /** The OPFS copy of the manifest file of this kind ("base", "trails", "terrain", ...). */
  file(kind: string): File | null {
    if (this.state.phase !== "ready") return null;
    const entry = this.state.manifest.files.find((f) => f.kind === kind);
    return entry ? this.files.get(entry.name) ?? null : null;
  }

  ready(): Promise<void> {
    if (this.state.phase === "ready") return Promise.resolve();
    return new Promise((resolve) => this.readyWaiters.push(resolve));
  }

  load(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  private set(state: PackState) {
    this.state = state;
    for (const fn of this.listeners) fn(state);
    if (state.phase === "ready") for (const resolve of this.readyWaiters.splice(0)) resolve();
  }

  private lastManifest: Manifest | null = null;
  private remaining = 0;

  /** Never leaves the screen on "checking" or "copying": any error becomes a state with a way out. */
  private async run() {
    try {
      await this.runInner();
    } catch (err) {
      if (isQuota(err)) {
        const need = this.remaining || (this.lastManifest?.files.reduce((n, f) => n + f.bytes, 0) ?? 0);
        log("PACKS", { phase: "space", need, error: String(err) });
        this.set({ phase: "space", manifest: this.lastManifest, need, free: await freeSpace() });
      } else {
        log("PACKS", { phase: "failed", reason: "storage", error: String(err) });
        this.set({ phase: "failed", manifest: this.lastManifest, file: null, reason: "storage", message: String(err) });
      }
    }
  }

  private async runInner() {
    const t0 = performance.now();
    this.set({ phase: "checking" });
    const base = sourceBase();
    // Read the source manifest before anything writes, so a full phone still knows what it needs.
    const source = await readJson<Manifest>(() => fetch(`${base}manifest.json`, { cache: "no-store" }));
    this.lastManifest = validManifest(source) ? source : null;
    const root = await navigator.storage.getDirectory();
    const packsDir = await root.getDirectoryHandle("packs", { create: true });
    let manifest: Manifest | null = validManifest(source) ? source : null;
    let dir: FileSystemDirectoryHandle | null = null;
    if (!manifest) {
      // No source folder (deleted after a copy, or never pushed): use a verified copy if one exists.
      for await (const [name, handle] of entries(packsDir)) {
        if (handle.kind !== "directory") continue;
        const sub = handle as FileSystemDirectoryHandle;
        const copy = await readJson<Manifest>(async () => (await fileIn(sub, "manifest.json")) ?? new Response(null, { status: 404 }));
        if (validManifest(copy)) {
          manifest = copy;
          dir = sub;
          log("PACKS_SOURCE", { source: "opfs", region: name });
          break;
        }
      }
      if (!manifest) {
        log("PACKS", { phase: "missing", base });
        this.set({ phase: "missing" });
        return;
      }
    }
    dir ??= await packsDir.getDirectoryHandle(manifest.id, { create: true });
    const verified = (await readJson<Verified>(async () => (await fileIn(dir!, "verified.json")) ?? new Response(null, { status: 404 }))) ?? {};

    const progress: FileProgress[] = manifest.files.map((f) => ({ ...f, done: 0, status: "waiting" }));
    const todo: FileProgress[] = [];
    const recheck: FileProgress[] = [];
    let replaced = 0;
    for (const f of progress) {
      const have = await fileIn(dir, f.name);
      const record = verified[f.name];
      if (have && have.size === f.bytes && record && record.sha256 === f.sha256 && record.lastModified === have.lastModified) {
        f.status = "ready";
        f.done = f.bytes;
        this.files.set(f.name, have);
      } else if (have && have.size === f.bytes) {
        recheck.push(f);
      } else {
        if (have) replaced += have.size;
        todo.push(f);
      }
    }

    this.lastManifest = manifest;
    // A file whose recheck fails moves to the copy list; it counts once in the progress.
    const active = new Set([...todo, ...recheck]);
    const total = [...active].reduce((n, f) => n + f.bytes, 0);
    const emit = () => this.set({ phase: "copying", manifest: manifest!, files: progress, done: [...active].reduce((n, f) => n + f.done, 0), total });

    if (todo.length || recheck.length) {
      const need = todo.reduce((n, f) => n + f.bytes, 0);
      const estimate = await navigator.storage.estimate().catch(() => null);
      if (estimate?.quota) {
        const free = estimate.quota - (estimate.usage ?? 0) + replaced;
        if (free < need) {
          log("PACKS", { phase: "space", need, free });
          this.set({ phase: "space", manifest, need, free });
          return;
        }
      }
      if (!source && todo.length) {
        // The source folder is gone and the OPFS copy is incomplete: nothing to copy from.
        this.set({ phase: "missing" });
        return;
      }
      const hasher = new Hasher();
      try {
        emit();
        for (const f of recheck) {
          f.status = "checking";
          emit();
          const sha = await hasher.file(["packs", manifest.id, f.name], (n) => {
            f.done = n;
            emit();
          });
          if (sha === f.sha256) {
            const have = (await fileIn(dir, f.name))!;
            verified[f.name] = { sha256: sha, bytes: have.size, lastModified: have.lastModified };
            this.files.set(f.name, have);
            f.status = "ready";
          } else {
            f.done = 0;
            todo.push(f);
          }
          emit();
        }
        for (const [k, f] of todo.entries()) {
          this.remaining = todo.slice(k).reduce((n, x) => n + x.bytes, 0);
          // Room for this file, counted after its old copy is gone, before a byte is written.
          await dir.removeEntry(f.name).catch(() => {});
          const free = await freeSpace();
          if (free !== null && free < f.bytes) {
            log("PACKS", { phase: "space", file: f.name, need: this.remaining, free });
            this.set({ phase: "space", manifest, need: this.remaining, free });
            return;
          }
          // A read that ends short or breaks is tried twice more; full storage and a bad checksum are not.
          let ok = false;
          for (let attempt = 0; attempt < 3 && !ok; attempt++) {
            ok = await this.copy(base, dir, f, hasher, emit, manifest, attempt < 2);
            if (!ok && (this.state.phase === "space" || (this.state.phase === "failed" && this.state.reason === "checksum"))) break;
          }
          if (!ok) return;
          const have = (await fileIn(dir, f.name))!;
          verified[f.name] = { sha256: f.sha256, bytes: have.size, lastModified: have.lastModified };
          this.files.set(f.name, have);
          await this.keep(dir, "verified.json", verified);
        }
        await this.keep(dir, "verified.json", verified);
      } finally {
        hasher.close();
      }
    }

    // The manifest copy is written only when it changed, so a full phone with verified packs still opens.
    const kept = await readJson<Manifest>(async () => (await fileIn(dir!, "manifest.json")) ?? new Response(null, { status: 404 }));
    if (JSON.stringify(kept) !== JSON.stringify(manifest)) await this.keep(dir, "manifest.json", manifest);
    await this.tidy(root, packsDir, dir, manifest);
    const estimate = await navigator.storage.estimate().catch(() => null);
    const usage = estimate ? { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 } : null;
    const ms = Math.round(performance.now() - t0);
    log("PACKS", { phase: "ready", region: manifest.id, copiedBytes: total, ms, usage, files: manifest.files.length });
    this.set({ phase: "ready", manifest, files: progress, usage, copiedBytes: total, ms });
  }

  /**
   * Small bookkeeping files: a failed write is logged, not fatal. The packs this session verified
   * stay usable; without verified.json a later start hashes them again.
   */
  private async keep(dir: FileSystemDirectoryHandle, name: string, value: unknown) {
    try {
      await writeJson(dir, name, value);
    } catch (err) {
      log("PACKS_KEEP_FAILED", { name, error: String(err) });
    }
  }

  /** One file from the packs folder into OPFS, hashed on the way; false when it failed. */
  private async copy(
    base: string,
    dir: FileSystemDirectoryHandle,
    f: FileProgress,
    hasher: Hasher,
    emit: () => void,
    manifest: Manifest,
    retryReads = false,
  ): Promise<boolean> {
    const fail = async (reason: "checksum" | "read", message: string) => {
      await dir.removeEntry(f.name).catch(() => {});
      if (reason === "read" && retryReads) {
        log("PACK_RETRY", { file: f.name, message });
        return false;
      }
      f.status = "failed";
      log("PACKS", { phase: "failed", file: f.name, reason, message });
      this.set({ phase: "failed", manifest, file: f, reason, message });
      return false;
    };
    const t = performance.now();
    f.status = "copying";
    f.done = 0;
    emit();
    let writable: FileSystemWritableFileStream | null = null;
    try {
      await dir.removeEntry(f.name).catch(() => {});
      const res = await fetch(base + encodeURIComponent(f.name), { cache: "no-store" });
      if (!res.ok || !res.body) return fail("read", `status ${res.status}`);
      writable = await (await dir.getFileHandle(f.name, { create: true })).createWritable();
      const hash = hasher.stream();
      const reader = res.body.getReader();
      let buf = new Uint8Array(BATCH);
      let fill = 0;
      let lastEmit = 0;
      const flush = async (last: boolean) => {
        const out = last ? buf.slice(0, fill) : buf;
        const n = out.byteLength; // push() transfers the buffer to the hasher, which empties it here
        await writable!.write(out);
        await hash.push(out);
        f.done += n;
        fill = 0;
        if (!last) buf = new Uint8Array(BATCH);
        const now = performance.now();
        if (last || now - lastEmit > 250) {
          lastEmit = now;
          emit();
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let at = 0;
        while (at < value.length) {
          const take = Math.min(BATCH - fill, value.length - at);
          buf.set(value.subarray(at, at + take), fill);
          fill += take;
          at += take;
          if (fill === BATCH) await flush(false);
        }
      }
      await flush(true);
      await writable.close();
      writable = null;
      f.status = "checking";
      emit();
      const sha = await hash.end();
      if (f.done !== f.bytes) return fail("read", `copied ${f.done} of ${f.bytes} bytes`);
      if (sha !== f.sha256) return fail("checksum", `sha256 ${sha.slice(0, 12)}, expected ${f.sha256.slice(0, 12)}`);
      f.status = "ready";
      emit();
      log("PACK_COPY", { file: f.name, bytes: f.bytes, ms: Math.round(performance.now() - t) });
      return true;
    } catch (err) {
      await writable?.abort().catch(() => {});
      if (isQuota(err)) {
        // Full storage is never a read error and is never retried: say so, with what is needed.
        await dir.removeEntry(f.name).catch(() => {});
        f.status = "failed";
        log("PACKS", { phase: "space", file: f.name, need: this.remaining, error: String(err) });
        this.set({ phase: "space", manifest, need: this.remaining || f.bytes, free: await freeSpace() });
        return false;
      }
      return fail("read", String(err));
    }
  }

  /** Removes files the manifest no longer lists, and day one's single basemap copy at the OPFS root. */
  private async tidy(root: FileSystemDirectoryHandle, packsDir: FileSystemDirectoryHandle, dir: FileSystemDirectoryHandle, manifest: Manifest) {
    const keep = new Set([...manifest.files.map((f) => f.name), "manifest.json", "verified.json"]);
    const drop: string[] = [];
    for await (const [name] of entries(dir)) if (!keep.has(name)) drop.push(name);
    for (const name of drop) await dir.removeEntry(name, { recursive: true }).catch(() => {});
    for await (const [name, handle] of entries(root)) {
      if (handle.kind === "file" && name.endsWith(".pmtiles")) {
        await root.removeEntry(name).catch(() => {});
        drop.push(`/${name}`);
      }
    }
    void packsDir;
    if (drop.length) log("PACKS_TIDY", { removed: drop });
  }
}

export const packs = new Packs();
