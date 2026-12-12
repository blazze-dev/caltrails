// Inline SVG icons for the You tab, on the frame's 24 px grid, drawn in currentColor.
const svg = (body: string, size = 24) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const YOU_ICONS = {
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  edit: svg('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  trim: svg('<path d="M6 4v16"/><path d="M18 4v16"/><path d="M6 12h12"/><path d="m9 9-3 3 3 3"/><path d="m15 9 3 3-3 3"/>'),
  share: svg('<path d="M12 15V3"/><path d="m7.5 7.5 4.5-4.5 4.5 4.5"/><path d="M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/>'),
  // Phase 4 (lane S): Share a hike as a link, Android's share glyph.
  shareLink: svg('<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.4M8.2 13.2l7.6 4.4"/>'),
  delete: svg('<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  map: svg('<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14"/><path d="M15 6v14"/>', 20),
  // Phase 4: a milestone reached (a flag on a summit) and a record set (a bar raised past a line).
  milestone: svg('<path d="M6 21V4"/><path d="M6 4h11l-2.5 4.5L17 13H6"/>'),
  record: svg('<path d="M5 20h14"/><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 18),
  chevron: svg('<path d="m6 9 6 6 6-6"/>', 20),
  minus: svg('<path d="M5 12h14"/>'),
  plus: svg('<path d="M5 12h14M12 5v14"/>'),
};
