// The full-screen page frame the hike page and the park page share: a layer over Explore with its
// own history entry, so Back (Android's too) closes one page at a time. Pages stack; the one
// underneath stays in the document, so its scroll place is kept.
import type { TabId } from "../frame";

export interface PageHost {
  root: HTMLElement;
  show(tab: TabId): void;
}

export interface Page {
  layer: HTMLElement;
  scroll: HTMLElement;
  body: HTMLElement;
  closed: boolean;
  say(text: string): void;
  close(): void;
}

type Entry = Page & { key: string; kind: string; opener: HTMLElement | null; after?: () => void; dispose: Array<() => void>; covered: HTMLElement[] };

const stack: Entry[] = [];
let hostRef: PageHost | null = null;

// `trail` marks a page's entry for the screens underneath, which stay as they are on Back to it.
const stateFor = (key: string, depth: number) => ({ trail: key, pageDepth: depth });

function remove(entry: Entry) {
  entry.closed = true;
  for (const fn of entry.dispose) fn();
  entry.layer.remove();
  for (const el of entry.covered) el.inert = false;
}

/** Focus and the caller's own way back, once a page is gone. */
function finish(entry: Entry) {
  // Not a text field: that would bring the keyboard up.
  if (entry.opener?.isConnected && entry.opener.tagName !== "INPUT") entry.opener.focus({ preventScroll: true });
  entry.after?.();
}

function onPop() {
  if (!stack.length || !hostRef) return;
  const state = history.state as { pageDepth?: number; you?: unknown; sheet?: string } | null;
  const depth = state?.pageDepth ?? 0;
  if (depth >= stack.length) return;
  // Back on another tab never closes a hidden page: it returns to it.
  if (hostRef.root.hidden) {
    if (state && ("you" in state || "sheet" in state)) return;
    history.pushState(stateFor(stack[stack.length - 1].key, stack.length), "");
    hostRef.show("explore");
    return;
  }
  while (stack.length > depth) {
    const entry = stack.pop()!;
    remove(entry);
    finish(entry);
  }
}

export interface PageOptions {
  key: string;
  kind: "hike" | "park";
  label: string;
  /** The layer's inner markup: a .trail-scroll holding a .trail-body. */
  html: string;
  back?: () => void;
}

/** Null when the page asked for is the one just underneath: Back goes to it instead. */
export function openPage(host: PageHost, o: PageOptions): Page | null {
  if (!hostRef) window.addEventListener("popstate", onPop);
  hostRef = host;
  const top = stack[stack.length - 1];
  if (stack[stack.length - 2]?.key === o.key) {
    top.close();
    return null;
  }
  // A nearby hike replaces the hike on screen rather than stacking another entry.
  const replaced = top && top.kind === o.kind ? stack.pop()! : null;
  const opener = replaced ? replaced.opener : (document.activeElement as HTMLElement | null);
  const after = o.back ?? replaced?.after;
  if (replaced) remove(replaced);

  const layer = document.createElement("div");
  layer.className = `trail-layer page-${o.kind}`;
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-label", o.label);
  layer.innerHTML = `${o.html}<div class="toast" role="status" hidden></div>`;
  // Everything under the page is out of reach while it is open.
  const covered = [...host.root.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.inert);
  for (const el of covered) el.inert = true;
  host.root.append(layer);
  const toast = layer.querySelector<HTMLElement>(":scope > .toast")!;
  let timer = 0;
  const entry: Entry = {
    key: o.key,
    kind: o.kind,
    opener,
    after,
    dispose: [() => clearTimeout(timer)],
    covered,
    layer,
    scroll: layer.querySelector<HTMLElement>(".trail-scroll")!,
    body: layer.querySelector<HTMLElement>(".trail-body")!,
    closed: false,
    say(text) {
      toast.hidden = false;
      toast.textContent = text;
      clearTimeout(timer);
      timer = window.setTimeout(() => (toast.hidden = true), 3500);
    },
    close() {
      if (entry.closed || stack[stack.length - 1] !== entry) return;
      stack.pop();
      remove(entry);
      if (!(history.state as { pageDepth?: number } | null)?.pageDepth) return finish(entry);
      window.addEventListener("popstate", () => finish(entry), { once: true });
      history.back();
    },
  };
  stack.push(entry);
  if (replaced) history.replaceState(stateFor(o.key, stack.length), "");
  else history.pushState(stateFor(o.key, stack.length), "");
  return entry;
}

/** Runs `fn` when the page goes, however it goes. */
export function onPageClose(page: Page, fn: () => void): void {
  (page as Entry).dispose.push(fn);
}
