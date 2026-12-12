// The Phase 2 gate as one flow (HANDOFF section 6): from a cold start in airplane mode, find a
// hike by name and by a filter, open its page, read its profile (drag it), save it; open You and
// open a past hike, read only. Shared by the phone script (phone-gate-phase-2.mjs, over CDP) and
// its headless rehearsal (gate-phase-2.mjs, in Playwright): each hands in a driver with
//   coldStart(), eval(js), until(js, ms), drag(x0, y0, x1, y1) in CSS pixels, shot(label).
// Every step records its time, whether it passed, what it saw, and a screenshot.

export const PAST_HIKE = "20261128-120158";
export const NAME_QUERY = "tenn";
export const NAME_EXPECT = "Tennessee Valley Trail";

const js = (s) => JSON.stringify(s);
const setSearch = (q) =>
  `(() => { const i = document.querySelector('.search-input'); i.value = ${js(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const firstName = `document.querySelector('.list-results .card-name')?.textContent ?? null`;

export async function runPhase2(d, scheme) {
  const steps = [];
  const step = async (name, fn) => {
    const t = Date.now();
    let ok = false;
    let detail = null;
    try {
      ({ ok, detail } = await fn());
    } catch (err) {
      detail = { error: String(err?.message ?? err).slice(0, 300) };
    }
    const ms = Date.now() - t;
    const shot = await d.shot(`phase2-${steps.length + 1}-${name}-${scheme}`).catch(() => null);
    steps.push({ step: name, scheme, ms, ok, detail, shot });
    return ok;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await step("cold-start", async () => {
    const launched = await d.coldStart();
    await d.until("window.__sb && window.__sb.packs.state.phase === 'ready'", 120_000);
    await d.until("document.querySelector('.list-results .card')", 60_000);
    const offline = await d.eval("navigator.onLine === false");
    return { ok: true, detail: { ...launched, offline, packsMs: await d.eval("window.__sb.packs.state.ms") } };
  });

  await step("find-by-name", async () => {
    await d.eval(setSearch(NAME_QUERY));
    await sleep(700);
    await d.until(`${firstName} === ${js(NAME_EXPECT)}`, 10_000).catch(() => {});
    const names = await d.eval("[...document.querySelectorAll('.list-results .card-name')].slice(0, 3).map((e) => e.textContent)");
    return { ok: names[0] === NAME_EXPECT, detail: { query: NAME_QUERY, first: names } };
  });

  await step("find-by-filter", async () => {
    await d.eval(setSearch(""));
    await sleep(500);
    await d.eval("document.querySelector('[data-act=\"filters\"]').click()");
    await d.until("document.querySelector('.sheet .fchip')", 10_000);
    await d.eval("document.querySelector('.fchip[data-key=\"difficulty\"][data-id=\"easy\"]').click()");
    await d.eval("document.querySelector('.fchip[data-key=\"length\"][data-id=\"l0\"]').click()");
    const count = Number(await d.eval("document.querySelector('.sheet [data-act=\"apply\"]').dataset.count"));
    await sleep(300);
    await d.shot(`phase2-3a-filter-sheet-${scheme}`).catch(() => null);
    await d.eval("document.querySelector('.sheet [data-act=\"apply\"]').click()");
    await sleep(600);
    const head = await d.eval("document.querySelector('.list-count')?.textContent ?? ''");
    const first = await d.eval(firstName);
    return { ok: count > 0 && head.startsWith(count.toLocaleString("en-US")), detail: { filters: ["Easy", "Under 3 mi"], count, head, first } };
  });

  await step("open-page", async () => {
    // Clear the filters, then open the hike found by name.
    await d.eval("document.querySelector('[data-act=\"filters\"]').click()");
    await d.until("document.querySelector('.sheet [data-act=\"reset\"]')", 10_000);
    await d.eval("document.querySelector('.sheet [data-act=\"reset\"]').click()");
    await d.eval("document.querySelector('.sheet [data-act=\"apply\"]').click()");
    await sleep(500);
    await d.eval(setSearch(NAME_QUERY));
    await sleep(700);
    await d.eval("document.querySelector('.list-results .card .card-open').click()");
    await d.until("(() => { const s = window.__sb.trailState(); return s && s.profilePoints > 1 && s.routeRendered > 0; })()", 60_000);
    const s = await d.eval("window.__sb.trailState()");
    const name = await d.eval("document.querySelector('.trail-name')?.textContent");
    const stats = await d.eval("[...document.querySelectorAll('.trail-stats dd')].map((e) => e.textContent)");
    return { ok: name === NAME_EXPECT, detail: { name, stats, profilePoints: s.profilePoints, routeRendered: s.routeRendered } };
  });

  await step("read-profile", async () => {
    await d.eval("document.querySelector('.profile-chart').scrollIntoView({ block: 'center' })");
    await sleep(500);
    const r = await d.eval("(() => { const b = document.querySelector('.profile-chart').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()");
    await d.drag(r.x + r.w * 0.15, r.y + r.h * 0.6, r.x + r.w * 0.7, r.y + r.h * 0.6);
    await sleep(400);
    const readout = await d.eval("(() => { const e = document.querySelector('.profile-readout'); return e && !e.hidden ? e.textContent : null; })()");
    return { ok: Boolean(readout), detail: { readout } };
  });

  await step("save", async () => {
    await d.eval("document.querySelector('.trail-scroll').scrollTo(0, 0)");
    await sleep(300);
    await d.eval("document.querySelector('[data-trail=\"save\"]').click()");
    await d.until("document.querySelector('.sheet .save-row')", 10_000);
    await d.eval(
      "(() => { const row = [...document.querySelectorAll('.sheet .save-row')].find((r) => r.textContent.includes('Saved')); if (row.getAttribute('aria-checked') !== 'true') row.click(); })()",
    );
    await sleep(700);
    await d.eval("document.querySelector('.sheet [data-act=\"done\"]').click()");
    await sleep(500);
    const pressed = await d.eval("document.querySelector('[data-trail=\"save\"]').getAttribute('aria-pressed')");
    return { ok: pressed === "true", detail: { saved: pressed === "true" } };
  });

  await step("open-you", async () => {
    await d.eval("window.__sb.frame.show('you')");
    await d.until(`document.querySelector('.panel-you [data-hike=${js(PAST_HIKE)}]')`, 30_000);
    const rows = await d.eval("document.querySelectorAll('.panel-you .you-row').length");
    return { ok: rows > 0, detail: { rows } };
  });

  await step("open-past-hike", async () => {
    await d.eval(`document.querySelector('.panel-you .you-row[data-hike=${js(PAST_HIKE)}]').click()`);
    await d.until(`document.querySelector('.panel-you .you-stats[data-hike=${js(PAST_HIKE)}]')`, 30_000);
    const distanceM = Number(await d.eval(`document.querySelector('.panel-you .you-stats[data-hike=${js(PAST_HIKE)}]').dataset.distanceM`));
    return { ok: distanceM > 0, detail: { hikeId: PAST_HIKE, distanceM } };
  });

  return steps;
}
