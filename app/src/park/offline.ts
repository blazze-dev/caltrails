// One slim notice when the connection changes, never at start. It goes by itself: nothing to
// dismiss, and the app keeps working underneath.
import "./offline.css";

export function watchConnection(tabBar: HTMLElement) {
  const note = document.createElement("p");
  note.className = "net-note";
  note.setAttribute("role", "status");
  note.setAttribute("aria-live", "polite");
  // Over the tab names, never in the flow: the screen does not move (offline.css).
  tabBar.after(note);
  let online = navigator.onLine;
  let timer = 0;
  const change = (now: boolean) => {
    if (now === online) return;
    online = now;
    note.textContent = now ? "You are back online" : "Offline. Maps and hikes still work.";
    note.classList.add("is-shown");
    clearTimeout(timer);
    timer = window.setTimeout(
      () => {
        note.classList.remove("is-shown");
        note.textContent = "";
      },
      now ? 2500 : 4000,
    );
  };
  window.addEventListener("offline", () => change(false));
  window.addEventListener("online", () => change(true));
}
