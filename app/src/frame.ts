// The app frame (job 2.8): four tabs with a bottom tab bar. Each tab is a module with a mount
// function; the frame only shows and hides them. The You tab belongs to lane Y and loads from
// app/src/you/index.ts when that file exists.
import { ICONS } from "./icons";
import type { Packs } from "./packs/loader";
import { watchConnection } from "./park/offline";

export type TabId = "explore" | "map" | "record" | "you";

export interface TabContext {
  /** The tab's own panel, empty when mount runs. */
  root: HTMLElement;
  packs: Packs;
  /** Runs each time the tab comes into view, and once at mount if it is already in view. */
  onShow(fn: () => void): void;
  onHide(fn: () => void): void;
  /** Switches to another tab. */
  show(tab: TabId): void;
}

export interface TabModule {
  mount(ctx: TabContext): void | Promise<void>;
}

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: "explore", label: "Explore", icon: ICONS.explore },
  { id: "map", label: "Map", icon: ICONS.map },
  { id: "record", label: "Record", icon: ICONS.record },
  { id: "you", label: "You", icon: ICONS.you },
];

export class Frame {
  current: TabId | null = null;
  private panels = new Map<TabId, HTMLElement>();
  private buttons = new Map<TabId, HTMLButtonElement>();
  private shows = new Map<TabId, Array<() => void>>();
  private hides = new Map<TabId, Array<() => void>>();
  private scrolls = new Map<TabId, Array<[Element, number]>>();

  constructor(private packs: Packs) {
    const app = document.createElement("div");
    app.className = "app";
    const main = document.createElement("main");
    main.className = "panels";
    const bar = document.createElement("nav");
    bar.className = "tabbar";
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "Sections");
    for (const tab of TABS) {
      const panel = document.createElement("section");
      panel.className = `panel panel-${tab.id}`;
      panel.id = `panel-${tab.id}`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", `tab-${tab.id}`);
      panel.hidden = true;
      main.append(panel);
      this.panels.set(tab.id, panel);

      const button = document.createElement("button");
      button.type = "button";
      button.className = "tab";
      button.id = `tab-${tab.id}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", panel.id);
      button.innerHTML = `<span class="tab-icon">${tab.icon}</span><span class="tab-label">${tab.label}</span>`;
      button.addEventListener("click", () => this.show(tab.id));
      bar.append(button);
      this.buttons.set(tab.id, button);
    }
    app.append(main, bar);
    document.body.append(app);
    watchConnection(bar);
    this.showRecording();
    hideBarWhileTyping(app);
  }

  /** A dot on the Record tab while a hike records, seen from every tab. */
  private showRecording() {
    const panel = this.panels.get("record")!;
    const button = this.buttons.get("record")!;
    // The Record tab marks its panel is-live for as long as it records.
    new MutationObserver(() => {
      const on = panel.classList.contains("is-live");
      button.classList.toggle("is-recording", on);
      if (on) button.setAttribute("aria-label", "Record, recording now");
      else button.removeAttribute("aria-label");
    }).observe(panel, { attributes: true, attributeFilter: ["class"] });
  }

  context(id: TabId): TabContext {
    return {
      root: this.panels.get(id)!,
      packs: this.packs,
      onShow: (fn) => {
        this.shows.set(id, [...(this.shows.get(id) ?? []), fn]);
        if (this.current === id) fn();
      },
      onHide: (fn) => this.hides.set(id, [...(this.hides.get(id) ?? []), fn]),
      show: (tab) => this.show(tab),
    };
  }

  async mount(id: TabId, module: TabModule | Promise<TabModule>) {
    try {
      await (await module).mount(this.context(id));
    } catch (err) {
      console.log(`SB_TAB_ERROR ${JSON.stringify({ tab: id, error: String(err) })}`);
    }
  }

  show(id: TabId) {
    if (this.current === id) return;
    const previous = this.current;
    this.current = id;
    // A hidden panel is display none, which drops every scroll offset in it (B10): note them
    // before it hides and put them back once it shows again.
    if (previous) this.scrolls.set(previous, scrolledIn(this.panels.get(previous)!));
    for (const [tab, panel] of this.panels) panel.hidden = tab !== id;
    for (const [el, top] of this.scrolls.get(id) ?? []) if (el.isConnected) el.scrollTop = top;
    for (const [tab, button] of this.buttons) {
      button.setAttribute("aria-selected", String(tab === id));
      button.tabIndex = tab === id ? 0 : -1;
    }
    if (previous) for (const fn of this.hides.get(previous) ?? []) fn();
    for (const fn of this.shows.get(id) ?? []) fn();
  }
}

/** Input types that raise no keyboard. */
const NO_KEYBOARD = ["button", "checkbox", "color", "date", "file", "radio", "range", "reset", "submit", "time"];
const takesText = (el: EventTarget | null): el is HTMLElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !NO_KEYBOARD.includes(el.type));

/** The tab bar would ride above the keyboard and hide the field, so it goes while you type. */
function hideBarWhileTyping(app: HTMLElement) {
  const reveal = () => {
    const el = document.activeElement;
    if (takesText(el)) el.scrollIntoView({ block: "nearest" });
  };
  document.addEventListener("focusin", (e) => {
    if (!takesText(e.target)) return;
    app.classList.add("is-typing");
    setTimeout(reveal, 300); // once the keyboard is up
  });
  // The bar comes back late and never under a finger: a map resized mid-drag drops the drag.
  let held = false;
  const restore = () =>
    setTimeout(() => {
      if (!held && !takesText(document.activeElement)) app.classList.remove("is-typing");
    }, 200);
  document.addEventListener("pointerdown", () => (held = true), true);
  for (const type of ["pointerup", "pointercancel"])
    document.addEventListener(
      type,
      () => {
        held = false;
        restore();
      },
      true,
    );
  document.addEventListener("focusout", restore);
  let width = window.innerWidth;
  let height = window.innerHeight;
  window.addEventListener("resize", () => {
    // Back puts the keyboard away but leaves the field focused: let go, so the bar returns.
    const closed = window.innerWidth === width && window.innerHeight > height + 120;
    width = window.innerWidth;
    height = window.innerHeight;
    if (closed && takesText(document.activeElement)) document.activeElement.blur();
    else reveal();
  });
}

/** Every element in a panel scrolled away from its top, with its offset. */
function scrolledIn(panel: HTMLElement): Array<[Element, number]> {
  const out: Array<[Element, number]> = [];
  if (panel.scrollTop > 0) out.push([panel, panel.scrollTop]);
  for (const el of panel.querySelectorAll("*")) if (el.scrollTop > 0) out.push([el, el.scrollTop]);
  return out;
}
