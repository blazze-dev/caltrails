// One-line text for names that can be long (Phase 3 board): hike and route names, the trail a
// junction leads onto, "Now following". The rule, written down once:
//   1. The text is set at its own size on one line.
//   2. If it does not fit, it is set smaller, half a pixel at a time, down to its data-min
//      (13 px unless the element says otherwise).
//   3. If it still does not fit, it is cut after the last whole word that fits, with an
//      ellipsis, and the full text goes in its title and accessible name. A first word that
//      alone is too long is cut between characters.
// It never wraps, so a line never holds a stray word or two (HANDOFF rule 9), and the element
// keeps its height whatever script the name is in: CSS gives each such line a fixed line height.

export function fitLine(el: HTMLElement, text: string): void {
  el.textContent = text;
  el.style.fontSize = "";
  el.removeAttribute("title");
  el.removeAttribute("aria-label");
  const width = el.clientWidth;
  if (!width) return; // not laid out yet; the caller's ResizeObserver fits it once it is
  if (el.scrollWidth <= width) return;
  const floor = Number(el.dataset.min) || 13;
  let size = parseFloat(getComputedStyle(el).fontSize);
  size = Math.max(floor, Math.floor(((size * width) / el.scrollWidth) * 2) / 2);
  el.style.fontSize = `${size}px`;
  while (el.scrollWidth > width && size > floor) {
    size -= 0.5;
    el.style.fontSize = `${size}px`;
  }
  if (el.scrollWidth <= width) return;
  const words = text.split(/\s+/);
  let lo = 1;
  let hi = words.length - 1;
  let best = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    el.textContent = `${words.slice(0, mid).join(" ")}…`;
    if (el.scrollWidth <= width) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  el.textContent = `${words.slice(0, best).join(" ").replace(/[,;:(]+$/, "")}…`;
  // A first word too long for the line (a name with no spaces: Japanese, Thai, one long word) is
  // cut between characters instead of clipped (design plan B8).
  if (el.scrollWidth > width) {
    const chars = graphemes(words[0]);
    let lo2 = 1;
    let hi2 = chars.length - 1;
    let fit = 1;
    while (lo2 <= hi2) {
      const mid = (lo2 + hi2) >> 1;
      el.textContent = `${chars.slice(0, mid).join("")}…`;
      if (el.scrollWidth <= width) {
        fit = mid;
        lo2 = mid + 1;
      } else hi2 = mid - 1;
    }
    el.textContent = `${chars.slice(0, fit).join("")}…`;
  }
  el.title = text;
  el.setAttribute("aria-label", text);
}

/** A string's user-visible characters, so a cut never splits an accent or an emoji. */
function graphemes(s: string): string[] {
  const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  return Seg ? [...new Seg(undefined, { granularity: "grapheme" }).segment(s)].map((x) => x.segment) : [...s];
}
