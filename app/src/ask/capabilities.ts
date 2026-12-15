// What this phone can do for Ask CalTrails, filled in by the native bridges (voice.ts and nano.ts,
// build step 5). Until a bridge reports, both are false, so Settings shows no row for them and
// Explore shows no mic. Kept apart from the ask code so Settings can read it without loading it.
export const askCapabilities = { voice: false, nano: false };
