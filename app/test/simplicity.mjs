#!/usr/bin/env node
// Simplicity scan: counts the general profile rules of specs/simplicity-scan-spec.md (set
// 2026-11-23), sections 3 to 15, by the DOM method each section's "How to verify" names, for any
// page at any width. A measuring tool, not a gate yet: it exits 0 unless the script itself breaks.
// Sections 16 and 17 are not scored (no reference set).
//
//   node apps/caltrails/app/test/simplicity.mjs --url <page url> [--views <views.json | "name=url#hash,...">]
//        [--widths 360,390,1280] [--theme light|dark] [--out <dir>] [--no-motion-diff]
//        [--playwright <dir>] [--status-tokens <regex>]
//   node apps/caltrails/app/test/simplicity.mjs --html <file> [--html <file> ...] [same options]
//   node apps/caltrails/app/test/simplicity.mjs --url <app url> --drive <module.mjs> [--drive ...] [same options]
//
// --views     a JSON file ({"name": "url"} or [{"name", "url"}]) or an inline list. A relative URL
//             or a bare #hash resolves against --url. Without --views, --url is one view, "page".
// --drive     a module that reaches states no URL opens (taps, sheets, a recording). It exports
//               views = [{ name, run: async (page, env) => {...}, prepare?: async (page, env) => {...} }]
//             and may export context (options for browser.newContext, such as geolocation) and
//             setup: async (context, env) => {...} (init scripts, routes). One context per module,
//             so a region pack copied into OPFS stays for its views. Each view gets a fresh page;
//             run() leaves it in the state and returns when idle; the state is then measured at
//             each width and theme, calling prepare() first when given (a scroll a resize moves).
//             env = { url(path), base, out, widths, themes }. --views and --html still scan beside it.
// --widths    plain widths take the spec's heights (360x640, 390x844, 1280x800; 412x915 as the
//             gates use); any other width can carry its height, as 600x960.
// --theme     light, dark or a comma list of both; a named CalTrails theme goes through looks.mjs.
// --no-motion-diff  skips section 13's two screenshots three seconds apart.
// --playwright      folder holding Playwright, as gate-4-you.mjs takes it (or GATES_PLAYWRIGHT).
// --status-tokens   custom property names whose colours are status colours in section 15, as a
//             regex or a comma list of name parts (default: success, warn, error, danger, or a
//             whole "ok" segment of the name; CalTrails names its own problem and stop).
//
// Every URL view loads in a fresh page at each width, waits for idle, then is measured on first paint.
// Writes <out>/simplicity.json (every result) and <out>/simplicity.md (one table, then the
// offending elements of every WARN and FAIL).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SPEC = "specs/simplicity-scan-spec.md";
const SPEC_DATE = "2026-11-23";
const SECTIONS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const NOT_SCORED = "not scored (no reference set)";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const every = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
const BASE = opt("--url");
const OUT = resolve(opt("--out", join(tmpdir(), "caltrails-simplicity")));
const THEMES = opt("--theme", "light")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const THEME = THEMES.join(", ");
const DRIVES = every("--drive").map((f) => resolve(f));
const MOTION = !args.includes("--no-motion-diff");
const PLAYWRIGHT = opt("--playwright", process.env.GATES_PLAYWRIGHT ?? process.env.PLAYWRIGHT_DIR ?? `${process.cwd()}/node_modules/playwright`);
const TOKENS_ARG = opt("--status-tokens", "success|warn|error|danger|(?:^|[-_])ok(?:[-_]|$)");
const STATUS_TOKENS = /^[\w-]+(,[\w-]+)*$/.test(TOKENS_ARG) ? TOKENS_ARG.split(",").join("|") : TOKENS_ARG;
const HEIGHTS = { 360: 640, 390: 844, 412: 915, 1280: 800 };
const WIDTHS = opt("--widths", "360,390,1280")
  .split(",")
  .map((s) => {
    const [w, h] = s.trim().split("x").map(Number);
    return { w, h: h || HEIGHTS[w] || Math.round(w < 768 ? w * 2.16 : w * 0.625) };
  });

function readViews() {
  const views = every("--html").map((f) => ({ name: basename(f, extname(f)), url: pathToFileURL(resolve(f)).href }));
  const list = opt("--views");
  if (list) {
    const parsed = existsSync(list)
      ? JSON.parse(readFileSync(list, "utf8"))
      : list.split(",").map((p) => {
          const i = p.indexOf("=");
          return i > 0 ? { name: p.slice(0, i).trim(), url: p.slice(i + 1).trim() } : { name: p.trim(), url: p.trim() };
        });
    const entries = Array.isArray(parsed) ? parsed : Object.entries(parsed).map(([name, url]) => ({ name, url }));
    for (const v of entries) views.push({ name: v.name, url: BASE ? new URL(v.url, BASE).href : v.url });
  } else if (BASE && !DRIVES.length) views.push({ name: "page", url: BASE });
  return views;
}
const VIEWS = readViews();
if (!VIEWS.length && !DRIVES.length) {
  console.error("usage: node simplicity.mjs --url <page url> [--views ...] [--drive <module.mjs>] | --html <file> [--widths 360,390,1280] [--theme light,dark] [--out <dir>]");
  process.exit(2);
}

// ---- in the page: every count of sections 3 to 15 on first paint ------------------------------
function scan(opts) {
  const VW = innerWidth;
  const VH = innerHeight;
  const styleMemo = new Map();
  const boxMemo = new Map();
  const reachMemo = new Map();
  const cs = (el) => {
    let s = styleMemo.get(el);
    if (!s) styleMemo.set(el, (s = getComputedStyle(el)));
    return s;
  };
  const box = (el) => {
    let r = boxMemo.get(el);
    if (!r) boxMemo.set(el, (r = el.getBoundingClientRect()));
    return r;
  };
  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    else {
      const c = (el.getAttribute("class") || "").trim();
      if (c) s += "." + c.split(/\s+/).slice(0, 2).join(".");
    }
    const t = (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
    return t ? `${s} "${t.length > 40 ? t.slice(0, 40) + "..." : t}"` : s;
  };

  // Colours, normalised through a 1 px canvas so oklch, hex and rgb all compare as sRGB.
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const c2d = cv.getContext("2d", { willReadFrequently: true });
  const colourMemo = new Map();
  const rgba = (str) => {
    if (!str || str === "none" || str === "transparent") return null;
    if (colourMemo.has(str)) return colourMemo.get(str);
    c2d.fillStyle = "#010203";
    c2d.fillStyle = str;
    let out = null;
    if (c2d.fillStyle !== "#010203" || /^#010203$/i.test(str)) {
      c2d.clearRect(0, 0, 1, 1);
      c2d.fillRect(0, 0, 1, 1);
      const d = c2d.getImageData(0, 0, 1, 1).data;
      out = d[3] === 0 ? null : { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    }
    colourMemo.set(str, out);
    return out;
  };
  const hsl = (c) => {
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    return { h: (h + 360) % 360, s, l, d };
  };
  // Saturation above 0.2 (HSL), and enough chroma that a tinted near-white or near-black stays neutral.
  const accent = (c) => {
    if (!c || c.a < 0.1) return null;
    const x = hsl(c);
    return x.s > 0.2 && x.d >= 0.1 ? x : null;
  };
  const key = (c) => `rgb(${c.r}, ${c.g}, ${c.b})`;

  // Status colours: custom properties whose names say so, resolved where the page resolves them.
  // Done first, before anything is measured, because it adds and removes a probe.
  const statusRe = new RegExp(opts.statusTokens, "i");
  const tokenNames = new Set();
  const collect = (style) => {
    for (let i = 0; i < style.length; i++) if (style[i].startsWith("--") && statusRe.test(style[i].slice(2))) tokenNames.add(style[i]);
  };
  const walkRules = (rules) => {
    for (const rule of rules) {
      if (rule.style) collect(rule.style);
      if (rule.cssRules) walkRules(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walkRules(sheet.cssRules);
    } catch {
      /* a cross-origin sheet cannot be read */
    }
  }
  collect(document.documentElement.style);
  if (document.body) collect(document.body.style);
  const statusColours = [];
  if (tokenNames.size) {
    const wrap = document.createElement("div");
    wrap.style.cssText = "position:absolute;visibility:hidden;color:rgb(1, 2, 3)";
    const probe = document.createElement("i");
    wrap.append(probe);
    document.body.append(wrap);
    for (const name of tokenNames) {
      probe.style.color = `var(${name})`;
      const v = getComputedStyle(probe).color;
      const c = v === "rgb(1, 2, 3)" ? null : rgba(v);
      if (c) statusColours.push({ name, c });
    }
    wrap.remove();
  }
  const isStatus = (c) => statusColours.some((s) => Math.abs(s.c.r - c.r) + Math.abs(s.c.g - c.g) + Math.abs(s.c.b - c.b) <= 6);

  // Visibility. reach: on the view, maybe after scrolling (clipped only by overflow hidden or clip
  // up to the nearest scroller). shown: what intersects the viewport on first paint, after every
  // clipping ancestor.
  const rendered = (el) => {
    const r = box(el);
    return r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const clipRegion = (el, stopAtScroller) => {
    const c = { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };
    if (cs(el).position === "fixed") return c;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const s = cs(a);
      const cx = s.overflowX !== "visible";
      const cy = s.overflowY !== "visible";
      if (cx || cy) {
        if (stopAtScroller && /auto|scroll/.test(s.overflowX + s.overflowY)) break;
        const ar = box(a);
        if (cx) (c.l = Math.max(c.l, ar.left)), (c.r = Math.min(c.r, ar.right));
        if (cy) (c.t = Math.max(c.t, ar.top)), (c.b = Math.min(c.b, ar.bottom));
      }
      if (s.position === "fixed") break;
    }
    return c;
  };
  const cut = (r, c) => {
    const l = Math.max(r.left, c.l), t = Math.max(r.top, c.t), rr = Math.min(r.right, c.r), b = Math.min(r.bottom, c.b);
    return rr - l >= 1 && b - t >= 1 ? { l, t, r: rr, b } : null;
  };
  const VIEW = { l: 0, t: 0, r: VW, b: VH };
  const reach = (el) => {
    if (!reachMemo.has(el)) reachMemo.set(el, rendered(el) && !!cut(box(el), clipRegion(el, true)));
    return reachMemo.get(el);
  };
  const shown = (el) => {
    if (!rendered(el)) return null;
    const c = cut(box(el), clipRegion(el, false));
    return c && cut({ left: c.l, top: c.t, right: c.r, bottom: c.b }, VIEW);
  };
  const fullyIn = (r, el) => {
    const c = clipRegion(el, false);
    const l = Math.max(c.l, 0), t = Math.max(c.t, 0), rr = Math.min(c.r, VW), b = Math.min(c.b, VH);
    return r.width > 0 && r.left >= l - 1 && r.top >= t - 1 && r.right <= rr + 1 && r.bottom <= b + 1;
  };

  // An open modal layer (a sheet, a full-screen page over a tab) makes everything outside it inert
  // and covered or dimmed, so the view is that layer: every count but §7 reads only the topmost one
  // (the last whose centre point lands inside it).
  const SKIP = /^(script|style|noscript|template|title|head|meta|link)$/i;
  const MODAL = "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]";
  let topModal = null;
  const modals = [...document.querySelectorAll(MODAL)].filter((m) => shown(m));
  for (const m of modals) {
    const s = shown(m);
    const hit = document.elementFromPoint((s.l + s.r) / 2, (s.t + s.b) / 2);
    if (hit && m.contains(hit)) topModal = m;
  }
  topModal ??= modals.at(-1) ?? null;
  const SCOPE = topModal ?? document.body;
  const live = [SCOPE, ...SCOPE.querySelectorAll("*")].filter((el) => !SKIP.test(el.tagName) && reach(el));
  const texts = [];
  const tw = document.createTreeWalker(SCOPE, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const p = n.parentElement;
    if (n.textContent.trim() && p && !SKIP.test(p.tagName) && reach(p)) texts.push(n);
  }
  const out = {};

  // §3 One primary action: visible buttons and links with a saturated, non-neutral fill, grouped
  // by fill; the group with the largest summed area is primary and must hold one element.
  const ACTIONS = "button, a[href], [role=button], [role=link], input[type=submit], input[type=button], input[type=reset]";
  const fills = new Map();
  for (const el of live) {
    if (!el.matches(ACTIONS)) continue;
    // The selected segment of a choice group states what is chosen; it is not an action.
    if (el.matches('[aria-pressed="true"], [aria-selected="true"], [aria-current]') && el.parentElement && el.parentElement.querySelectorAll(":scope > button, :scope > [role=button], :scope > [role=tab]").length > 1) continue;
    const c = rgba(cs(el).backgroundColor);
    if (!accent(c) || c.a < 0.5) continue;
    const r = box(el);
    const g = fills.get(key(c)) ?? { fill: key(c), area: 0, els: [] };
    g.area += r.width * r.height;
    g.els.push(el);
    fills.set(key(c), g);
  }
  const fillGroups = [...fills.values()].sort((a, b) => b.area - a.area);
  const primary = fillGroups[0]?.els[0] ?? null;
  out[3] = {
    count: fillGroups[0]?.els.length ?? 0,
    detail: fillGroups.length ? fillGroups.map((g) => `${g.fill} x${g.els.length}`).join(", ") : "no filled action",
    items: (fillGroups[0]?.els ?? []).map(desc),
  };

  // §4 Top-level groups in the viewport: children of the main landmark, or of the open modal layer
  // (through lone wrappers), with their own background, border or shadow, or a gap above at least
  // twice the largest gap inside. Persistent chrome counts as one group together, when it is not
  // covered.
  const CHROME = "header, nav, footer, [role=banner], [role=navigation], [role=contentinfo], [role=tablist]";
  const landmark = topModal ? null : ([...document.querySelectorAll("main, [role=main]")].find(reach) ?? null);
  const chrome = new Set();
  const pinned = (el) => /^(fixed|sticky)$/.test(cs(el).position);
  const root4 = topModal ?? landmark ?? document.body;
  let container = root4;
  let kids = [];
  for (;;) {
    kids = [];
    for (const k of container.children) {
      if (SKIP.test(k.tagName) || !reach(k)) continue;
      if (pinned(k) || (!landmark && !topModal && k.matches(CHROME))) chrome.add(k);
      else kids.push(k);
    }
    if (kids.length === 1 && kids[0].children.length) container = kids[0];
    else break;
  }
  if (landmark || topModal)
    for (const el of document.body.querySelectorAll("*"))
      if (!root4.contains(el) && !el.contains(root4) && reach(el) && (el.matches(CHROME) || (pinned(el) && el.parentElement === document.body))) chrome.add(el);
  const ownBox = (el) => {
    const s = cs(el);
    if (rgba(s.backgroundColor) || s.backgroundImage !== "none") return "background";
    for (const side of ["Top", "Right", "Bottom", "Left"])
      if (parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== "none" && rgba(s[`border${side}Color`])) return "border";
    if (s.boxShadow !== "none") return "shadow";
    return null;
  };
  const cbox = box(container);
  let prevBottom = cbox.top + parseFloat(cs(container).borderTopWidth) + parseFloat(cs(container).paddingTop);
  const groups = [];
  let loose = 0;
  for (const k of kids) {
    const r = box(k);
    let why = ownBox(k);
    if (!why) {
      const inner = [...k.children].filter((x) => !SKIP.test(x.tagName) && reach(x)).map(box).sort((a, b) => a.top - b.top);
      if (inner.length >= 2) {
        let gap = 0;
        for (let i = 1; i < inner.length; i++) gap = Math.max(gap, inner[i].top - inner[i - 1].bottom);
        const above = r.top - prevBottom;
        if (above > 0 && above >= 2 * gap) why = `gap ${Math.round(above)} px`;
      }
    }
    prevBottom = r.bottom;
    if (!shown(k)) continue;
    if (why) groups.push(`${desc(k)} (${why})`);
    else loose++;
  }
  // Chrome counts when its centre is not under another layer.
  const chromeShown = [...chrome].some((el) => {
    const s = shown(el);
    const hit = s && document.elementFromPoint((s.l + s.r) / 2, (s.t + s.b) / 2);
    return !!hit && (el === hit || el.contains(hit));
  });
  out[4] = {
    count: groups.length + (chromeShown ? 1 : 0),
    detail: `${groups.length} in ${topModal ? "the open layer" : landmark ? "main" : "body"}${container !== root4 ? ` (through ${desc(container).split(" ")[0]})` : ""}${chromeShown ? " + chrome" : ""}${loose ? `, ${loose} loose` : ""}`,
    items: groups,
  };

  // §5 Options in a choice set, visible without scrolling: radio groups, open selects, option
  // grids, menus. Over 7 and neither grouped nor searchable warns. A numeric keypad is exempt.
  const SEARCH = "input[type=search], [role=searchbox], [role=combobox], input[placeholder*=search i], input[aria-label*=search i], input[placeholder*=filter i], input[placeholder*=find i]";
  const SETS = "[role=radiogroup], [role=listbox], [role=menu]";
  const sets = [];
  const pushSet = (kind, holder, options, n) => {
    const vis = options.filter((o) => shown(o));
    const count = n ?? vis.length;
    if (!count) return;
    const labels = vis.map((o) => (o.innerText || o.value || o.getAttribute("aria-label") || "").trim());
    const keypad = labels.filter((t) => /^\d$/.test(t)).length >= 8;
    // Grouped means split under two or more headings or groups; one heading only names the set.
    const grouped = holder.querySelectorAll("[role=group], optgroup, h2, h3, h4, h5, h6, [role=separator]").length >= 2;
    const scope = holder.closest("form, fieldset, section, [role=dialog], [aria-modal=true]") ?? holder.parentElement ?? holder;
    sets.push({ kind, el: desc(holder), n: count, keypad, grouped, searchable: !!scope.querySelector(SEARCH) });
  };
  const radios = new Map();
  for (const r of SCOPE.querySelectorAll("input[type=radio]")) {
    if (r.closest(SETS)) continue;
    const k = r.name ? `${r.form?.id ?? ""}|${r.name}` : r;
    if (!radios.has(k)) radios.set(k, []);
    radios.get(k).push(r);
  }
  for (const list of radios.values())
    pushSet("radio", list[0].closest("fieldset") ?? list[0].parentElement, list.map((r) => (r.labels?.[0] && reach(r.labels[0]) ? r.labels[0] : r)));
  for (const el of SCOPE.querySelectorAll(SETS)) {
    if (!reach(el)) continue;
    const options = [...el.querySelectorAll("[role=radio], input[type=radio], [role=option], [role^=menuitem]")].filter((o) => o.closest(SETS) === el);
    pushSet(el.getAttribute("role"), el, options);
  }
  for (const s of SCOPE.querySelectorAll("select")) if ((s.multiple || s.size > 1) && shown(s)) pushSet("select", s, [s], Math.min(s.options.length, s.size || 4));
  const CHOICE = "button, [role=option], [role=radio], [role=menuitemradio], [aria-pressed], [aria-checked], label";
  const TOGGLE = "[aria-pressed], [aria-checked], [role=option], [role=radio], [role=menuitemradio]";
  const parents = new Set();
  for (const el of live) {
    const p = el.parentElement;
    if (!p || parents.has(p) || !el.matches(CHOICE)) continue;
    parents.add(p);
    if (p.closest(SETS)) continue;
    const opts2 = [...p.children].filter((k) => reach(k));
    if (opts2.length < 3 || !opts2.every((k) => k.matches(CHOICE))) continue;
    const rows = new Set(opts2.map((k) => Math.round(box(k).top))).size;
    const cols = new Set(opts2.map((k) => Math.round(box(k).left))).size;
    if (opts2.every((k) => k.matches(TOGGLE)) || (rows >= 2 && cols >= 2)) pushSet("grid", p, opts2);
  }
  const counted = sets.filter((s) => !s.keypad);
  out[5] = {
    count: counted.reduce((m, s) => Math.max(m, s.n), 0),
    detail: counted.length ? `${counted.length} set${counted.length > 1 ? "s" : ""}, largest ${counted.reduce((m, s) => Math.max(m, s.n), 0)}` : "no choice set",
    items: counted.filter((s) => s.n > 7 && !s.grouped && !s.searchable).map((s) => `${s.el} (${s.kind}, ${s.n} options)`),
  };

  // §6 Decisions: fieldsets plus inputs outside a fieldset (a radio or checkbox group by name counts once).
  const FIELD = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea";
  const fieldsets = [...SCOPE.querySelectorAll("fieldset")].filter((f) => reach(f) && !f.parentElement?.closest("fieldset"));
  const looseFields = new Map();
  for (const f of SCOPE.querySelectorAll(FIELD)) {
    if (f.closest("fieldset")) continue;
    if (!reach(f) && !(f.labels?.[0] && reach(f.labels[0]))) continue;
    const k = /^(radio|checkbox)$/.test(f.type) && f.name ? `${f.type}:${f.name}` : f;
    if (!looseFields.has(k)) looseFields.set(k, f);
  }
  out[6] = {
    count: fieldsets.length + looseFields.size,
    detail: `${fieldsets.length} fieldset${fieldsets.length === 1 ? "" : "s"}, ${looseFields.size} loose input${looseFields.size === 1 ? "" : "s"}`,
    items: [...fieldsets, ...looseFields.values()].map(desc),
  };

  // §7 Disclosure depth: details, [aria-expanded] controls, [role=menu] and sheets, nested in the
  // containers they open. Sheets shown at once count as that many levels.
  const SHEET = "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]";
  const opened = new Set();
  for (const c of document.querySelectorAll('[aria-expanded="true"][aria-controls]'))
    for (const id of c.getAttribute("aria-controls").split(/\s+/)) {
      const t = document.getElementById(id);
      if (t) opened.add(t);
    }
  const isLevel = (a) => (a.tagName === "DETAILS" && a.open) || a.matches("[role=menu]") || a.matches(SHEET) || opened.has(a);
  let depth = 0;
  let deepest = null;
  for (const n of document.querySelectorAll(`summary, [aria-expanded], [role=menu], ${SHEET}`)) {
    if (!reach(n)) continue;
    let level = 1;
    for (let a = n.parentElement; a; a = a.parentElement) {
      if (n.tagName === "SUMMARY" && a === n.parentElement && a.tagName === "DETAILS") continue;
      if (isLevel(a)) level++;
    }
    if (level > depth) (depth = level), (deepest = n);
  }
  const sheets = [...document.querySelectorAll(SHEET)].filter(reach).length;
  out[7] = {
    count: Math.max(depth, sheets),
    detail: depth || sheets ? `deepest ${deepest ? desc(deepest).split(" ")[0] : "sheet"}, ${sheets} sheet${sheets === 1 ? "" : "s"} open` : "no disclosure",
    items: deepest ? [desc(deepest)] : [],
  };

  // §8 The primary action and the key figure fully inside the viewport on first paint. The key
  // figure is [data-key-figure], else the largest numeric text node.
  const NUM = /^[^\p{L}\d]{0,3}\d[\d\s.,:/]*(?:%|\s?\p{L}{1,4}\.?)?$/u;
  let figure = null;
  const marked = [...SCOPE.querySelectorAll("[data-key-figure]")].find(reach);
  if (marked) figure = { how: "data-key-figure", label: desc(marked), r: box(marked), el: marked };
  else {
    let best = -1;
    for (const n of texts) {
      const t = n.textContent.trim();
      if (!NUM.test(t)) continue;
      const rg = document.createRange();
      rg.selectNodeContents(n);
      const r = rg.getBoundingClientRect();
      const score = parseFloat(cs(n.parentElement).fontSize) * 1e6 + r.width * r.height;
      if (score > best) (best = score), (figure = { how: "largest number", label: `"${t.slice(0, 40)}" in ${desc(n.parentElement).split(" ")[0]}`, r, el: n.parentElement });
    }
  }
  // A scrolled view (a state reached by scrolling a long page to a later section) is judged on
  // first paint only: its first paint is the unscrolled view of the same page, scanned on its own.
  const scrolled = scrollY > 1 || [...document.querySelectorAll("*")].some((e) => e.scrollTop > 1 && e.scrollHeight > e.clientHeight && shown(e));
  const missing = [];
  if (!scrolled && primary && !fullyIn(box(primary), primary)) missing.push(`primary ${desc(primary)} (top ${Math.round(box(primary).top)} px)`);
  if (!scrolled && figure && !fullyIn(figure.r, figure.el)) missing.push(`key figure ${figure.label} (top ${Math.round(figure.r.top)} px)`);
  out[8] = {
    count: missing.length,
    detail: scrolled ? "scrolled view, judged on first paint of the unscrolled view" : `primary ${primary ? desc(primary).split(" ")[0] : "none"}, key figure ${figure ? `${figure.label} by ${figure.how}` : "none"}`,
    items: missing,
  };

  // §9 Interactive targets in the viewport; a numeric keypad counts as one.
  const TARGETS = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [tabindex]:not([tabindex="-1"])';
  const padMemo = new Map();
  const keypadOf = (el) => {
    for (let a = el.parentElement, i = 0; a && i < 2; a = a.parentElement, i++) {
      if (!padMemo.has(a)) padMemo.set(a, [...a.querySelectorAll("button, [role=button]")].filter((b) => /^\d$/.test((b.textContent || "").trim())).length >= 8);
      if (padMemo.get(a)) return a;
    }
    return null;
  };
  const targets = new Map();
  for (const el of live) {
    if (!el.matches(TARGETS) || !shown(el)) continue;
    const k = keypadOf(el) ?? el;
    if (!targets.has(k)) targets.set(k, el);
  }
  out[9] = { count: targets.size, detail: `${targets.size} in the viewport`, items: [...targets.keys()].map(desc) };

  // §10 Labels within 16 px of their control (label or aria-labelledby target, box to box).
  const far = [];
  const unlabelled = [];
  for (const f of SCOPE.querySelectorAll(FIELD)) {
    if (!reach(f)) continue;
    const labels = [...(f.labels ?? [])];
    for (const id of (f.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)) {
      const l = document.getElementById(id);
      if (l) labels.push(l);
    }
    const vis = labels.filter((l) => reach(l) && (l.textContent || "").trim());
    if (!vis.length) {
      unlabelled.push(desc(f));
      continue;
    }
    const fr = box(f);
    let gap = Infinity;
    for (const l of vis) {
      if (l.contains(f)) {
        gap = 0;
        break;
      }
      const lr = box(l);
      const dx = Math.max(0, lr.left - fr.right, fr.left - lr.right);
      const dy = Math.max(0, lr.top - fr.bottom, fr.top - lr.bottom);
      gap = Math.min(gap, Math.hypot(dx, dy));
    }
    if (gap > 16) far.push(`${desc(f)} (label ${Math.round(gap)} px away)`);
  }
  out[10] = {
    count: far.length,
    detail: `${far.length} label${far.length === 1 ? "" : "s"} over 16 px${unlabelled.length ? `, ${unlabelled.length} control${unlabelled.length === 1 ? "" : "s"} with no visible label` : ""}`,
    items: far,
    unlabelled,
  };

  // §11 Say it once: visible text normalised (case, spaces, number formatting); any string of three
  // or more words, or any figure, in two places fails. Table cells are exempt, and so is a heading
  // that a link or tab names.
  const blockOf = (el) => {
    let b = el;
    while (b.parentElement && /^(inline|contents)$/.test(cs(b).display)) b = b.parentElement;
    return b;
  };
  const blockText = new Map();
  for (const n of texts) {
    const b = blockOf(n.parentElement);
    blockText.set(b, (blockText.get(b) ?? "") + n.textContent);
  }
  const norm = (s) =>
    s
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[‐-―−]/g, "-")
      .replace(/\s+/g, " ")
      .replace(/(\d),(?=\d{3}\b)/g, "$1")
      .replace(/(\d)\.0+\b/g, "$1")
      .trim();
  const HEADING = "h1, h2, h3, h4, h5, h6, [role=heading]";
  const GRAPHIC = ".you-chart, .you-profile, .profile, .rc-axis, svg";
  const NAMING = "nav, [role=navigation], [role=tablist], [role=tab], a[href]";
  const phrases = new Map();
  const figures = new Map();
  const note = (map, k, b) => {
    if (!map.has(k)) map.set(k, []);
    if (!map.get(k).includes(b)) map.get(k).push(b);
  };
  for (const [b, raw] of blockText) {
    if (b.closest("td, th") || keypadOf(b)) continue;
    const t = norm(raw).replace(/[.!?:;,]+$/, "");
    if (!t) continue;
    for (const s of new Set([t, ...t.split(/(?<=[.!?])\s+/)])) {
      const u = s.replace(/[.!?:;,]+$/, "").trim();
      if (u.split(" ").length >= 3) note(phrases, u, b);
    }
    // A duration ("1 h 12 min") is one measure that two different hikes share by coincidence, so
    // its parts are not figures.
    for (const f of t.replace(/\d+\s*h(?:\s*\d+\s*min)?\b|\d+\s*min\b/g, " ").match(/\d[\d.,:]*\d|\d/g) ?? []) if (f.replace(/\D/g, "").length >= 2 || /\d[.,]\d/.test(f)) note(figures, f, b);
  }
  const dups = [];
  for (const [u, bs] of [...phrases, ...figures]) {
    if (bs.length < 2) continue;
    if (bs.some((b) => b.closest(HEADING)) && bs.some((b) => b.closest(NAMING))) continue;
    // Spec 11 exempts repeated column values. The same extends to the members of one repeated
    // collection (cards, rows, chips that share a class), and to the labels a chart draws on its
    // own axes, which are part of the picture and not a second statement.
    const klass = (b) => (b.getAttribute("class") || "").trim().split(/\s+/).sort().join(" ");
    const keep = bs.filter((b) => !b.closest(GRAPHIC));
    if (keep.length < 2) continue;
    // Members of one list: each occurrence sits in a different li or tr of the same list.
    const item = (b) => b.closest("li, tr");
    const items = keep.map(item);
    const sameList = items.every(Boolean) && new Set(items).size === items.length && items.every((i) => i.parentElement === items[0].parentElement);
    if (sameList) continue;
    if (keep.every((b) => klass(b) && klass(b) === klass(keep[0]))) continue;
    // A figure inside a ratio ("9.7 of 50 mi") states progress, and one inside running prose is a
    // mention; neither is a second copy of a data value. A name on a control is a label (section 10).
    const isFigure = /^[\d.,:]+$/.test(u);
    if (/^(19|20)\d\d$/.test(u)) continue; // the year inside dates
    const MONTH = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/;
    if (isFigure && /^\d{1,2}$/.test(u) && keep.some((b) => MONTH.test((blockText.get(b) ?? "").toLowerCase()))) continue; // the day inside dates
    // A record or summary that opens a hike (data-hike) points at that hike's own row below.
    if (isFigure && keep.some((b) => b.closest("[data-hike]")) && keep.length === 2) continue;
    if (isFigure && keep.some((b) => /\d\s+of\s+\d/.test(blockText.get(b) ?? "") || (blockText.get(b) ?? "").trim().split(/\s+/).length > 12)) continue;
    if (!isFigure && keep.every((b) => b.closest("button, a[href], [role=button]"))) continue;
    dups.push(`"${u.slice(0, 60)}" x${bs.length} (${bs.slice(0, 2).map((b) => desc(b).split(" ")[0]).join(", ")})`);
  }
  out[11] = { count: dups.length, detail: `${dups.length} repeated`, items: dups };

  // §12 Body paragraphs: characters divided by rendered lines (Range.getClientRects, word by word as
  // audit.mjs groups them), and every wrapped line holding five words or more.
  const BODY = "p, li, blockquote, figcaption, [role=paragraph]";
  const NOT_BODY = "h1, h2, h3, h4, h5, h6, label, legend, th, td, button, summary, nav, [role=navigation], [role=tablist], [role=menu], [role=button]";
  const sameLine = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top);
  const paras = [];
  for (const p of document.querySelectorAll(BODY)) {
    if (!reach(p) || p.closest(NOT_BODY) || p.querySelector(BODY)) continue;
    const only = p.children.length === 1 ? p.firstElementChild : null;
    if (only && only.matches("a, button") && only.textContent.trim() === p.textContent.trim()) continue;
    const lines = [];
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.parentElement || !reach(n.parentElement)) continue;
      const re = /\S+/g;
      let m;
      while ((m = re.exec(n.textContent))) {
        const rg = document.createRange();
        rg.setStart(n, m.index);
        rg.setEnd(n, m.index + m[0].length);
        const r = rg.getClientRects()[0];
        if (!r) continue;
        // Words in different blocks (a label stacked over its value) never share a line.
        const blk = blockOf(n.parentElement);
        const line = lines.find((l) => l.blk === blk && sameLine(l, r));
        if (line) (line.n += 1), (line.chars += m[0].length + 1);
        else lines.push({ blk, top: r.top, bottom: r.bottom, n: 1, chars: m[0].length });
      }
    }
    if (!lines.length) continue;
    const chars = p.textContent.replace(/\s+/g, " ").trim().length;
    paras.push({ el: desc(p), per: chars / lines.length, longest: Math.max(...lines.map((l) => l.chars)), lines: lines.length, short: [...new Set(lines.map((l) => l.blk))].flatMap((b) => {
      const mine = lines.filter((l) => l.blk === b);
      return mine.length > 1 ? mine.filter((l) => l.n < 5).map((l) => l.n) : [];
    }) });
  }
  // Judged on the longest line, never below the spec's average: a wrapped paragraph's short last
  // line pulls the average under the cap while its full lines run past it.
  const perMax = paras.reduce((m, p) => Math.max(m, p.per), 0);
  const longMax = paras.reduce((m, p) => Math.max(m, p.longest), 0);
  out[12] = {
    count: longMax,
    detail: `${paras.length} paragraph${paras.length === 1 ? "" : "s"}, longest line ${longMax} characters, widest average ${Math.round(perMax)}, ${paras.filter((p) => p.short.length).length} with a line under five words`,
    long: paras.filter((p) => p.longest > 80).map((p) => `${p.el} (longest line ${p.longest}, average ${Math.round(p.per)})`),
    near: paras.filter((p) => p.longest > 75 && p.longest <= 80).map((p) => `${p.el} (longest line ${p.longest})`),
    short: paras.filter((p) => p.short.length).map((p) => `${p.el} (lines of ${p.short.join(", ")} words)`),
  };

  // §13 Motion: marquee, autoplaying video, SVG animation that repeats forever, and infinite
  // animations outside [role=progressbar] or [aria-busy=true].
  // A running clock (the recording timer, the time of day, an ETA) is data, not motion.
  const EXEMPT = '[role=progressbar], [aria-busy="true"], [data-clock], time, .live-time';
  const movers = new Map();
  for (const a of document.getAnimations()) {
    const t = a.effect?.target;
    const timing = a.effect?.getComputedTiming?.();
    if (!t || !timing || timing.iterations !== Infinity || a.playState !== "running" || !SCOPE.contains(t) || t.closest(EXEMPT) || !reach(t)) continue;
    movers.set(t, `${desc(t)} (${a.animationName ?? "animation"}, infinite)`);
  }
  for (const el of live) {
    const s = cs(el);
    if (!movers.has(el) && s.animationName !== "none" && /infinite/.test(s.animationIterationCount) && /running/.test(s.animationPlayState) && !el.closest(EXEMPT))
      movers.set(el, `${desc(el)} (${s.animationName}, infinite)`);
  }
  for (const el of SCOPE.querySelectorAll("marquee, video[autoplay], animate[repeatCount=indefinite], animateTransform[repeatCount=indefinite], animateMotion[repeatCount=indefinite]"))
    if (!el.closest(EXEMPT) && !movers.has(el)) movers.set(el, desc(el));
  out[13] = { count: movers.size, items: [...movers.values()], exempt: [...document.querySelectorAll(EXEMPT)].map(shown).filter(Boolean) };

  // §14 Font sizes (within 1 px are one) and weights of every visible text.
  const sizeUse = new Map();
  const weightUse = new Map();
  const tally = (el) => {
    const s = cs(el);
    const z = Math.round(parseFloat(s.fontSize) * 100) / 100;
    if (!sizeUse.has(z)) sizeUse.set(z, { n: 0, el });
    sizeUse.get(z).n++;
    if (!weightUse.has(s.fontWeight)) weightUse.set(s.fontWeight, { n: 0, el });
    weightUse.get(s.fontWeight).n++;
  };
  for (const n of texts) tally(n.parentElement);
  for (const f of SCOPE.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=hidden]), textarea"))
    if (reach(f) && (f.value || f.placeholder)) tally(f);
  const sizeClusters = [];
  for (const z of [...sizeUse.keys()].sort((a, b) => a - b)) {
    const c = sizeClusters.at(-1);
    if (c && z - c.from <= 1) (c.to = z), (c.n += sizeUse.get(z).n);
    else sizeClusters.push({ from: z, to: z, n: sizeUse.get(z).n, el: sizeUse.get(z).el });
  }
  const weights = [...weightUse.keys()].sort((a, b) => a - b);
  out[14] = {
    sizes: sizeClusters.length,
    weights: weights.length,
    detail: `sizes ${sizeClusters.map((c) => (c.from === c.to ? c.from : `${c.from} to ${c.to}`)).join(", ")} px; weights ${weights.join(", ")}`,
    rare: [...sizeClusters].sort((a, b) => a.n - b.n).map((c) => `${c.from} px, ${c.n} text${c.n === 1 ? "" : "s"}: ${desc(c.el)}`),
    rareWeights: weights.map((w) => [w, weightUse.get(w)]).sort((a, b) => a[1].n - b[1].n).map(([w, u]) => `weight ${w}, ${u.n} text${u.n === 1 ? "" : "s"}: ${desc(u.el)}`),
  };

  // §15 Accent hues: fills and text colours with saturation above 0.2, status tokens dropped,
  // clustered 30 degrees wide.
  const textEls = new Set(texts.map((n) => n.parentElement));
  const hues = [];
  const take = (el, what, value) => {
    const c = rgba(value);
    const x = accent(c);
    if (x && !isStatus(c)) hues.push({ h: x.h, what, colour: key(c), el });
  };
  for (const el of live) {
    const s = cs(el);
    take(el, "fill", s.backgroundColor);
    if (textEls.has(el)) take(el, "text", s.color);
    if (el instanceof SVGGeometryElement || el.tagName === "text") {
      if (s.fill !== "none") take(el, "svg fill", s.fill);
      if (s.stroke !== "none") take(el, "svg stroke", s.stroke);
    }
  }
  hues.sort((a, b) => a.h - b.h);
  const hueClusters = [];
  for (const x of hues) {
    const c = hueClusters.at(-1);
    if (c && x.h - c.from <= 30) c.items.push(x);
    else hueClusters.push({ from: x.h, items: [x] });
  }
  if (hueClusters.length > 1 && hueClusters[0].items.at(-1).h + 360 - hueClusters.at(-1).from <= 30) hueClusters[0].items.push(...hueClusters.pop().items);
  out[15] = {
    count: hueClusters.length,
    detail: `${hueClusters.length} accent hue${hueClusters.length === 1 ? "" : "s"}${statusColours.length ? `; status tokens dropped: ${statusColours.map((s) => s.name).join(", ")}` : ""}`,
    items: hueClusters.map((c) => `hue ${Math.round(c.items[0].h)}: ${c.items[0].colour} ${c.items[0].what} of ${desc(c.items[0].el)} (${c.items.length} use${c.items.length === 1 ? "" : "s"})`),
  };
  return { title: document.title, viewport: [VW, VH], scrollHeight: document.documentElement.scrollHeight, scope: topModal ? desc(topModal).split(" ")[0] : null, sections: out };
}

// ---- in a blank page: two screenshots compared in 8 px cells, changed cells joined into regions --
async function diffShots([a, b, cell, exempt]) {
  const load = (s) =>
    new Promise((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error("screenshot did not decode"));
      i.src = `data:image/png;base64,${s}`;
    });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const w = Math.min(ia.naturalWidth, ib.naturalWidth);
  const h = Math.min(ia.naturalHeight, ib.naturalHeight);
  const pixels = (img) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    return x.getImageData(0, 0, w, h).data;
  };
  const pa = pixels(ia);
  const pb = pixels(ib);
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  const hit = new Uint8Array(cols * rows);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (Math.abs(pa[i] - pb[i]) > 24 || Math.abs(pa[i + 1] - pb[i + 1]) > 24 || Math.abs(pa[i + 2] - pb[i + 2]) > 24) hit[((y / cell) | 0) * cols + ((x / cell) | 0)] = 1;
    }
  for (const e of exempt)
    for (let cy = Math.max(0, Math.floor(e.t / cell)); cy <= Math.min(rows - 1, Math.floor((e.b - 1) / cell)); cy++)
      for (let cx = Math.max(0, Math.floor(e.l / cell)); cx <= Math.min(cols - 1, Math.floor((e.r - 1) / cell)); cx++) hit[cy * cols + cx] = 0;
  const seen = new Uint8Array(cols * rows);
  const regions = [];
  for (let s = 0; s < hit.length; s++) {
    if (!hit[s] || seen[s]) continue;
    const stack = [s];
    seen[s] = 1;
    let l = Infinity, t = Infinity, r = -1, bt = -1;
    while (stack.length) {
      const k = stack.pop();
      const cx = k % cols;
      const cy = (k / cols) | 0;
      l = Math.min(l, cx), t = Math.min(t, cy), r = Math.max(r, cx), bt = Math.max(bt, cy);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const j = ny * cols + nx;
          if (hit[j] && !seen[j]) (seen[j] = 1), stack.push(j);
        }
    }
    regions.push({ x: l * cell, y: t * cell, w: (r - l + 1) * cell, h: (bt - t + 1) * cell });
  }
  return regions;
}

// ---- status per the spec's wording: MUST fails, SHOULD warns ------------------------------------
const rule = (status, count, detail, offenders = []) => ({ status, count, detail, offenders: offenders.slice(0, 3), more: Math.max(0, offenders.length - 3) });
function judge(s, motion, width) {
  const r = {};
  r[3] = rule(s[3].count > 1 ? "fail" : "pass", s[3].count, s[3].detail, s[3].count > 1 ? s[3].items : []);
  r[4] = rule(s[4].count > 5 ? "fail" : "pass", s[4].count, `${s[4].detail}; cap 5`, s[4].count > 5 ? s[4].items : []);
  r[5] = rule(s[5].items.length ? "warn" : "pass", s[5].count, `${s[5].detail}; over 7 should be grouped or searchable`, s[5].items);
  r[6] = rule("info", s[6].count, `${s[6].detail}; general profile asks one cluster per task view, not counted further by DOM`, s[6].items);
  r[7] = rule(s[7].count > 2 ? "fail" : "pass", s[7].count, `${s[7].detail}; cap 2`, s[7].count > 2 ? s[7].items : []);
  r[8] = rule(s[8].count ? "fail" : "pass", s[8].count, s[8].detail, s[8].items);
  const cap9 = width < 768 ? 12 : 24;
  r[9] = rule(s[9].count > cap9 ? "warn" : "pass", s[9].count, `${s[9].detail}; provisional cap ${cap9} (warn only until the reference set is scored)`, s[9].count > cap9 ? s[9].items : []);
  r[10] = rule(s[10].count ? "fail" : "pass", s[10].count, s[10].detail, s[10].items);
  r[11] = rule(s[11].count ? "fail" : "pass", s[11].count, s[11].detail, s[11].items);
  const f12 = [...s[12].long, ...s[12].short];
  r[12] = rule(f12.length ? "fail" : s[12].near.length ? "warn" : "pass", s[12].count, `${s[12].detail}; cap 80, aim 75`, f12.length ? f12 : s[12].near);
  const regions = motion ? motion.length : 0;
  r[13] = rule(
    s[13].count + regions ? "fail" : "pass",
    s[13].count + regions,
    `${s[13].count} looping in the DOM; ${motion ? `${regions} changed region${regions === 1 ? "" : "s"} in 3 s with no input` : "screenshot diff skipped"}`,
    [...s[13].items, ...(motion ?? []).map((m) => `changed region ${m.w}x${m.h} at ${m.x},${m.y}${m.el ? ` over ${m.el}` : ""}`)],
  );
  const over14 = s[14].sizes > 4 || s[14].weights > 2;
  r[14] = rule(over14 ? "warn" : "pass", `${s[14].sizes}/${s[14].weights}`, `${s[14].detail}; caps 4 sizes and 2 weights`, over14 ? [...(s[14].sizes > 4 ? s[14].rare : []), ...(s[14].weights > 2 ? s[14].rareWeights : [])] : []);
  r[15] = rule(s[15].count > 1 ? "warn" : "pass", s[15].count, `${s[15].detail}; cap 1`, s[15].count > 1 ? s[15].items : []);
  r[16] = { status: "not scored", detail: NOT_SCORED };
  r[17] = { status: "not scored", detail: NOT_SCORED };
  return r;
}

// ---- the run ----------------------------------------------------------------------------------
const { chromium } = await import(PLAYWRIGHT.endsWith(".mjs") ? resolve(PLAYWRIGHT) : join(PLAYWRIGHT, "index.mjs"));
const isNamed = (t) => t !== "light" && t !== "dark";
const looks = DRIVES.length || THEMES.some(isNamed) ? await import("./looks.mjs") : null;
if (DRIVES.length && !BASE) {
  console.error("--drive needs --url, the app the driver modules navigate");
  process.exit(2);
}
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const diffPage = MOTION ? await browser.newPage() : null;

// Idle as the gates wait for it: network idle (gate.mjs), fonts, then the CalTrails hooks the
// headless gates settle on when the page has them (You tab idle, its maps, the Map tab's map once
// it exists, the Explore map, the live map), each capped.
async function settle(page) {
  try {
    await page.waitForLoadState("networkidle", { timeout: 5000 });
  } catch {
    /* a page that polls never goes network idle */
  }
  await page.evaluate(async () => {
    const cap = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
    const idleMap = (map) =>
      map && map.getContainer().getClientRects().length && (!map.loaded() || !map.areTilesLoaded()) ? new Promise((r) => map.once("idle", r)) : null;
    await cap(document.fonts?.ready, 5000);
    if (window.__sbYou?.idle) await cap(window.__sbYou.idle(), 10000);
    if (window.__sbYouMapsIdle) await cap(window.__sbYouMapsIdle(), 10000);
    if (window.__sb?.mapReady) {
      const handle = await Promise.race([window.__sb.mapReady, new Promise((r) => setTimeout(() => r(null), 50))]);
      if (handle?.map) await cap(idleMap(handle.map), 10000);
    }
    if (window.__sb?.exploreMap) {
      try {
        await cap(idleMap(window.__sb.exploreMap()), 10000);
      } catch {
        /* no Explore map yet */
      }
    }
    if (window.__sb?.live?.mapIdle) await cap(window.__sb.live.mapIdle(), 5000);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(250);
}

async function measure(page, base) {
  const m = await page.evaluate(scan, { statusTokens: STATUS_TOKENS });
  const motion = MOTION ? await motionDiff(page, m.sections[13].exempt) : null;
  return { ...base, title: m.title, scrollHeight: m.scrollHeight, scope: m.scope, rules:judge(m.sections, motion, base.width), unlabelled: m.sections[10].unlabelled };
}
const firstLine = (err) => String(err?.message ?? err).split("\n")[0];

async function motionDiff(page, exempt) {
  const a = await page.screenshot({ scale: "css", caret: "hide" });
  await page.waitForTimeout(3000);
  const b = await page.screenshot({ scale: "css", caret: "hide" });
  const regions = await diffPage.evaluate(diffShots, [a.toString("base64"), b.toString("base64"), 8, exempt]);
  const names = await page.evaluate(
    (pts) =>
      pts.map(([x, y]) => {
        const el = document.elementFromPoint(x, y);
        if (!el) return null;
        const c = (el.getAttribute("class") || "").trim();
        return el.tagName.toLowerCase() + (el.id ? `#${el.id}` : c ? "." + c.split(/\s+/).slice(0, 2).join(".") : "");
      }),
    regions.map((m) => [m.x + m.w / 2, m.y + m.h / 2]),
  );
  return regions.map((m, i) => ({ ...m, el: names[i] }));
}

const results = [];
// URL views: a fresh page per view, width and theme.
for (const theme of THEMES)
  for (const { w, h } of WIDTHS) {
    if (!VIEWS.length) break;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: theme === "dark" ? "dark" : "light", timezoneId: "America/Los_Angeles" });
    for (const view of VIEWS) {
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const base = { view: view.name, url: view.url, theme, width: w, height: h };
      try {
        await page.goto(view.url, { waitUntil: "load", timeout: 60_000 });
        if (isNamed(theme)) await looks.applyLook(page, theme);
        await settle(page);
        results.push({ ...(await measure(page, base)), pageErrors: errors });
      } catch (err) {
        results.push({ ...base, error: firstLine(err), pageErrors: errors });
      }
      await page.close();
    }
    await ctx.close();
  }

// Driven views: one context per module, a fresh page per view, run() once, then every width and
// theme on that state, the way the gates' capture() loops resize and recolour one page.
for (const file of DRIVES) {
  const mod = await import(pathToFileURL(file).href);
  const group = basename(file, extname(file));
  const env = { base: BASE, url: (p = "") => new URL(p, BASE).href, out: OUT, widths: WIDTHS, themes: THEMES, group };
  const views = mod.views ?? [];
  const fail = (view, what, err) => {
    for (const theme of THEMES) for (const { w, h } of WIDTHS) results.push({ view: view.name, group, theme, width: w, height: h, error: `${what}: ${firstLine(err)}` });
  };
  const ctx = await browser.newContext({ viewport: { width: WIDTHS[0].w, height: WIDTHS[0].h }, deviceScaleFactor: 2, timezoneId: "America/Los_Angeles", ...(mod.context ?? {}) });
  try {
    if (mod.setup) await mod.setup(ctx, env);
  } catch (err) {
    views.forEach((v) => fail(v, "setup", err));
    await ctx.close();
    continue;
  }
  for (const view of views) {
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const t0 = Date.now();
    try {
      await view.run(page, env);
    } catch (err) {
      fail(view, "run", err);
      await page.close();
      continue;
    }
    console.log(`drive  ${group}/${view.name} reached in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    for (const theme of THEMES)
      for (const { w, h } of WIDTHS) {
        const base = { view: view.name, group, url: page.url(), theme, width: w, height: h };
        try {
          await page.setViewportSize({ width: w, height: h });
          await looks.applyLook(page, theme);
          await page.waitForTimeout(200);
          if (view.prepare) await view.prepare(page, env);
          await settle(page);
          results.push({ ...(await measure(page, base)), pageErrors: [...errors] });
        } catch (err) {
          results.push({ ...base, error: firstLine(err), pageErrors: [...errors] });
        }
      }
    await page.close();
  }
  await ctx.close();
}
await browser.close();

// ---- reports ----------------------------------------------------------------------------------
mkdirSync(OUT, { recursive: true });
const report = { spec: SPEC, specDate: SPEC_DATE, profile: "general", theme: THEME, generated: new Date().toISOString(), motionDiff: MOTION, sections16and17: NOT_SCORED, views: results };
writeFileSync(join(OUT, "simplicity.json"), JSON.stringify(report, null, 2) + "\n");

const label = { pass: "pass", warn: "WARN", fail: "FAIL", info: "info" };
const cell = (r) => `${label[r.status]} ${r.count}`;
const md = (s) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ");
const multi = THEMES.length > 1;
const where = (r) => `${md(r.view)}${multi ? ` (${r.theme})` : ""} at ${r.width}`;
const lines = [
  "# Simplicity scan",
  "",
  `Spec ${SPEC} (${SPEC_DATE}), general profile, ${THEME} theme${multi ? "s" : ""}, ${report.generated}. Section 14 reads sizes/weights; section 6 is reported, not scored.`,
  "",
  `| View |${multi ? " Theme |" : ""} Width | ${SECTIONS.map((n) => `§${n}`).join(" | ")} |`,
  `|---|${multi ? "---|" : ""}---|${SECTIONS.map(() => "---").join("|")}|`,
  ...results.map((r) => `| ${md(r.view)} |${multi ? ` ${r.theme} |` : ""} ${r.width} | ${SECTIONS.map((n) => (r.error ? "error" : cell(r.rules[n]))).join(" | ")} |`),
  "",
  `§16 and §17: ${NOT_SCORED}.`,
  "",
  "## Offending elements",
  "",
];
let findings = 0;
for (const r of results) {
  if (r.error) {
    lines.push(`- ${where(r)}: could not scan, ${md(r.error)}`);
    findings++;
    continue;
  }
  for (const n of SECTIONS) {
    const x = r.rules[n];
    if (x.status !== "warn" && x.status !== "fail") continue;
    findings++;
    lines.push(`- ${where(r)}, §${n} ${label[x.status]} ${x.count}: ${md(x.detail)}`);
    for (const o of x.offenders) lines.push(`  - ${md(o)}`);
    if (x.more) lines.push(`  - and ${x.more} more`);
  }
}
if (!findings) lines.push("None.");
writeFileSync(join(OUT, "simplicity.md"), lines.join("\n") + "\n");

for (const l of lines.slice(4, 6 + results.length)) console.log(l);
console.log(`§16 and §17: ${NOT_SCORED}`);
console.log(`simplicity: ${results.length} view${results.length === 1 ? "" : "s"} scanned; ${join(OUT, "simplicity.md")}, ${join(OUT, "simplicity.json")}`);
