// Location permission, asked once: on the app's first open, before anything needs it
// (Jon, 2026-12-09: no "Use my location" button). Later opens never ask again; they use the
// location only if it was granted. Explore waits on this to sort hikes from where you are.
// The position itself comes from shared/position.ts, so this never starts a second GPS session.
import { askPosition, freshPosition } from "./position";

const ASKED = "sb.locationAsked";

let pending: Promise<GeolocationPosition | null> | null = null;

async function recent(): Promise<GeolocationPosition | null> {
  const p = await freshPosition(120_000, 20_000);
  if (!p) return null;
  const coords = { latitude: p.lat, longitude: p.lon, accuracy: p.accuracyM ?? 0, altitude: p.altM, altitudeAccuracy: null, heading: p.headingDeg, speed: p.speedMs };
  return { coords, timestamp: p.at } as GeolocationPosition;
}

/** Resolves a position when location is allowed, null when it is not (or not available). */
export function locationOnce(): Promise<GeolocationPosition | null> {
  if (pending) return pending;
  pending = (async () => {
    let firstOpen = false;
    try {
      firstOpen = localStorage.getItem(ASKED) === null;
      if (firstOpen) localStorage.setItem(ASKED, String(Date.now()));
    } catch {
      /* storage blocked: treat as a later open, so it never nags */
    }
    if (firstOpen && !(await askPosition())) return null;
    return recent();
  })();
  return pending;
}

/** A later look, for a return to the app: a position only if permission is now granted. Never asks. */
export function locationAgain(): Promise<GeolocationPosition | null> {
  return recent();
}
