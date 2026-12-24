// The line under a time back: how far from sunset that time is. Pure, Node-checked
// (test/check-live.mjs); `span` is formatDuration, passed in so Node needs no bundler.

export function sunsetText(backAtMs: number, sunsetMs: number, span: (seconds: number) => string): string {
  const gap = (sunsetMs - backAtMs) / 1000;
  // Under half a minute either way would read "0 min".
  if (Math.round(Math.abs(gap) / 60) === 0) return "At sunset";
  return `${span(Math.abs(gap))} ${gap >= 0 ? "before" : "after"} sunset`;
}
