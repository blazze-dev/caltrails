// Elevation lookups on a Mapterhorn terrain pack: 512 px WebP tiles, Terrarium encoding,
// metres = (R * 256 + G + B / 256) - 32768 (HANDOFF section 5). WebP is decoded by dwebp.
import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { PMTiles } from "pmtiles";

class LocalFile {
  constructor(path) {
    this.path = path;
    this.handle = null;
  }
  getKey() {
    return this.path;
  }
  async getBytes(offset, length) {
    this.handle ??= await open(this.path, "r");
    const buf = Buffer.alloc(length);
    const { bytesRead } = await this.handle.read(buf, 0, length, offset);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) };
  }
  async close() {
    await this.handle?.close();
  }
}

function decodeWebp(bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn("dwebp", ["-quiet", "-ppm", "-o", "-", "--", "-"], { stdio: ["pipe", "pipe", "ignore"] });
    const chunks = [];
    child.stdout.on("data", (d) => chunks.push(d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`dwebp exited with ${code}`))));
    child.stdin.end(Buffer.from(bytes));
  });
}

// PPM (P6) to a Float32Array of metres, row by row.
function ppmToElevation(ppm) {
  let pos = 0;
  const token = () => {
    while (ppm[pos] === 0x20 || ppm[pos] === 0x0a || ppm[pos] === 0x0d || ppm[pos] === 0x09) pos++;
    const start = pos;
    while (ppm[pos] !== 0x20 && ppm[pos] !== 0x0a && ppm[pos] !== 0x0d && ppm[pos] !== 0x09) pos++;
    return ppm.toString("ascii", start, pos);
  };
  if (token() !== "P6") throw new Error("dwebp did not return a PPM");
  const width = Number(token());
  const height = Number(token());
  token(); // max value, 255
  pos++; // one whitespace byte before the samples
  const out = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = pos + 3 * i;
    out[i] = ppm[p] * 256 + ppm[p + 1] + ppm[p + 2] / 256 - 32768;
  }
  return { width, height, data: out };
}

export class Terrain {
  constructor(path, zoom = 12) {
    this.file = new LocalFile(path);
    this.archive = new PMTiles(this.file);
    this.zoom = zoom;
    this.tiles = new Map(); // "x/y" -> { width, data } or null
  }

  async loadTile(x, y) {
    const key = `${x}/${y}`;
    if (this.tiles.has(key)) return this.tiles.get(key);
    const res = await this.archive.getZxy(this.zoom, x, y);
    const tile = res?.data?.byteLength ? ppmToElevation(await decodeWebp(res.data)) : null;
    this.tiles.set(key, tile);
    return tile;
  }

  // Fractional tile coordinates of a point at this zoom.
  project(lon, lat) {
    const n = 2 ** this.zoom;
    const r = (lat * Math.PI) / 180;
    return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
  }

  // Bilinear sample inside one tile; pixel centres sit at +0.5. Null where there is no tile.
  sampleLoaded(lon, lat) {
    const [fx, fy] = this.project(lon, lat);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const tile = this.tiles.get(`${tx}/${ty}`);
    if (!tile) return null;
    const w = tile.width;
    const px = Math.min(Math.max((fx - tx) * w - 0.5, 0), w - 1);
    const py = Math.min(Math.max((fy - ty) * w - 0.5, 0), w - 1);
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(x0 + 1, w - 1);
    const y1 = Math.min(y0 + 1, w - 1);
    const dx = px - x0;
    const dy = py - y0;
    const d = tile.data;
    const top = d[y0 * w + x0] * (1 - dx) + d[y0 * w + x1] * dx;
    const bottom = d[y1 * w + x0] * (1 - dx) + d[y1 * w + x1] * dx;
    return top * (1 - dy) + bottom * dy;
  }

  tileOf(lon, lat) {
    const [fx, fy] = this.project(lon, lat);
    return `${Math.floor(fx)}/${Math.floor(fy)}`;
  }

  // Decode a set of "x/y" tile keys, `parallel` dwebp processes at a time.
  async loadAll(keys, parallel = 12) {
    const list = [...keys];
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const [x, y] = list[next++].split("/").map(Number);
        await this.loadTile(x, y);
      }
    };
    await Promise.all(Array.from({ length: parallel }, worker));
  }

  drop(keys) {
    for (const k of keys) this.tiles.delete(k);
  }

  async close() {
    await this.file.close();
  }
}
