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
  // Filter: three sliders.
  filter: svg('<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="7" cy="18" r="2" fill="currentColor"/>'),
  // Share: three joined dots, as Android draws it.
  share: svg('<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.3 10.8 7.4-4.4M8.3 13.2l7.4 4.4"/>'),
  // Directions: a turn arrow in a diamond.
  directions: svg('<path d="M12 2 22 12 12 22 2 12z"/><path d="M9 15v-3a1 1 0 0 1 1-1h5"/><path d="m13 8.5 2.5 2.5L13 13.5"/>'),
  parking: svg('<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M9.5 17V7h3.5a3 3 0 0 1 0 6H9.5"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>'),
  // A park: a tree.
  park: svg('<path d="M12 3 5 13h4l-3 5h12l-3-5h4z"/><path d="M12 18v3"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.5" r="0.6" fill="currentColor"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  alert: svg('<path d="M12 3 2 20h20z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.3" r="0.6" fill="currentColor"/>'),
};
