// Looks for the headless gates (job T): every Phase 2 and Phase 3 gate captures its states in each
// look named by SB_LOOKS, or in light and dark as before when it is unset.
//
//   SB_LOOKS=all        Trailhead light and dark plus the eleven named themes (thirteen looks)
//   SB_LOOKS=named      the eleven named themes
//   SB_LOOKS=pencil,blaze
//
// A named theme is one fixed look that must not follow the phone, so the phone is set to the
// opposite scheme while it is captured: anything that leaked from a dark block would show.
// A gradient ground has no single colour behind its text, so lookAudit audits once per colour
// stop of the ground (themes.json ui.paper) and keeps the worst result for each element.
import { readFileSync } from "node:fs";
import { audit } from "./audit.mjs";

const THEMES = JSON.parse(readFileSync(new URL("../../docs/themes/themes.json", import.meta.url), "utf8"));
const NAMED = THEMES.filter((t) => t.id !== "trailhead");
const BY_ID = new Map(NAMED.map((t) => [t.id, t]));

function parse(spec) {
  if (!spec) return ["light", "dark"];
  if (spec === "all") return ["light", "dark", ...NAMED.map((t) => t.id)];
  if (spec === "named") return NAMED.map((t) => t.id);
  const out = spec.split(",").map((s) => s.trim()).filter(Boolean);
  for (const id of out) if (id !== "light" && id !== "dark" && !BY_ID.has(id)) throw new Error(`SB_LOOKS: unknown look ${id}`);
  return out;
}

export const LOOKS = parse(process.env.SB_LOOKS);

/** The look on screen: Trailhead light or dark by the phone's scheme, or a named theme against the opposite one. */
export async function applyLook(page, look) {
  const t = BY_ID.get(look);
  await page.emulateMedia({ colorScheme: t ? (t.scheme === "dark" ? "light" : "dark") : look });
  const want = t ? look : "system";
  // Light and dark leave a gate's own Light or Dark choice alone (gate 2.14 sets them through
  // Settings); they only clear a named theme an earlier look left on.
  await page.evaluate((theme) => {
    const set = window.__sbSetLook;
    if (!set) return;
    const now = document.documentElement.dataset.theme ?? "system";
    if (theme !== "system") {
      if (now !== theme) set(theme);
    } else if (now !== "system" && now !== "light" && now !== "dark") set("system");
  }, want);
}

/** The audit for the look on screen, once per ground colour for a gradient ground. */
export async function lookAudit(page, look) {
  const t = BY_ID.get(look);
  if (!t || t.ui.paper.length < 2) return page.evaluate(audit);
  const runs = [];
  for (const stop of t.ui.paper) {
    await page.evaluate((c) => {
      let el = document.getElementById("sb-gate-ground");
      if (!el) {
        el = document.createElement("style");
        el.id = "sb-gate-ground";
        document.head.append(el);
      }
      el.textContent = `:root { --paper-bg: ${c} !important; } html, body { background: ${c} !important; } body::before { display: none !important; }`;
    }, stop);
    runs.push({ stop, ...(await page.evaluate(audit)) });
  }
  await page.evaluate(() => document.getElementById("sb-gate-ground")?.remove());
  // Layout does not change with the ground colour, so wraps, clipping and overflow come from the
  // first run; contrast is the worst pair over every stop.
  const fails = runs.flatMap((r) => r.fails.map((f) => ({ ...f, ground: r.stop })));
  return { ...runs[0], min: Math.min(...runs.map((r) => r.min)), fails, checked: runs.reduce((s, r) => s + r.checked, 0), grounds: t.ui.paper.length };
}
