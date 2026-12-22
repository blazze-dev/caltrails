// A bottom sheet: title, close button, scrolling body and an optional footer. Android's back
// button closes it (the sheet pushes a history entry), as do the backdrop and Escape. While
// `guard` returns true (unsaved text, an upload in flight) those three leave it open, and only
// the close button or the caller's own buttons close it. Closing puts focus back on the opener.
//
// A tap that began before the sheet opened never lands in it (Phase 3 board): the finger that
// opened the sheet can lift over one of its rows, and that click is dropped. A click counts only
// after a pointer went down inside the open sheet (or from the keyboard, which has no pointer).
import { leave } from "./shared/motion";

let open: Sheet | null = null;

export class Sheet {
  readonly body: HTMLElement;
  readonly footer: HTMLElement;
  private root: HTMLElement;
  private closed = false;
  private downInside = false;
  private readonly opener: HTMLElement | null;
  /** True while a stray tap, Back or Escape would lose something. */
  guard: (() => boolean) | null = null;
  private readonly id = `sheet-${Math.random().toString(36).slice(2, 8)}`;

  constructor(title: string, private onClose?: () => void) {
    // A sheet that replaces an open one takes over its history entry. Closing the old one with
    // history.back() and pushing a new entry would let that late back close this sheet (B12).
    const replacing = !!open && history.state?.sheet;
    // A replacement sheet returns focus to whatever opened the first one.
    this.opener = open ? open.opener : (document.activeElement as HTMLElement | null);
    open?.close(!!replacing);
    open = this;
    this.root = document.createElement("div");
    this.root.className = "sheet-layer";
    const id = this.id;
    this.root.innerHTML = `<div class="sheet-backdrop"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="${id}">
        <div class="sheet-head"><h2 class="sheet-title" id="${id}"></h2>
          <button type="button" class="sheet-close" aria-label="Close"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
        <div class="sheet-body"></div>
        <div class="sheet-foot"></div>
      </div>`;
    this.root.querySelector(".sheet-title")!.textContent = title;
    this.body = this.root.querySelector(".sheet-body")!;
    this.footer = this.root.querySelector(".sheet-foot")!;
    this.root.addEventListener("pointerdown", () => (this.downInside = true), true);
    this.root.addEventListener(
      "click",
      (e) => {
        if (this.downInside || e.detail === 0) return;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
    this.root.querySelector(".sheet-backdrop")!.addEventListener("click", () => this.dismiss());
    this.root.querySelector(".sheet-close")!.addEventListener("click", () => this.close());
    document.addEventListener("keydown", this.onKey);
    window.addEventListener("popstate", this.onPop);
    if (replacing) history.replaceState({ sheet: id }, "");
    else history.pushState({ sheet: id }, "");
    document.body.append(this.root);
    requestAnimationFrame(() => this.root.classList.add("is-open"));
    this.root.querySelector<HTMLElement>(".sheet-close")!.focus({ preventScroll: true });
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.dismiss();
  };

  // Back from a sheet over this one (a You sheet) lands on this entry: stay open.
  private onPop = () => {
    if (history.state?.sheet === this.id) return;
    if (this.guard?.()) history.pushState({ sheet: this.id }, "");
    else this.close(true);
  };

  private dismiss() {
    if (!this.guard?.()) this.close();
  }

  /** Closes, then runs `fn` once the history entry is gone, so `fn` can safely push its own. */
  closeThen(fn: () => void) {
    if (!this.closed && history.state?.sheet) window.addEventListener("popstate", () => fn(), { once: true });
    else queueMicrotask(fn);
    this.close();
  }

  close(fromHistory = false) {
    if (this.closed) return;
    this.closed = true;
    if (open === this) open = null;
    document.removeEventListener("keydown", this.onKey);
    window.removeEventListener("popstate", this.onPop);
    if (!fromHistory && history.state?.sheet) history.back();
    leave(this.root);
    if (!open && this.opener?.isConnected) this.opener.focus({ preventScroll: true });
    this.onClose?.();
  }
}
