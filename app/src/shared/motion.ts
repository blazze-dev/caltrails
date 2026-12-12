// One place for motion (design plan D.5): whether the phone asks for less of it, a camera move that
// becomes a jump when it does, and the way a sheet leaves.
import type { CameraOptions, Map as MapLibreMap } from "maplibre-gl";

const query = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

/** True when the phone asks for reduced motion. */
export const reducedMotion = () => query?.matches ?? false;

/** easeTo, or jumpTo to the same place when motion is reduced. */
export function moveCamera(map: MapLibreMap, options: CameraOptions & { duration?: number }) {
  if (reducedMotion()) map.jumpTo(options);
  else map.easeTo(options);
}

/** How long a sheet takes to leave, ms. Its CSS (.is-leaving) uses the same. */
export const LEAVE_MS = 160;

/**
 * Plays an element's leaving transition (the .is-leaving class), then removes it. Taps go through
 * at once, so a sheet on its way out never blocks the next one. Reduced motion removes it now.
 */
export function leave(el: HTMLElement) {
  if (reducedMotion() || !el.isConnected) {
    el.remove();
    return;
  }
  el.classList.add("is-leaving");
  el.style.pointerEvents = "none";
  window.setTimeout(() => el.remove(), LEAVE_MS);
}
