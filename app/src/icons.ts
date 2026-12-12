// Inline SVG icons, 24 px grid, drawn with currentColor so they take the text colour they sit in.
const svg = (body: string, filled = false) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false" fill="${filled ? "currentColor" : "none"}" stroke="${filled ? "none" : "currentColor"}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  // A trail sign post: where to go.
  explore: svg('<path d="M12 22V3"/><path d="M5 5h11l3 3-3 3H5z"/><path d="M19 14H9l-2 2.5L9 19h10z"/>'),
  // Folded map.
  map: svg('<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14"/><path d="M15 6v14"/>'),
  // Record: a ring with a dot.
  record: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/>'),
  // You: a summit with a flag.
  you: svg('<path d="m2 20 7-11 4 6 2.5-3.5L22 20z"/><path d="M15.5 11.5V4l4 1.8-4 1.8"/>'),
  locate: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  locateOff: svg('<circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><path d="m4 4 16 16"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  alert: svg('<path d="M12 3 2 20h20z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.3" r="0.6" fill="currentColor"/>'),
};
