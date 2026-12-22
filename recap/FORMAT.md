# Recap format, version 1

The phone writes a recap, the Worker stores and serves it, the recap page reads it. This file is the contract between the three.

## Layout in R2

Everything for one recap sits under `r/<id>/`, where `<id>` is 32 lowercase hex characters, 128 random bits from `crypto.getRandomValues` on the phone. Nothing outside that prefix is read by the page.

| Path under `r/<id>/` | What | Limit |
|---|---|---|
| `hike.json` | the recap record below | 2 MB |
| `og.png` | preview card, 1200 x 630, rendered on the phone | 1.5 MB |
| `photos/<n>.jpg` | photos taken while recording, long side 1,600 px, JPEG quality 0.85, `n` from 1 | 3 MB each, 40 photos |
| `base/{z}/{x}/{y}.mvt` | Protomaps basemap tiles, uncompressed MVT, z0 to z14 | 1 MB each |
| `terrain/{z}/{x}/{y}.webp` | Mapterhorn terrain tiles as stored in the pack (512 px WebP, Terrarium), z0 to z12 | 1 MB each |
| `done` | empty; written last, so a half-finished upload never serves | 0 |

Tiles are the ones whose box meets the track's bounds grown by 2 km on every side, at every zoom in the range, while that box needs 300 tiles or fewer (base and terrain together). A larger box carries only the corridor: the tiles within 2 km of the track, at every zoom. Past 1,200 tiles the phone refuses to share ("This hike covers too much ground to share as one recap."). Tiles missing from the pack are skipped and listed nowhere. The page treats a 404 base tile as empty, and draws a 404 terrain tile from the nearest lower-zoom terrain tile it has (sea level when there is none), so the corridor's edge never drops to a cliff.

## hike.json

```
{
  "format": 1,
  "id": "<32 hex>",
  "sharedAt": 1764460000000,
  "title": "Gerbode Valley Loop",
  "activity": "hike",                      // hike | walk | run | bike | ride
  "startedAt": 1764370000000,              // first fix inside the trim, epoch ms
  "timeZone": "America/Los_Angeles",       // the phone's zone when shared
  "locale": "en-US",                       // the phone's language (BCP 47), for the title's lang; optional, older files lack it
  "units": "imperial",                     // the sharer's units; the viewer can switch
  "hike": { "id": "c-goga-gerbode-valley-loop-trail", "name": "...", "park": "..." } | null,  // "You did" match
  "stats": {
    "distanceM": 0, "movingS": 0, "totalS": 0, "climbM": 0, "descentM": 0,
    "highPointM": null, "lowPointM": null, "paceSPerM": null,
    "elevationSource": "barometer+terrain"
  },
  "splits": { "mi": [Split], "km": [Split] },   // shared/stats.ts Split, as computed on the phone
  "track": [[lon, lat, e, s, d], ...],         // at most 5,000 points, from TrackStats.series inside the trim
                                               // lon, lat to 6 decimals; e metres to 1 decimal or null;
                                               // s seconds since startedAt; d metres along, to 1 decimal
  "bounds": [w, s, e, n],                      // of the track
  "tileBounds": [w, s, e, n],                  // bounds grown by 2 km, what the tiles cover
  "tiles": { "base": { "minzoom": 0, "maxzoom": 14, "count": 0 }, "terrain": { "minzoom": 0, "maxzoom": 12, "count": 0 }, "area": "box" },  // area: box | corridor
  "photos": [{ "file": "photos/1.jpg", "name": null, "t": 0, "lon": 0, "lat": 0, "d": 0, "w": 1600, "h": 1200 }],  // t: seconds since startedAt, as the track's s
  "waypoints": [{ "name": "Trail junction", "t": 0, "lon": 0, "lat": 0, "d": 0 }],
  "credits": ["© OpenStreetMap contributors", "Protomaps", "Mapterhorn"]
}
```

- The track keeps every point when there are 5,000 or fewer; otherwise it is thinned evenly by distance, always keeping the first and last point and the high point.
- `d` on a photo or waypoint is the distance along the track of the nearest track point by time.
- `name` on a photo or waypoint is the owner's own name, or `null` when it kept the recorder's numbered default ("Photo 2"); the page then says "Photo at 1.4 mi".
- Every number is the phone's own (shared/stats.ts with terrain), so the recap shows what the hike page shows.
- No field holds a track id, a file path, a device name or anything outside the trim.

## Worker

One Worker, `caltrails-recap`, Cloudflare Workers with static assets for the page and an R2 binding `RECAPS` for `r/` (bucket `caltrails-recaps`). Until the endpoint moves, the live one is still `switchback-recap` with bucket `switchback-recaps`.

| Request | Answer |
|---|---|
| `GET /r/<id>/` | the page, with `<title>`, `og:title`, `og:description`, `og:image` (absolute URL of `og.png`) and `twitter:card` filled from `hike.json`; 404 until `done` exists |
| `GET /r/<id>/<path>` | the R2 object, `Cache-Control: public, max-age=31536000, immutable`; 404 until `done` exists, like the page |
| `PUT /api/r/<id>/<path>` | stores one file. `Authorization: Bearer <secret>`, secret set with `wrangler secret put SHARE_SECRET`. Paths and limits from the table above, anything else 400 |
| `DELETE /api/r/<id>` | removes `done` first, so the recap stops serving at once, then every other object under `r/<id>/`; bearer as above |

Every response under `/r/` carries `X-Robots-Tag: noindex`. A wrong or missing bearer is 401 after a constant-time compare. Ids that are not 32 lowercase hex are 404.

`/api/` answers CORS (`Access-Control-Allow-Origin: *`, methods PUT and DELETE, headers Authorization and Content-Type), because the app's WebView uploads from its own origin; the bearer, not the origin, is the check. A PUT needs a `Content-Length` within the limit. The page's own code, glyphs and sprites are static assets at the site root (`/assets/`, `/map/`, `/fonts/`), so only the recap's data sits under `r/<id>/`.

## On the phone

The share endpoint and secret live in the user data document as `share: { endpoint, secret }`, written once over the debug bridge (never in git, never in the APK). Links made are kept as `shares: { <hikeId>: { id, url, sharedAt, trimStart, trimEnd } }`, so the hike page shows its link and can delete it.

`pendingDeletes: [<id>, ...]` holds recap ids whose delete has not succeeded yet (a link a new trim replaced, moved there in the same write; a link the phone could not keep, and the link of a deleted hike once its Undo has gone); each leaves the list only after its delete succeeds, retried whenever the share sheet opens online, when the app starts and when the phone reconnects.
