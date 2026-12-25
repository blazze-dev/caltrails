// In-page audit for headless gates: contrast of every visible text, icon, border and meter, line
// wraps (rule 9: a wrapped line holds five words or more; titles, buttons and tabs one line), and
// horizontal overflow. Run inside the page with page.evaluate(audit).
export function audit() {
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = (c) =>
    [c.r, c.g, c.b]
      .map((v) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      })
      .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const bgOf = (el) => {
    const layers = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 1) break;
      }
    }
    let out = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of layers.reverse()) out = over(c, out);
    return out;
  };
  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };
  const label = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}`;
  const contrast = [];
  const add = (kind, el, fg, bg) => {
    const r = ratio(over(fg, bg), bg);
    contrast.push({ kind, el: label(el), text: (el.textContent || "").trim().slice(0, 40), ratio: +r.toFixed(2) });
  };

  const all = [...document.querySelectorAll("body *")].filter((el) => !el.closest("canvas") && visible(el));
  const textEls = all.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
  for (const el of textEls) {
    if (el.closest("button:disabled")) continue;
    add("text", el, parse(getComputedStyle(el).color), bgOf(el));
  }
  for (const svg of all.filter((el) => el.tagName === "svg")) {
    if (svg.closest("button:disabled")) continue;
    add("icon", svg, parse(getComputedStyle(svg).color), bgOf(svg.parentElement));
  }
  for (const el of all) {
    const s = getComputedStyle(el);
    if (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== "none") {
      const c = parse(s.borderTopColor);
      if (c && c.a > 0 && !el.matches(".me-cone")) add("border", el, c, el.matches(".me-dot") ? bgOf(el) : bgOf(el.parentElement));
    }
  }
  for (const fill of all.filter((el) => el.matches(".meter-fill"))) add("meter", fill, bgOf(fill), bgOf(fill.parentElement));
  // Difficulty marks are trail-line swatches: the line colour against the card it sits on.
  // A hollow ring (a shapes theme's not rated mark, job T) is drawn by its inset shadow.
  for (const mark of all.filter((el) => el.matches(".diff-mark"))) {
    const s = getComputedStyle(mark);
    const fill = parse(s.backgroundColor);
    add("mark", mark, fill && fill.a > 0 ? fill : parse(s.boxShadow) ?? fill, bgOf(mark.parentElement));
  }
  // Placeholders are text too.
  for (const field of all.filter((el) => el.matches("input[placeholder]") && !el.value)) {
    add("placeholder", field, parse(getComputedStyle(field, "::placeholder").color), bgOf(field));
  }

  // Line wraps: words grouped by the line box they sit on, per block.
  const wraps = [];
  const bigText = document.documentElement.hasAttribute("data-big-text");
  const blocks = new Map();
  for (const el of textEls) {
    let block = el;
    while (block.parentElement && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement;
    for (const node of el.childNodes) {
      if (node.nodeType !== 3) continue;
      const re = /[^ \t\n\r]+/g;
      let m;
      while ((m = re.exec(node.textContent))) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const rect = range.getClientRects()[0];
        if (!rect) continue;
        if (!blocks.has(block)) blocks.set(block, []);
        blocks.get(block).push({ top: rect.top, bottom: rect.bottom });
      }
    }
  }
  // Two words share a line when their boxes overlap by half the smaller one's height, so a
  // small unit set beside a large number still counts as the same line.
  const sameLine = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top);
  for (const [block, boxes] of blocks) {
    const lines = [];
    for (const box of boxes) {
      const line = lines.find((l) => sameLine(l.box, box));
      if (line) line.n++;
      else lines.push({ box, n: 1 });
    }
    const oneLine = block.matches("h1, h2, h3, button, legend, .tab-label, .rec-value, .rec-label, .pack-files li *, .card-name, .card-park, .card-stats *, .card-foot *, .list-count, dt, dd, .action *, .fit-line, .wx-name, .wx-temp, .wx-rain, .poi-at, .profile-readout, .profile-range, .list-row-name, .list-row-count, .save-name, .save-count, .lists-title, .card-meta, .trail-agency");
    // Big text (data-big-text, src/shared/text-zoom.ts): names and text wrap as they must; the five-word rule gives way.
    if (!bigText && lines.length > 1 && (oneLine || lines.some((l) => l.n < 5)))
      wraps.push({ el: label(block), text: block.textContent.trim().slice(0, 60), lines: lines.map((l) => l.n) });
  }

  // A photographer's long name is cut on purpose, so the licence after it always shows.
  const cutOnPurpose = ".credit-author";
  const clipped = all
    .filter((el) => !el.matches(cutOnPurpose) && getComputedStyle(el).whiteSpace === "nowrap" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
    .map((el) => ({ el: label(el), text: el.textContent.trim().slice(0, 40) }));
  // Content wider than its own scroll box: a page that scrolls sideways, or a list that does.
  // The photo strip is the one list meant to.
  const overflowX =
    document.documentElement.scrollWidth > innerWidth ||
    all.some((el) => getComputedStyle(el).overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.matches(`${cutOnPurpose}, .photo-strip, input, .maplibregl-canvas-container, .maplibregl-map, canvas`));
  const min = contrast.reduce((m, c) => Math.min(m, c.ratio), Infinity);
  return { min: +min.toFixed(2), fails: contrast.filter((c) => c.ratio < 7), wraps, clipped, overflowX, checked: contrast.length };
}
