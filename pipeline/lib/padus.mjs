// PAD-US 4 (USGS Gap Analysis Project), public domain. Read from the USGS PAD-US Public Access
// feature service, which the USGS PAD-US web services page links (the ScienceBase downloads sit
// behind a bot challenge). Cite: U.S. Geological Survey (USGS) Gap Analysis Project (GAP), 2024,
// Protected Areas Database of the United States (PAD-US) 4, https://doi.org/10.5066/P96WBCHS
import { UA } from "./util.mjs";

export const PADUS_SERVICE = "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/PADUS_Public_Access/FeatureServer/0/query";

async function query(params) {
  const url = `${PADUS_SERVICE}?${new URLSearchParams({ f: "json", ...params })}`;
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`PAD-US query: HTTP ${res.status}`);
  const d = await res.json();
  if (d.error) throw new Error(`PAD-US query: ${JSON.stringify(d.error)}`);
  return d;
}

const quote = (s) => `'${s.replace(/'/g, "''")}'`;

// The bounding box of the named units' parts inside the region's box, or null when none match.
// The service joins every unit of one name into one multipart feature (there is a "Memorial Park"
// in many states), so only rings that reach into the box count.
export async function unitExtent(names, box) {
  const d = await query({
    where: `Unit_Nm IN (${names.map(quote).join(",")})`,
    geometry: box.join(","),
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    returnGeometry: "true",
    outFields: "Unit_Nm",
    outSR: "4326",
    geometryPrecision: "5",
    maxAllowableOffset: "0.001",
  });
  const [W, S, E, N] = box;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const found = new Set();
  for (const f of d.features ?? []) {
    for (const ring of f.geometry?.rings ?? []) {
      let rw = Infinity, rs = Infinity, re = -Infinity, rn = -Infinity;
      for (const [x, y] of ring) {
        rw = Math.min(rw, x); re = Math.max(re, x); rs = Math.min(rs, y); rn = Math.max(rn, y);
      }
      if (re < W || rw > E || rn < S || rs > N) continue;
      w = Math.min(w, rw); e = Math.max(e, re); s = Math.min(s, rs); n = Math.max(n, rn);
      found.add(f.attributes.Unit_Nm);
    }
  }
  if (!found.size) return null;
  return { box: [w, s, e, n].map((v) => +v.toFixed(5)), units: [...found].sort() };
}

// Every public-access PAD-US feature in a box, with its outline, from the USGS PAD-US Manager
// Name service (it carries the local manager's name). Cached for 30 days in `cacheFile`.
const MANAGERS = "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Manager_Name_PADUS/FeatureServer/0/query";
const FIELDS = "Unit_Nm,Loc_Nm,Mang_Name,Loc_Mang,Mang_Type,Category,Des_Tp,Pub_Access,State_Nm,GIS_Acres";

export async function fetchManagers(box, cacheFile) {
  const { existsSync, statSync } = await import("node:fs");
  const { readFile, writeFile, mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  if (existsSync(cacheFile) && (Date.now() - statSync(cacheFile).mtimeMs) / 86_400_000 < 30) return JSON.parse(await readFile(cacheFile, "utf8"));
  const features = [];
  for (let offset = 0; ; offset += 2000) {
    const params = {
      f: "json",
      where: "Pub_Access IN ('OA','RA','UK')",
      geometry: box.join(","),
      geometryType: "esriGeometryEnvelope",
      inSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      outFields: FIELDS,
      returnGeometry: "true",
      outSR: "4326",
      geometryPrecision: "5",
      maxAllowableOffset: "0.0003",
      orderByFields: "OBJECTID",
      resultOffset: String(offset),
      resultRecordCount: "2000",
    };
    const res = await fetch(`${MANAGERS}?${new URLSearchParams(params)}`, { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error(`PAD-US managers: HTTP ${res.status}`);
    const d = await res.json();
    if (d.error) throw new Error(`PAD-US managers: ${JSON.stringify(d.error)}`);
    for (const f of d.features ?? []) if (f.geometry?.rings?.length) features.push({ a: f.attributes, rings: f.geometry.rings });
    if (!d.exceededTransferLimit && (d.features?.length ?? 0) < 2000) break;
  }
  await mkdir(dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(features));
  return features;
}

// National forest (and other) proclamation boundaries, which hold the inholdings fee land leaves
// out; the last tier when nothing else holds a point. Cached for 30 days.
const PROCLAMATIONS = "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Proclamation_and_Other_Planning_Boundaries_PADUS/FeatureServer/0/query";
export async function fetchProclamations(box, cacheFile) {
  const { existsSync, statSync } = await import("node:fs");
  const { readFile, writeFile, mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  if (existsSync(cacheFile) && (Date.now() - statSync(cacheFile).mtimeMs) / 86_400_000 < 30) return JSON.parse(await readFile(cacheFile, "utf8"));
  const params = { f: "json", where: "Des_Tp = 'PROC'", geometry: box.join(","), geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects", outFields: FIELDS.replace(",Pub_Access", ""), returnGeometry: "true", outSR: "4326", geometryPrecision: "5", maxAllowableOffset: "0.001" };
  const res = await fetch(`${PROCLAMATIONS}?${new URLSearchParams(params)}`, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`PAD-US proclamations: HTTP ${res.status}`);
  const d = await res.json();
  if (d.error) throw new Error(`PAD-US proclamations: ${JSON.stringify(d.error)}`);
  const features = (d.features ?? []).filter((f) => f.geometry?.rings?.length).map((f) => ({ a: { ...f.attributes, Category: "Proclamation", Pub_Access: "UK" }, rings: f.geometry.rings }));
  await mkdir(dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(features));
  return features;
}

// The unit holding most of a walk (points every `stepM` metres), for a start no unit holds.
export function parkAlong(parkAt, pieces, stepM = 250) {
  const counts = new Map();
  for (const c of pieces) {
    let carry = 0;
    for (let i = 2; i < c.length; i += 2) {
      const dx = (c[i] - c[i - 2]) * 111320 * Math.cos((c[i + 1] * Math.PI) / 180);
      const dy = (c[i + 1] - c[i - 1]) * 110540;
      carry += Math.hypot(dx, dy);
      if (carry < stepM && i < c.length - 2) continue;
      carry = 0;
      const p = parkAt(c[i], c[i + 1]);
      if (p) {
        const k = `${p.name}|${p.agency}`;
        const e = counts.get(k) ?? { p, n: 0 };
        e.n++;
        counts.set(k, e);
      }
    }
  }
  let best = null;
  for (const e of counts.values()) if (!best || e.n > best.n) best = e;
  return best?.p ?? null;
}

// Agency names as people write them, from PAD-US manager codes and local manager names.
const FEDERAL = { NPS: "National Park Service", USFS: "USDA Forest Service", BLM: "Bureau of Land Management", FWS: "U.S. Fish and Wildlife Service", BOR: "Bureau of Reclamation", USACE: "U.S. Army Corps of Engineers", DOD: "Department of Defense" };
const STATE_PARKS = { CA: "California State Parks", NV: "Nevada State Parks", OR: "Oregon Parks and Recreation Department" };
const STATE_FW = { CA: "California Department of Fish and Wildlife", NV: "Nevada Department of Wildlife", OR: "Oregon Department of Fish and Wildlife" };
export function agencyOf(a) {
  if (FEDERAL[a.Mang_Name]) return FEDERAL[a.Mang_Name];
  if (a.Mang_Name === "SPR") return STATE_PARKS[a.State_Nm] ?? a.Loc_Mang ?? null;
  if (a.Mang_Name === "SFW") return STATE_FW[a.State_Nm] ?? a.Loc_Mang ?? null;
  const local = a.Loc_Mang && !/^(unk|unknown|other)/i.test(a.Loc_Mang) ? a.Loc_Mang : null;
  // PAD-US writes "Santa Clara County Parks and Recreation Dept., County of".
  return local ? local.replace(/,\s*(county|city|state|town) of$/i, "").replace(/\bDept\.(?=\s|$)/g, "Department").trim() : null;
}

// parkAt(lon, lat): the PAD-US unit holding a point, or null. Fee land beats designations and
// easements (a wilderness inside a national park is the park), then the smallest unit. Access
// does not rank: Muir Woods (reservations, so restricted access) sits inside open state park land.
export function parkIndex(features) {
  const CELL = 0.05;
  const cells = new Map();
  const items = features.map((f) => {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const ring of f.rings) for (const [x, y] of ring) {
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
    return { ...f, box: [w, s, e, n] };
  });
  // Indexed ring by ring, so a unit in many places (or many states) costs only its own cells.
  items.forEach((it, i) => {
    for (const ring of it.rings) {
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      for (const [x, y] of ring) {
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < s) s = y;
        if (y > n) n = y;
      }
      for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL); x++) for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++) {
        const k = `${x}/${y}`;
        if (!cells.has(k)) cells.set(k, new Set());
        cells.get(k).add(i);
      }
    }
  });
  const inRing = (x, y, ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const rank = (a) => [a.Category === "Fee" ? 0 : a.Category === "Designation" ? 1 : a.Category === "Proclamation" ? 3 : 2, 0, a.GIS_Acres ?? Infinity];
  return (lon, lat) => {
    let best = null;
    for (const i of cells.get(`${Math.floor(lon / CELL)}/${Math.floor(lat / CELL)}`) ?? []) {
      const it = items[i];
      const [w, s, e, n] = it.box;
      if (lon < w || lon > e || lat < s || lat > n) continue;
      let inside = false;
      for (const ring of it.rings) if (inRing(lon, lat, ring)) inside = !inside;
      if (!inside) continue;
      const r = rank(it.a);
      if (!best || r[0] < best.r[0] || (r[0] === best.r[0] && (r[1] < best.r[1] || (r[1] === best.r[1] && r[2] < best.r[2])))) best = { r, a: it.a };
    }
    if (!best) return null;
    const a = best.a;
    return { name: a.Unit_Nm, agency: agencyOf(a), category: a.Category, access: a.Pub_Access, state: a.State_Nm };
  };
}
