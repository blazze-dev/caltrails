import type { CapacitorConfig } from "@capacitor/cli";

// The Android app wraps the web layer in app/. Run `npm run sync` after any web change.
const config: CapacitorConfig = {
  appId: "com.reductivist.switchback",
  appName: "CalTrails",
  webDir: "app/dist",
  backgroundColor: "#FFFFFF",
  // The only network requests are the weather service's (job 2.10). Its terms ask for a
  // User-Agent; this one names the app and nothing about the phone or the person.
  overrideUserAgent: "CalTrails",
};

export default config;
