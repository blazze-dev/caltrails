// One scrub gesture for every elevation profile in the app (design plan B5), copied from the
// recap's (recap/src/profile.ts bind), which already behaves. A mouse scrubs at once. A finger
// first has to show it means sideways: up and down stays the page's scroll, so the element
// needs `touch-action: pan-y`. A still tap commits where it lifts, and a gesture the browser
// cancels puts the cursor back where it was.

/** A touch becomes a scrub only after this much sideways travel, more sideways than down. */
export const SCRUB_SLOP = 8;

export type ScrubHandlers = {
  /** Moves the cursor to a client x. */
  move(clientX: number): void;
  /** Called as a scrub starts; returns what puts the cursor back if the gesture is cancelled. */
  begin(): () => void;
};

/** Binds the gesture to `el`; returns what unbinds it. */
export function bindScrub(el: HTMLElement, on: ScrubHandlers): () => void {
  let drag: { id: number; x0: number; y0: number; started: boolean; restore: (() => void) | null } | null = null;
  const start = (e: PointerEvent) => {
    drag!.started = true;
    drag!.restore = on.begin();
    el.setPointerCapture(e.pointerId);
    on.move(e.clientX);
  };
  const down = (e: PointerEvent) => {
    if (drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, started: false, restore: null };
    if (e.pointerType === "mouse") start(e);
  };
  const move = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.started) return on.move(e.clientX);
    const dx = Math.abs(e.clientX - drag.x0);
    const dy = Math.abs(e.clientY - drag.y0);
    if (dx > SCRUB_SLOP && dx > dy) start(e);
  };
  const up = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { started, x0, y0 } = drag;
    drag = null;
    if (started) on.move(e.clientX);
    else if (Math.hypot(e.clientX - x0, e.clientY - y0) <= SCRUB_SLOP) {
      on.begin();
      on.move(e.clientX);
    }
  };
  const cancel = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { restore } = drag;
    drag = null;
    restore?.();
  };
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", cancel);
  return () => {
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", cancel);
  };
}
