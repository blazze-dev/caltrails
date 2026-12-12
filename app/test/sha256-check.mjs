// Checks app/src/packs/sha256.ts against Node's crypto on random data, cut into random chunks,
// and measures its speed. node app/test/sha256-check.mjs
import { createHash, randomBytes } from "node:crypto";
import { Sha256 } from "../src/packs/sha256.ts";

let checked = 0;
for (const size of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 65536, 1_000_003]) {
  for (let trial = 0; trial < 4; trial++) {
    const data = randomBytes(size);
    const h = new Sha256();
    for (let i = 0; i < size; ) {
      const n = Math.max(1, Math.floor(Math.random() * 5000));
      h.update(data.subarray(i, i + n));
      i += n;
    }
    const want = createHash("sha256").update(data).digest("hex");
    const got = h.digestHex();
    if (got !== want) throw new Error(`size ${size}: ${got} != ${want}`);
    checked++;
  }
}
const big = randomBytes(256 * 1024 * 1024);
const t = performance.now();
const h = new Sha256();
for (let i = 0; i < big.length; i += 4 << 20) h.update(big.subarray(i, i + (4 << 20)));
const ok = h.digestHex() === createHash("sha256").update(big).digest("hex");
const s = (performance.now() - t) / 1000;
console.log(`sha256: ${checked} random cases match node:crypto; 256 MB in ${s.toFixed(2)} s (${(256 / s).toFixed(0)} MB/s), match ${ok}`);
