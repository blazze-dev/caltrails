// Inline SVG icons for the live hike, 24 px grid, currentColor (app/src/icons.ts style).
import type { Turn } from "../recorder";

const svg = (body: string, size = 24) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const LIVE_ICONS = {
  // A map pin.
  waypoint: svg('<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>'),
  // A camera.
  photo: svg('<path d="M4 8h3.2l1.6-2.5h6.4L16.8 8H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.4"/>'),
  // A U-turn: back the way you came.
  wayBack: svg('<path d="M8 20V10a4 4 0 0 1 8 0v4"/><path d="m4.5 16.5 3.5 3.5 3.5-3.5"/>'),
  // Trails branching from where you stand.
  nearby: svg('<circle cx="6" cy="18" r="2.2"/><path d="M7.6 16.4 17 7"/><path d="M8.2 18H19"/><path d="M6 15.8V5"/><path d="m14 7h3v3"/>'),
  chevron: svg('<path d="m7 10 5 5 5-5"/>', 20),
  alert: svg('<path d="M12 3 2 20h20z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.3" r="0.6" fill="currentColor"/>'),
  route: svg('<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h6.5a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7H16"/>'),
  import: svg('<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/>'),
  done: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  follow: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
};

const ANGLE: Record<Turn, number> = {
  straight: 0,
  "bear-left": -45,
  "bear-right": 45,
  left: -90,
  right: 90,
  "sharp-left": -135,
  "sharp-right": 135,
};

/**
 * An arrow for a turn, drawn on its own 40 px grid at 40 px with its own 3.5 px stroke (Phase 3
 * board): a stem from below to the junction at the centre, then the leg bending by the turn's
 * angle, with an open head.
 */
export function turnIcon(turn: Turn): string {
  const a = (ANGLE[turn] * Math.PI) / 180;
  const [cx, cy] = [20, 21];
  const len = 13;
  const tx = cx + Math.sin(a) * len;
  const ty = cy - Math.cos(a) * len;
  const head = (da: number) => {
    const h = a + Math.PI + da;
    return `${(tx + Math.sin(h) * 7).toFixed(2)},${(ty - Math.cos(h) * 7).toFixed(2)}`;
  };
  return `<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M${cx} 37V${cy}L${tx.toFixed(2)},${ty.toFixed(2)}"/><path d="M${head(-0.65)}L${tx.toFixed(2)},${ty.toFixed(2)}L${head(0.65)}"/></svg>`;
}
