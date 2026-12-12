// Theme (job 2.14, job T): follow the phone, always light, always dark, or one of the eleven
// named themes from docs/themes/themes.json.
//
// Light and Dark are Trailhead. Every stylesheet in the app writes its dark colours inside
// @media (prefers-color-scheme: dark). A browser cannot be told to pretend the phone is dark, so
// when the owner picks Light or Dark this module reads those dark blocks from the loaded
// stylesheets and writes them again under :root[data-theme="dark"] (and their light values under
// :root[data-theme="light"]), which win over the media query either way. A stylesheet that loads
// later (a tab's own CSS) is picked up when it arrives.
//
// A named theme is one fixed look that does not follow the phone. It sets data-theme="<id>", and
// its one generated block in themes.gen.css (:root[data-theme="<id>"], every token and its
// color-scheme) wins over both the base tokens and the dark media query.
//
// Maps read effectiveFlavor() and onThemeChange() for their style (a named theme has its own map
// flavor); the system bars read effectiveScheme() and onSchemeChange().
import { NAMED_THEMES, type NamedTheme, type NamedThemeId } from "./themes.gen";

export { NAMED_THEMES, type NamedTheme, type NamedThemeId };
export type Theme = "system" | "light" | "dark" | NamedThemeId;
export type Scheme = "light" | "dark";
/** What a map draws: Trailhead light or dark, or a named theme's own flavor. */
export type Flavor = Scheme | NamedThemeId;

const NAMED = new Map<string, NamedTheme>(NAMED_THEMES.map((t) => [t.id, t]));

export function isTheme(value: unknown): value is Theme {
  return value === "system" || value === "light" || value === "dark" || (typeof value === "string" && NAMED.has(value));
}

export function namedTheme(id: string): NamedTheme | null {
  return NAMED.get(id) ?? null;
}

let theme: Theme = "system";
const query = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
const schemeListeners = new Set<(scheme: Scheme) => void>();
const themeListeners = new Set<(flavor: Flavor) => void>();
let lastScheme: Scheme = effectiveScheme();
let lastFlavor: Flavor = effectiveFlavor();

export function getTheme(): Theme {
  return theme;
}

/** Light or dark, as the screen is drawn right now. A named theme has one fixed scheme. */
export function effectiveScheme(): Scheme {
  if (theme === "light" || theme === "dark") return theme;
  const t = NAMED.get(theme);
  if (t) return t.scheme;
  return query?.matches ? "dark" : "light";
}

/** The map flavor for the screen as drawn: the named theme's id, else Trailhead light or dark. */
export function effectiveFlavor(): Flavor {
  return NAMED.has(theme) ? (theme as NamedThemeId) : effectiveScheme();
}

/** Calls `fn` whenever the drawn scheme changes, by the setting or by the phone. */
export function onSchemeChange(fn: (scheme: Scheme) => void): () => void {
  schemeListeners.add(fn);
  return () => {
    schemeListeners.delete(fn);
  };
}

/** Calls `fn` whenever the drawn look changes, including between two themes of one scheme. Maps use this. */
export function onThemeChange(fn: (flavor: Flavor) => void): () => void {
  themeListeners.add(fn);
  return () => {
    themeListeners.delete(fn);
  };
}

function notify() {
  const scheme = effectiveScheme();
  const flavor = effectiveFlavor();
  if (flavor !== lastFlavor) {
    lastFlavor = flavor;
    for (const fn of themeListeners) fn(flavor);
  }
  if (scheme !== lastScheme) {
    lastScheme = scheme;
    for (const fn of schemeListeners) fn(scheme);
  }
}

query?.addEventListener("change", () => {
  if (theme === "system") notify();
});

/** Any value the app does not know reads as "system". */
export function setTheme(next: Theme | string): void {
  theme = isTheme(next) ? next : "system";
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (theme === "system") {
      delete root.dataset.theme;
      root.style.colorScheme = "";
    } else {
      root.dataset.theme = theme;
      root.style.colorScheme = effectiveScheme();
    }
    // A named theme's treatments (themes.css) key on these, so no rule there names a theme.
    const t = NAMED.get(theme);
    const flag = (name: string, on: string | null) => {
      if (on === null) delete root.dataset[name];
      else root.dataset[name] = on;
    };
    flag("named", t ? "" : null);
    flag("shapes", t?.shapes ? "" : null);
    flag("ground", t?.gradient ? "gradient" : null);
    flag("stripes", t?.stripes ? "" : null);
    flag("edge", t?.edge ?? null);
    flag("motionKind", t?.motion ?? null);
    watchSheets();
    watchMotion();
    rebuild();
  }
  notify();
}

// ---- motion -------------------------------------------------------------------------------
// Aurora's drift and Liberty Cap's swirl (themes.css) stop while the page is hidden or the phone
// is in battery saver (the recorder's status reports it); reduced motion, a recording and the
// Map tab stop them in CSS. data-motion="off" is the switch.
let motionWatched = false;
let powerSave = false;
const syncMotion = () => {
  if (typeof document === "undefined") return;
  if (document.hidden || powerSave) document.documentElement.dataset.motion = "off";
  else delete document.documentElement.dataset.motion;
};
function watchMotion() {
  if (motionWatched || typeof document === "undefined") return;
  motionWatched = true;
  document.addEventListener("visibilitychange", syncMotion);
  syncMotion();
}

/** The phone's battery saver: the moving theme backgrounds hold still while it is on. */
export function setPowerSave(on: boolean | undefined) {
  if (on === undefined || on === powerSave) return;
  powerSave = on;
  syncMotion();
}

// ---- dark blocks, written again under data-theme -------------------------------------------

const STYLE_ID = "sb-theme-overrides";

/** The selector with :root scoped to the theme, or the whole selector placed under it. */
function scope(selector: string, which: Scheme): string {
  const root = `:root[data-theme="${which}"]`;
  return selector
    .split(",")
    .map((s) => s.trim())
    .map((s) => (s.includes(":root") ? s.replace(/:root/g, root) : s === "html" ? `html[data-theme="${which}"]` : `${root} ${s}`))
    .join(", ");
}

function declarations(rule: CSSStyleRule, only?: Set<string>): string {
  const out: string[] = [];
  for (let i = 0; i < rule.style.length; i++) {
    const prop = rule.style[i];
    if (only && !only.has(prop)) continue;
    const pri = rule.style.getPropertyPriority(prop);
    out.push(`${prop}: ${rule.style.getPropertyValue(prop)}${pri ? " !important" : ""}`);
  }
  return out.join("; ");
}

function isDarkMedia(rule: CSSRule): rule is CSSMediaRule {
  return rule instanceof CSSMediaRule && /prefers-color-scheme:\s*dark/.test(rule.media.mediaText);
}

/** The override text for every loaded stylesheet. Exported for the headless gate. */
export function themeOverrides(): string {
  const dark: string[] = [];
  const light: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    if ((sheet.ownerNode as HTMLElement | null)?.id === STYLE_ID) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // a stylesheet from another origin cannot be read; the app has none
    }
    // Plain rules by selector, so the light override can restore what the dark block changes.
    const plain = new Map<string, CSSStyleRule[]>();
    for (const r of Array.from(rules)) if (r instanceof CSSStyleRule) plain.set(r.selectorText, [...(plain.get(r.selectorText) ?? []), r]);
    for (const r of Array.from(rules)) {
      if (!isDarkMedia(r)) continue;
      for (const inner of Array.from(r.cssRules)) {
        if (!(inner instanceof CSSStyleRule)) continue;
        dark.push(`${scope(inner.selectorText, "dark")} { ${declarations(inner)} }`);
        const props = new Set<string>();
        for (let i = 0; i < inner.style.length; i++) props.add(inner.style[i]);
        for (const p of plain.get(inner.selectorText) ?? []) {
          const text = declarations(p, props);
          if (text) light.push(`${scope(inner.selectorText, "light")} { ${text} }`);
        }
      }
    }
  }
  return [...light, ...dark].join("\n");
}

function rebuild() {
  if (typeof document === "undefined") return;
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ID;
    document.head.append(el);
  }
  const text = themeOverrides();
  if (el.textContent !== text) el.textContent = text;
  // Last in the head, so equal specificity resolves in its favour too.
  if (el !== document.head.lastElementChild) document.head.append(el);
}

let watching = false;
function watchSheets() {
  if (watching || typeof MutationObserver === "undefined") return;
  watching = true;
  new MutationObserver((records) => {
    for (const rec of records)
      for (const node of Array.from(rec.addedNodes)) {
        if (!(node instanceof HTMLElement) || node.id === STYLE_ID) continue;
        if (node instanceof HTMLLinkElement) node.addEventListener("load", rebuild, { once: true });
        else if (node instanceof HTMLStyleElement) rebuild();
      }
  }).observe(document.head, { childList: true });
  addEventListener("load", rebuild, { once: true });
}
