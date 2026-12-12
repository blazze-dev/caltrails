// Hashes pack files off the main thread. Two ways in:
//   stream: "begin", then "chunk" messages in order (each acknowledged, so the sender can wait
//           when hashing falls behind copying), then "end", answered with the digest;
//   file:   hash a file already in OPFS by its path, with progress messages on the way.
import { Sha256 } from "./sha256";

type In =
  | { type: "begin"; id: number }
  | { type: "chunk"; id: number; buf: ArrayBuffer }
  | { type: "end"; id: number }
  | { type: "file"; id: number; path: string[] };

const running = new Map<number, Sha256>();
const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);

async function opfsFile(path: string[]): Promise<File> {
  let dir = await navigator.storage.getDirectory();
  for (const part of path.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return (await dir.getFileHandle(path[path.length - 1])).getFile();
}

self.onmessage = async (event: MessageEvent<In>) => {
  const msg = event.data;
  try {
    if (msg.type === "begin") running.set(msg.id, new Sha256());
    else if (msg.type === "chunk") {
      running.get(msg.id)?.update(new Uint8Array(msg.buf));
      post({ type: "ack", id: msg.id });
    } else if (msg.type === "end") {
      const hash = running.get(msg.id);
      running.delete(msg.id);
      post({ type: "digest", id: msg.id, sha256: hash?.digestHex() ?? "" });
    } else if (msg.type === "file") {
      const file = await opfsFile(msg.path);
      const hash = new Sha256();
      const step = 8 << 20;
      for (let at = 0; at < file.size; at += step) {
        hash.update(new Uint8Array(await file.slice(at, at + step).arrayBuffer()));
        post({ type: "progress", id: msg.id, bytes: Math.min(at + step, file.size) });
      }
      post({ type: "digest", id: msg.id, sha256: hash.digestHex() });
    }
  } catch (err) {
    post({ type: "error", id: msg.id, error: String(err) });
  }
};
