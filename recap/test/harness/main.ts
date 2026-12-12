// Runs the app's real share module (app/src/share) in headless Chromium for recap/test/make-recap.mjs:
// stats with terrain as the hike page computes them (you/data.ts trackStats), then buildRecap,
// whose og.png comes from the in-page renderer. The region pack is read over HTTP ranges.
import { FetchSource, PMTiles } from "pmtiles";
import { buildRecap, deleteRecap, newRecapId, uploadRecap, type ShareConfig, type ShareProgress } from "../../../app/src/share";
import { MAX_ACCURACY_M, TrackStatsAccumulator, type TrackFix } from "../../../app/src/shared/stats";
import { TerrainSampler } from "../../../app/src/shared/terrain";
import type { TrackSummary } from "../../../app/src/shared/library";
import type { Mark } from "../../../app/src/recorder";

type Fixture = { summary: TrackSummary; fixes: TrackFix[]; marks: Mark[]; title: string; match: { id: string; name: string; park: string | null } | null; noTerrain?: boolean };

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

(window as unknown as { makeRecap: (f: Fixture) => Promise<unknown> }).makeRecap = async (fx: Fixture) => {
  const pack = (name: string) => new PMTiles(new FetchSource(new URL(`/packs/${name}`, location.href).href));
  const base = pack("norcal-base.pmtiles");
  const terrain = pack("norcal-terrain.pmtiles");
  const sampler = new TerrainSampler(terrain);
  const acc = new TrackStatsAccumulator({ startedAt: fx.summary.startedAt, stoppedAt: fx.summary.stoppedAt ?? null, trimStart: null, trimEnd: null });
  for (const f of fx.fixes) {
    const good = typeof f.acc === "number" && f.acc <= MAX_ACCURACY_M;
    // A track with no barometer and no terrain to correct it: no elevation at all.
    if (!good || fx.noTerrain) {
      acc.push(f, null);
      continue;
    }
    if (sampler.at(f.lat, f.lon) === null) await sampler.ensure(f.lat, f.lon);
    acc.push(f, sampler.at(f.lat, f.lon));
  }
  const stats = acc.snapshot();
  const photo = await (await fetch("/fixture-photo.jpg")).blob();
  const id = newRecapId();
  const steps: ShareProgress[] = [];
  const t0 = performance.now();
  const files = await buildRecap(
    { summary: fx.summary, stats, marks: fx.marks, title: fx.title, archives: { base, terrain }, units: "imperial", match: fx.match, readPhoto: async () => photo },
    id,
    (p) => steps.push(p),
  );
  const ms = Math.round(performance.now() - t0);
  const out: Array<[string, string]> = [];
  for (const [path, blob] of files) out.push([path, await toBase64(blob)]);
  return { id, ms, files: out, steps: [...new Set(steps.map((s) => s.step))], stats: { distanceM: stats.distanceM, movingS: stats.movingS, climbM: stats.climbM, source: stats.elevationSource, series: stats.series.length } };
};
function fromBase64(b64: string, type: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

// The real uploadRecap and deleteRecap, cross-origin to the Worker as from the phone.
Object.assign(window, {
  uploadFiles: async (entries: Array<[string, string]>, id: string, config: ShareConfig) => {
    const files = new Map(entries.map(([p, b64]) => [p, fromBase64(b64, "application/octet-stream")]));
    const steps: ShareProgress[] = [];
    const out = await uploadRecap(files, id, config, (p) => steps.push(p));
    return { ...out, progress: steps.length, last: steps[steps.length - 1] };
  },
  // For the gate's failure checks: how an upload ends, how long it took, and whether any
  // progress arrived after it ended. `abortAfterMs` aborts it from outside.
  uploadTrial: async (entries: Array<[string, string]>, id: string, config: ShareConfig, abortAfterMs?: number) => {
    const files = new Map(entries.map(([p, b64]) => [p, fromBase64(b64, "application/octet-stream")]));
    let progress = 0;
    const ctl = new AbortController();
    if (abortAfterMs != null) setTimeout(() => ctl.abort(new DOMException("Share stopped.", "AbortError")), abortAfterMs);
    const t0 = performance.now();
    let error = "";
    try {
      await uploadRecap(files, id, config, () => progress++, ctl.signal);
    } catch (err) {
      error = String((err as Error)?.message ?? err);
    }
    const ms = Math.round(performance.now() - t0);
    const atEnd = progress;
    await new Promise((r) => setTimeout(r, 1200));
    return { error, ms, progressAtEnd: atEnd, progressLater: progress - atEnd };
  },
  removeRecap: async (id: string, config: ShareConfig) => {
    await deleteRecap(id, config);
    return true;
  },
});
(window as unknown as { harnessReady: boolean }).harnessReady = true;
