// Location permission, asked once: on the app's first open, before anything needs it
// (Jon, 2026-12-09: no "Use my location" button). Later opens never ask again; they use the
// location only if it was granted. Explore waits on this to sort hikes from where you are.
const ASKED = "sb.locationAsked";

let pending: Promise<GeolocationPosition | null> | null = null;

/** Resolves a position when location is allowed, null when it is not (or not available). */
export function locationOnce(): Promise<GeolocationPosition | null> {
  if (pending) return pending;
  pending = (async () => {
    if (!navigator.geolocation) return null;
    let firstOpen = false;
    try {
      firstOpen = localStorage.getItem(ASKED) === null;
      if (firstOpen) localStorage.setItem(ASKED, String(Date.now()));
    } catch {
      /* storage blocked: treat as a later open, so it never nags */
    }
    if (!firstOpen) {
      const state = await navigator.permissions
        ?.query({ name: "geolocation" as PermissionName })
        .then((p) => p.state)
        .catch(() => "prompt");
      if (state !== "granted") return null;
    }
    return new Promise<GeolocationPosition | null>((resolve) =>
      navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), {
        enableHighAccuracy: false,
        maximumAge: 120_000,
        timeout: 20_000,
      }),
    );
  })();
  return pending;
}

/** A later look, for a return to the app: a position only if permission is now granted. Never asks. */
export async function locationAgain(): Promise<GeolocationPosition | null> {
  if (!navigator.geolocation) return null;
  const state = await navigator.permissions
    ?.query({ name: "geolocation" as PermissionName })
    .then((p) => p.state)
    .catch(() => "prompt");
  if (state !== "granted") return null;
  return new Promise<GeolocationPosition | null>((resolve) =>
    navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: false, maximumAge: 120_000, timeout: 20_000 }),
  );
}
