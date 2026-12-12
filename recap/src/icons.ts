// Inline SVG icons in currentColor, each drawn on the grid it shows at (24, 18 or 16 px) with
// whole-pixel strokes, so no stroke lands between two pixels.
const svg = (size: number, body: string) =>
  `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  // 24 px: the play button and the dock tools.
  play: svg(24, `<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>`),
  pause: svg(24, `<path d="M8 5v14M16 5v14" stroke-width="3" stroke-linecap="butt"/>`),
  replay: svg(24, `<path d="M4 12a8 8 0 1 0 2-5.3"/><path d="M4 4v5h5"/>`),
  whole: svg(24, `<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path d="M8 15l3-4 2 2 3-4"/>`),
  follow: svg(24, `<path d="M12 3l6 17-6-4-6 4z"/>`),
  prev: svg(24, `<path d="M15 5l-7 7 7 7"/>`),
  next: svg(24, `<path d="M9 5l7 7-7 7"/>`),
  // 16 px: marks in the lane above the profile.
  photo16: svg(16, `<rect x="2" y="5" width="12" height="9" rx="1"/><path d="M6 5l1-2h2l1 2"/><circle cx="8" cy="9" r="2"/>`),
  flag16: svg(16, `<path d="M4 15V2"/><path d="M4 3h8l-2 3 2 3H4"/>`),
  // 18 px: a waypoint's pin on the map.
  flag18: svg(18, `<path d="M5 16V3"/><path d="M5 4h9l-3 3 3 3H5"/>`),
};
