// Minimal Mapbox Vector Tile reader for pipeline checks: layers, features, tags and geometry in
// tile coordinates. Spec: https://github.com/mapbox/vector-tile-spec/tree/master/2.1
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";

class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }
  varint() {
    let result = 0;
    let shift = 0;
    let b;
    do {
      b = this.buf[this.pos++];
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return result;
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos += this.varint();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`wire type ${wire}`);
  }
  bytes() {
    const len = this.varint();
    const r = new Reader(this.buf, this.pos, this.pos + len);
    this.pos += len;
    return r;
  }
  string() {
    const len = this.varint();
    const s = this.buf.toString("utf8", this.pos, this.pos + len);
    this.pos += len;
    return s;
  }
  packed() {
    const r = this.bytes();
    const out = [];
    while (r.pos < r.end) out.push(r.varint());
    return out;
  }
}

const zigzag = (n) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

function readValue(r) {
  let v = null;
  while (r.pos < r.end) {
    const key = r.varint();
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (field === 1) v = r.string();
    else if (field === 2) { v = r.buf.readFloatLE(r.pos); r.pos += 4; }
    else if (field === 3) { v = r.buf.readDoubleLE(r.pos); r.pos += 8; }
    else if (field === 4 || field === 5) v = r.varint();
    else if (field === 6) v = zigzag(r.varint());
    else if (field === 7) v = r.varint() === 1;
    else r.skip(wire);
  }
  return v;
}

// Geometry commands to arrays of [x, y] rings or lines.
function decodeGeometry(cmds) {
  const parts = [];
  let x = 0;
  let y = 0;
  let current = null;
  for (let i = 0; i < cmds.length; ) {
    const cmd = cmds[i] & 7;
    const count = cmds[i] >> 3;
    i++;
    if (cmd === 7) {
      if (current?.length) current.push(current[0]);
      continue;
    }
    for (let k = 0; k < count; k++) {
      x += zigzag(cmds[i++]);
      y += zigzag(cmds[i++]);
      if (cmd === 1) {
        current = [[x, y]];
        parts.push(current);
      } else current.push([x, y]);
    }
  }
  return parts;
}

export function decodeTile(buf) {
  const tile = new Reader(buf);
  const layers = {};
  while (tile.pos < tile.end) {
    const key = tile.varint();
    if (key >> 3 !== 3) { tile.skip(key & 7); continue; }
    const lr = tile.bytes();
    const layer = { name: "", extent: 4096, keys: [], values: [], raw: [] };
    while (lr.pos < lr.end) {
      const k = lr.varint();
      const field = k >> 3;
      if (field === 1) layer.name = lr.string();
      else if (field === 2) layer.raw.push(lr.bytes());
      else if (field === 3) layer.keys.push(lr.string());
      else if (field === 4) layer.values.push(readValue(lr.bytes()));
      else if (field === 5) layer.extent = lr.varint();
      else lr.skip(k & 7);
    }
    layer.features = layer.raw.map((fr) => {
      const f = { id: null, type: 0, props: {}, geometry: [] };
      while (fr.pos < fr.end) {
        const k = fr.varint();
        const field = k >> 3;
        if (field === 1) f.id = fr.varint();
        else if (field === 2) {
          const tags = fr.packed();
          for (let i = 0; i < tags.length; i += 2) f.props[layer.keys[tags[i]]] = layer.values[tags[i + 1]];
        } else if (field === 3) f.type = fr.varint();
        else if (field === 4) f.geometry = decodeGeometry(fr.packed());
        else fr.skip(k & 7);
      }
      return f;
    });
    delete layer.raw;
    layers[layer.name] = layer;
  }
  return layers;
}

// One tile from a local PMTiles archive through the pmtiles CLI, decompressed and decoded.
export function readTile(archive, z, x, y) {
  let buf;
  try {
    buf = execFileSync("pmtiles", ["tile", archive, String(z), String(x), String(y)], { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null; // no tile at this address
  }
  if (!buf.length) return null;
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  return decodeTile(buf);
}

export function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return [Math.floor(x), Math.floor(y)];
}
