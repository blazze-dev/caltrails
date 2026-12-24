// Settings (job 2.14), opened from the You tab: units, theme, the map's contour lines and hill
// shading, and (Phase 3) the recorder's spoken updates. Theme (job T) lists Same as the phone, Light,
// Dark and the eleven named themes, each but the first ending in three dots: ground, button
// colour and route colour. Each change applies at once on every screen and is saved to the user data under
// `settings` (shared/settings.ts); a failed save puts the old value back and says so.
import { NAMED_THEMES, getSettings, saveSettings, type Settings, type TrackLibraryPlugin } from "../shared";
import { TRAILHEAD_SWATCHES } from "../shared/themes.gen";
import { YOU_ICONS } from "./icons";
import { askCapabilities } from "../ask/capabilities";

type Store = Pick<TrackLibraryPlugin, "getUserData" | "setUserData">;

const OPTIONS = {
  units: [
    { value: "imperial", label: "Miles and feet", short: "Miles" },
    { value: "metric", label: "Kilometres and metres", short: "Kilometres" },
  ],
  theme: [
    { value: "system", label: "Same as the phone" },
    { value: "light", label: "Light", swatch: TRAILHEAD_SWATCHES.light },
    { value: "dark", label: "Dark", swatch: TRAILHEAD_SWATCHES.dark },
    ...NAMED_THEMES.map((t) => ({ value: t.id, label: t.name, swatch: t.swatch })),
  ],
} as const satisfies Record<string, ReadonlyArray<{ value: string; label: string; short?: string; swatch?: readonly string[] }>>;

const swatch = (colours?: readonly string[]) =>
  colours ? `<span class="you-swatch" aria-hidden="true">${colours.map((c) => `<i style="background:${c}"></i>`).join("")}</span>` : "";

export function renderSettings(el: HTMLElement, store: Store, on: { back(): void; snack(text: string): void }): () => void {
  const s = getSettings();
  const radios = (name: "theme", label: string) => `
    <section class="you-section" role="radiogroup" aria-labelledby="you-set-${name}">
      <h2 id="you-set-${name}">${label}</h2>
      ${(OPTIONS[name] as ReadonlyArray<{ value: string; label: string; swatch?: readonly string[] }>)
        .map(
          (o) =>
            `<label class="you-option"><input type="radio" class="you-radio" name="you-${name}" value="${o.value}"${s[name] === o.value ? " checked" : ""}><span>${o.label}</span>${swatch(o.swatch)}</label>`,
        )
        .join("")}
    </section>`;
  const toggle = (key: "contours" | "hillshade", label: string) =>
    `<label class="you-option"><span>${label}</span><input type="checkbox" class="you-switch" role="switch" data-map="${key}"${s.map[key] ? " checked" : ""}></label>`;
  el.innerHTML = `
    <div class="you-bar"><button type="button" class="you-text-button you-back">${YOU_ICONS.back}You</button></div>
    <h1 class="you-title you-title-screen">Settings</h1>
    <section class="you-section"><h2 id="you-set-units">Units</h2>
      <div class="you-seg" role="radiogroup" aria-labelledby="you-set-units">${OPTIONS.units
        .map(
          (o) =>
            `<label class="you-seg-option"><input type="radio" class="you-radio" name="you-units" value="${o.value}" aria-label="${o.label}"${s.units === o.value ? " checked" : ""}><span aria-hidden="true">${o.short}</span></label>`,
        )
        .join("")}</div></section>
    <section class="you-section"><h2>Recording</h2><label class="you-option"><span>Spoken updates</span><input type="checkbox" class="you-switch" role="switch" data-setting="voice"${s.voice ? " checked" : ""}></label></section>
    <section class="you-section"><h2>Ask CalTrails</h2><label class="you-option"><span>Ask for hikes in words</span><input type="checkbox" class="you-switch" role="switch" data-ai="ask"${s.ai.ask ? " checked" : ""}></label>${
      askCapabilities.voice ? `<label class="you-option"><span>Spoken requests</span><input type="checkbox" class="you-switch" role="switch" data-ai="voice"${s.ai.voice ? " checked" : ""}></label>` : ""
    }${askCapabilities.nano ? `<label class="you-option"><span>Use the phone's built-in AI</span><input type="checkbox" class="you-switch" role="switch" data-ai="nano"${s.ai.nano ? " checked" : ""}></label>` : ""}<p class="you-credit-line">Shade data: Meta and WRI, CC BY 4.0</p></section>
    <section class="you-section"><h2>Map</h2>${toggle("contours", "Contour lines")}${toggle("hillshade", "Hill shading")}</section>
    ${radios("theme", "Theme")}`;
  el.querySelector(".you-back")!.addEventListener("click", () => on.back());

  const sync = (now: Settings) => {
    for (const r of el.querySelectorAll<HTMLInputElement>(".you-radio")) {
      const name = r.name.replace("you-", "") as "units" | "theme";
      r.checked = now[name] === r.value;
    }
    for (const c of el.querySelectorAll<HTMLInputElement>(".you-switch[data-map]")) c.checked = now.map[c.dataset.map as "contours" | "hillshade"];
    const voice = el.querySelector<HTMLInputElement>('.you-switch[data-setting="voice"]');
    if (voice) voice.checked = now.voice;
    for (const c of el.querySelectorAll<HTMLInputElement>(".you-switch[data-ai]")) c.checked = now.ai[c.dataset.ai as "ask" | "voice" | "nano"];
  };
  const save = async (patch: Parameters<typeof saveSettings>[1]) => {
    try {
      await saveSettings(store, patch);
    } catch (err) {
      console.log(`SB_YOU_SETTINGS_ERROR ${JSON.stringify({ error: String(err) })}`);
      on.snack("The setting could not be saved");
    }
    sync(getSettings());
  };
  for (const r of el.querySelectorAll<HTMLInputElement>(".you-radio"))
    r.addEventListener("change", () => {
      if (!r.checked) return;
      if (r.name === "you-units") void save({ units: r.value as Settings["units"] });
      else void save({ theme: r.value as Settings["theme"] });
    });
  for (const c of el.querySelectorAll<HTMLInputElement>(".you-switch[data-map]"))
    c.addEventListener("change", () => void save({ map: { [c.dataset.map as "contours" | "hillshade"]: c.checked } }));
  for (const c of el.querySelectorAll<HTMLInputElement>(".you-switch[data-ai]"))
    c.addEventListener("change", () => void save({ ai: { [c.dataset.ai as "ask" | "voice" | "nano"]: c.checked } }));
  const voice = el.querySelector<HTMLInputElement>('.you-switch[data-setting="voice"]')!;
  voice.addEventListener("change", () => void save({ voice: voice.checked }));
  return () => {};
}
