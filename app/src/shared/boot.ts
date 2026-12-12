// Runs once when the app's code loads, before any tab draws (shared/index.ts imports it first):
// the mirrored settings go on synchronously, then the user data is read and wins if it differs.
import { Library, libraryAvailable } from "./library";
import { bootFromMirror, loadSettings } from "./settings";

const log = (tag: string, data: unknown) => console.log(`SB_${tag} ${JSON.stringify(data)}`);

if (typeof document !== "undefined") {
  const from = bootFromMirror();
  log("SETTINGS_BOOT", { from, theme: document.documentElement.dataset.theme ?? "system" });
  if (libraryAvailable())
    void loadSettings(Library)
      .then((s) => log("SETTINGS_LOADED", s))
      .catch((err) => log("SETTINGS_ERROR", { error: String(err) }));
}
