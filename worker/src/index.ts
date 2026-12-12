// caltrails-recap Worker (recap/FORMAT.md, "Worker"). Serves recap pages and their files from
// R2 under r/<id>/, takes uploads from the phone with one bearer secret, and deletes a recap.
//
//   GET    /r/<id>/          the page, meta tags filled from hike.json; 404 until `done` exists
//   GET    /r/<id>/<path>    the R2 object, immutable; 404 until `done` exists
//   PUT    /api/r/<id>/<p>   one file, bearer SHARE_SECRET, path and size from FORMAT.md
//   DELETE /api/r/<id>       every object under r/<id>/, bearer SHARE_SECRET
//
// Every /r/ response carries X-Robots-Tag: noindex (static assets get it from recap/public/_headers).
import { ID_RE, fileRule, type HikeJson } from "../../app/src/share/format";
import { distanceParts, elevationParts, formatDuration, joinParts } from "../../app/src/shared/units";

interface Env {
  ASSETS: Fetcher;
  RECAPS: R2Bucket;
  SHARE_SECRET?: string;
}

const NOINDEX = "noindex, nofollow";
// The page loads only from its own origin (recap/public/_headers sends the same for static assets).
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const IMMUTABLE = "public, max-age=31536000, immutable";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });

function withHeaders(res: Response, headers: Record<string, string>): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(headers)) out.headers.set(k, v);
  return out;
}

// ---- auth ------------------------------------------------------------------------------------

/** Bearer check in constant time: both sides hashed to 32 bytes, then timingSafeEqual. */
async function authorized(req: Request, env: Env): Promise<boolean> {
  const secret = env.SHARE_SECRET ?? "";
  const header = req.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(given)), crypto.subtle.digest("SHA-256", enc.encode(secret))]);
  const same = crypto.subtle.timingSafeEqual(a, b);
  return same && secret.length > 0 && given.length > 0;
}

// ---- api -------------------------------------------------------------------------------------

async function api(req: Request, env: Env, path: string): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!(await authorized(req, env))) return text("Unauthorized", 401, { "WWW-Authenticate": "Bearer" });
  const m = /^\/api\/r\/([^/]+)(?:\/(.*))?$/.exec(path);
  if (!m) return text("Not found", 404);
  const [, id, file] = m;
  if (!ID_RE.test(id)) return text("Not found", 404);

  if (req.method === "DELETE" && file === undefined) {
    // `done` first: the recap stops serving at once, even if a later page of the list fails.
    await env.RECAPS.delete(`r/${id}/done`);
    let cursor: string | undefined;
    let removed = 0;
    do {
      const page = await env.RECAPS.list({ prefix: `r/${id}/`, cursor, limit: 1000 });
      const keys = page.objects.map((o) => o.key);
      if (keys.length) await env.RECAPS.delete(keys);
      removed += keys.length;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return text(`Removed ${removed}`, 200);
  }

  if (req.method === "PUT" && file !== undefined) {
    const rule = fileRule(file);
    if (!rule) return text("Not a recap file", 400);
    const declared = req.headers.get("Content-Length");
    if (declared == null || !/^\d+$/.test(declared)) return text("Content-Length is required", 400);
    if (Number(declared) > rule.limit) return text("Too large", 400);
    const body = await req.arrayBuffer();
    if (body.byteLength > rule.limit) return text("Too large", 400);
    await env.RECAPS.put(`r/${id}/${file}`, body, { httpMetadata: { contentType: rule.type, cacheControl: IMMUTABLE } });
    return text("Stored", 201);
  }

  return text("Method not allowed", 405, { Allow: file === undefined ? "DELETE" : "PUT" });
}

// ---- recap pages and files -------------------------------------------------------------------

const ACTIVITY_NOUN: Record<HikeJson["activity"], string> = { hike: "hike", walk: "walk", run: "run", bike: "bike ride", ride: "ride" };

function describe(h: HikeJson): string {
  const dist = joinParts(distanceParts(h.stats.distanceM, h.units));
  const climb = joinParts(elevationParts(h.stats.climbM, h.units));
  const time = formatDuration(h.stats.movingS);
  const when = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: h.timeZone || "UTC" }).format(h.startedAt);
  const noun = ACTIVITY_NOUN[h.activity] ?? "hike";
  return `A ${dist} ${noun} with ${climb} of climb, ${time} moving, on ${when}.`;
}

/** The page shell from the static assets, as served for "/". */
async function shell(env: Env, url: URL): Promise<Response> {
  return env.ASSETS.fetch(new Request(new URL("/", url)));
}

async function page(env: Env, url: URL, id: string): Promise<Response> {
  const obj = await env.RECAPS.get(`r/${id}/hike.json`);
  const html = await shell(env, url);
  if (!obj) return withHeaders(new Response(html.body, { status: 404, headers: html.headers }), { "Cache-Control": "no-store" });
  let hike: HikeJson | null = null;
  try {
    hike = await obj.json<HikeJson>();
  } catch {
    hike = null;
  }
  const headers = { "Cache-Control": "public, max-age=300", "Content-Type": "text/html; charset=utf-8" };
  if (!hike) return withHeaders(html, headers);
  const title = typeof hike.title === "string" && hike.title ? hike.title : "Hike recap";
  // A hike.json the phone wrote badly (a zone the runtime does not know, no stats) still serves
  // the page with its title; only the description is left out.
  let description = "";
  try {
    description = describe(hike);
  } catch (err) {
    console.log(`describe failed for ${id}: ${String(err)}`);
  }
  const image = new URL(`/r/${id}/og.png`, url).href;
  const content = (value: string) => ({ element: (el: Element) => void el.setAttribute("content", value) });
  const rewritten = new HTMLRewriter()
    .on("title", { element: (el) => void el.setInnerContent(title) })
    .on('meta[name="description"]', content(description))
    .on('meta[property="og:title"]', content(title))
    .on('meta[property="og:description"]', content(description))
    .on('meta[property="og:image"]', content(image))
    .on('meta[property="og:url"]', content(new URL(`/r/${id}/`, url).href))
    .on('meta[name="twitter:card"]', content("summary_large_image"))
    .transform(html);
  return withHeaders(rewritten, headers);
}

async function recap(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return text("Method not allowed", 405, { Allow: "GET, HEAD" });
  const m = /^\/r\/([^/]*)(\/.*)?$/.exec(url.pathname);
  const id = m?.[1] ?? "";
  if (!m || !ID_RE.test(id)) {
    const html = await shell(env, url);
    return new Response(html.body, { status: 404, headers: html.headers });
  }
  if (m[2] === undefined) return Response.redirect(new URL(`/r/${id}/`, url).href, 308);
  const file = m[2].slice(1);
  if (file === "") {
    // The page only once the upload finished.
    const done = await env.RECAPS.head(`r/${id}/done`);
    if (!done) {
      const html = await shell(env, url);
      return new Response(html.body, { status: 404, headers: { ...Object.fromEntries(html.headers), "Cache-Control": "no-store" } });
    }
    return page(env, url, id);
  }
  const rule = fileRule(file);
  if (!rule || rule.kind === "done") return text("Not found", 404);
  const [done, obj] = await Promise.all([env.RECAPS.head(`r/${id}/done`), env.RECAPS.get(`r/${id}/${file}`)]);
  if (!done || !obj) return text("Not found", 404, { "Cache-Control": "no-store" });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Content-Type", rule.type);
  headers.set("Cache-Control", IMMUTABLE);
  headers.set("ETag", obj.httpEtag);
  headers.set("Content-Length", String(obj.size));
  return new Response(req.method === "HEAD" ? null : obj.body, { headers });
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path.startsWith("/api/")) return withHeaders(await api(req, env, path), { ...CORS, "X-Robots-Tag": NOINDEX });
  if (path === "/r" || path.startsWith("/r/")) return withHeaders(await recap(req, env, url), { "X-Robots-Tag": NOINDEX, "Content-Security-Policy": CSP, "Referrer-Policy": "no-referrer" });
  if (path === "/") {
    const html = await shell(env, url);
    return withHeaders(new Response(html.body, { status: 404, headers: html.headers }), { "X-Robots-Tag": NOINDEX, "Content-Security-Policy": CSP });
  }
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch (err) {
      // Never Cloudflare's own error page: a plain 500, with CORS on /api so the phone reads it.
      console.log(`error ${req.method} ${new URL(req.url).pathname}: ${String(err)}`);
      const api = new URL(req.url).pathname.startsWith("/api/");
      return text("Server error", 500, { "X-Robots-Tag": NOINDEX, "Cache-Control": "no-store", ...(api ? CORS : {}) });
    }
  },
} satisfies ExportedHandler<Env>;
