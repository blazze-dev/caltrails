// An empty name says so under its field instead of doing nothing (design plan B9). The note
// goes as soon as the field has text again.
export function needName(input: HTMLInputElement): void {
  const field = input.closest(".field") ?? input.parentElement!;
  let note = field.querySelector<HTMLElement>(".field-note");
  if (!note) {
    note = document.createElement("p");
    note.className = "field-note";
    note.id = `note-${Math.random().toString(36).slice(2, 8)}`;
    note.setAttribute("role", "alert");
    field.append(note);
    input.setAttribute("aria-describedby", note.id);
    input.addEventListener(
      "input",
      () => {
        note!.remove();
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
      },
      { once: true },
    );
  }
  note.textContent = "Give the list a name first.";
  input.setAttribute("aria-invalid", "true");
  input.focus();
}
