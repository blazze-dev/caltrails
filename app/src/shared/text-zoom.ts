// Big text: when the phone's font size makes text 1.15 times larger or more, the page marks the
// root with data-big-text. Long names then wrap in as many lines as they need instead of shrinking
// to a floor, and the five-word line rule gives way, because a 7-word name cannot give every line
// five words at that size. At normal size nothing changes.
//
// The scale is read by measuring a probe: a line of 100 px type is 100 px tall unless the WebView
// scales text. Gates set window.__sbTextZoom to stand in for the system setting.
export const BIG_TEXT_AT = 1.15;

declare global {
  interface Window {
    __sbTextZoom?: number;
  }
}

export function textZoom(): number {
  if (typeof window.__sbTextZoom === "number") return window.__sbTextZoom;
  const probe = document.createElement("span");
  probe.textContent = "M";
  probe.style.cssText = "position:absolute;visibility:hidden;font-size:100px;line-height:1;white-space:nowrap";
  document.body.append(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return h > 0 ? h / 100 : 1;
}


let lastZoom = 1;

/** Marks the root, and tells the caller whether the text size changed, so names fit again. */
export function paintBigText(): boolean {
  const z = textZoom();
  const changed = Math.abs(z - lastZoom) > 0.01;
  lastZoom = z;
  document.documentElement.toggleAttribute("data-big-text", z >= BIG_TEXT_AT);
  return changed;
}

export const isBigText = () => document.documentElement.hasAttribute("data-big-text");
