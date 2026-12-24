#!/usr/bin/env node
// The shared position state (app/src/shared/position.ts) with a made-up clock and source: the
// last known position, when a fix goes stale, the 30 s linger and the recorder taking over.
//
//   node app/src/shared/test/check-position.mjs
import "../../live/test/ts-resolve.mjs";

const { createPositions, pluginSource, ageWords, STALE_MS, LINGER_MS } = await import("../position.ts");

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
};
const settle = () => new Promise((r) => setImmediate(r));

function rig({ saved = null, result = "ok" } = {}) {
  let now = 1_000_000;
  let timers = [];
  const rig = { starts: 0, stops: 0, result };
  const positions = createPositions({
    source: {
      async start(push) {
        rig.starts++;
        rig.push = push;
        return rig.result;
      },
      stop: () => rig.stops++,
      ask: async () => rig.result !== "denied",
    },
    now: () => now,
    later(fn, ms) {
      const t = { fn, at: now + ms };
      timers.push(t);
      return () => (timers = timers.filter((x) => x !== t));
    },
    recorder: (push) => (rig.record = push),
    load: () => saved,
  });
  rig.positions = positions;
  rig.now = () => now;
  rig.pass = (ms) => {
    const end = now + ms;
    for (;;) {
      const t = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!t) break;
      timers = timers.filter((x) => x !== t);
      now = t.at;
      t.fn();
    }
    now = end;
  };
  rig.fix = (source = "fused", lon = -122, at = now) => ({ lon, lat: 37, accuracyM: 8, headingDeg: null, speedMs: null, altM: null, at, source });
  return rig;
}

// Last known.
{
  const r = rig({ saved: { lon: -121, lat: 37, accuracyM: 5, headingDeg: null, speedMs: null, altM: null, at: 999_000, source: "fused" } });
  const seen = [];
  r.positions.watchPosition((p, s) => seen.push([p?.source, s]));
  check(seen[0][0] === "last-known" && seen[0][1] === "stale", "the saved position shows at once, as old, however recent");
  await settle();
  r.push(r.fix());
  check(r.positions.positionState() === "live", "a new fix is live");
}
// Stale.
{
  const r = rig();
  const seen = [];
  r.positions.watchPosition((p, s) => seen.push(s));
  check(seen[0] === "finding", "with nothing known it is finding");
  await settle();
  r.push(r.fix());
  r.pass(STALE_MS + 100);
  check(seen.at(-1) === "stale" && r.positions.positionState() === "stale", "a silent source turns the fix stale, and says so");
}
// Linger, background, one session.
{
  const r = rig();
  const a = r.positions.watchPosition(() => {});
  const b = r.positions.watchPosition(() => {});
  await settle();
  check(r.starts === 1, "two maps share one GPS session");
  a();
  b();
  r.pass(LINGER_MS - 1);
  check(r.stops === 0, "GPS stays on just under 30 s after the last map");
  const c = r.positions.watchPosition(() => {});
  r.pass(LINGER_MS);
  check(r.stops === 0 && r.starts === 1, "a map coming back within 30 s keeps the session");
  c();
  r.pass(LINGER_MS + 1);
  check(r.stops === 1, "and 30 s after it leaves, GPS stops");
  r.positions.watchPosition(() => {});
  await settle();
  r.positions.hide();
  check(r.stops === 2, "the background stops GPS at once");
  r.positions.show();
  check(r.starts === 3, "coming back starts it again");
}
// Warm and refusal.
{
  const r = rig();
  r.positions.warmPosition();
  await settle();
  r.pass(LINGER_MS + 1);
  check(r.starts === 1 && r.stops === 1, "warming runs GPS, then lets go after 30 s");
  const n = rig({ result: "denied" });
  n.positions.watchPosition(() => {});
  await settle();
  check(n.positions.positionState() === "denied" && n.positions.blocked(), "a refusal reads as denied");
  const q = rig({ result: "ask" });
  q.positions.watchPosition(() => {});
  await settle();
  check(q.positions.positionState() === "off" && q.positions.blocked(), "not yet allowed reads as off, without asking");
}
// Recorder takeover.
{
  const r = rig();
  r.positions.watchPosition(() => {});
  await settle();
  r.push(r.fix("fused", -122));
  r.record(r.fix("recorder", -120));
  r.pass(2000);
  r.push(r.fix("fused", -122));
  check(r.positions.lastPosition().lon === -120, "while recording, the recorder's fix wins");
  r.pass(11_000);
  r.push(r.fix("fused", -122));
  check(r.positions.lastPosition().source === "fused", "once the recorder is silent the stream is back");
  r.push(r.fix("fused", -119, r.now() - 60_000));
  check(r.positions.lastPosition().lon === -122, "an older fix never replaces a newer one");
}

// The plugin's stream: the last request wins.
{
  let wanted = false;
  let listen;
  const source = pluginSource({
    addListener: () => new Promise((r) => (listen = r)),
    positionStart: async () => ((wanted = true), { state: "ok", last: null }),
    positionStop: async () => void (wanted = false),
    positionAsk: async () => ({ granted: true }),
  });
  const first = source.start(() => {}, () => {});
  source.stop();
  listen();
  await first;
  check(!wanted, "a stop while a start is waiting leaves the stream stopped");
  source.stop();
  await source.start(() => {}, () => {});
  check(wanted, "a start after a stop runs");
}

check(ageWords(0, 30_000) === "Under a minute ago", "age: seconds");
check(ageWords(0, 60_000) === "1 minute ago", "age: one minute");
check(ageWords(0, 3 * 3600_000) === "3 hours ago", "age: hours");
check(ageWords(0, 49 * 3600_000) === "2 days ago", "age: days");

process.exit(failed ? 1 : 0);
