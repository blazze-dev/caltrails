// GPX 1.1 text made on the page, byte for byte the same as the plugin's writer
// (native/switchback-recorder/.../TrackFormats.kt writeGpx). Export GPX was cut on 2026-12-09, so
// nothing in the app writes GPX now; these stay for the format tests and the importer's fixtures.
//
// Coordinates go out to 7 decimals (about 1 cm), heights to 0.1 m, times as UTC ISO 8601. A track
// carries each fix's accuracy as <extensions><sb:acc> (namespace urn:switchback:gpx:1), so a
// recording exported and imported again counts the same fixes under the 30 m rule and measures
// the same distance (the 19.9 km against 14.8 km seen on 2026-11-29 came from GPX without it).

/** A route point: [lon, lat] or [lon, lat, metres], GeoJSON order. */
export type RouteCoord = readonly [number, number] | readonly [number, number, number];

/** A track point: epoch ms time, position, and height and accuracy (metres) when known. */
export type TrackPoint = { t: number; lat: number; lon: number; alt?: number | null; acc?: number | null };

/** The namespace of the app's one GPX extension (it keeps the codename). */
export const SB_NS = "urn:switchback:gpx:1";

export function escapeXml(s: string): string {
  let out = "";
  for (const c of s) {
    if (c === "&") out += "&amp;";
    else if (c === "<") out += "&lt;";
    else if (c === ">") out += "&gt;";
    else if (c === '"') out += "&quot;";
    else if (c === "'") out += "&apos;";
    else if (c.charCodeAt(0) < 0x20 && c !== "\n" && c !== "\t" && c !== "\r") out += " ";
    else out += c;
  }
  return out;
}

const coord = (v: number): string => v.toFixed(7);
const height = (v: number): string => v.toFixed(1);
const time = (ms: number): string => new Date(ms).toISOString();

function head(name: string | null, at: number | null, track = false): string {
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n';
  s += `<gpx version="1.1" creator="caltrails" xmlns="http://www.topografix.com/GPX/1/1"${track ? ` xmlns:sb="${SB_NS}"` : ""}>\n`;
  s += "  <metadata>";
  if (name && name.trim()) s += `<name>${escapeXml(name)}</name>`;
  if (at != null) s += `<time>${time(at)}</time>`;
  return s + "</metadata>\n";
}

/** A route to follow (`rte`), such as a curated hike's line from the trail page. */
export function routeGpx(name: string | null, coords: readonly RouteCoord[], at: number | null = null): string {
  let s = head(name, at) + "  <rte>\n";
  if (name && name.trim()) s += `    <name>${escapeXml(name)}</name>\n`;
  for (const c of coords) {
    const ele = c.length > 2 ? (c as readonly [number, number, number])[2] : null;
    s += `    <rtept lat="${coord(c[1])}" lon="${coord(c[0])}"`;
    s += ele != null && Number.isFinite(ele) ? `><ele>${height(ele)}</ele></rtept>\n` : "/>\n";
  }
  return s + "  </rte>\n</gpx>\n";
}

/** A recorded track (`trk`), every point with its time. */
export function trackGpx(name: string | null, points: readonly TrackPoint[]): string {
  let s = head(name, points.length ? points[0].t : null, true) + "  <trk>\n";
  if (name && name.trim()) s += `    <name>${escapeXml(name)}</name>\n`;
  s += "    <trkseg>\n";
  for (const p of points) {
    s += `      <trkpt lat="${coord(p.lat)}" lon="${coord(p.lon)}">`;
    if (p.alt != null && Number.isFinite(p.alt)) s += `<ele>${height(p.alt)}</ele>`;
    s += `<time>${time(p.t)}</time>`;
    if (p.acc != null && Number.isFinite(p.acc)) s += `<extensions><sb:acc>${height(p.acc)}</sb:acc></extensions>`;
    s += "</trkpt>\n";
  }
  return s + "    </trkseg>\n  </trk>\n</gpx>\n";
}

/** A file name for a hike: letters, digits, spaces, dots, dashes and underscores only. */
export function gpxFileName(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9 ._-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${safe || "caltrails"}.gpx`;
}
