// Typing "@" in a text box opens a short list of names to tap, so nobody has
// to remember tag names. Attached to every tag-aware text box.

import { esc, sortedPeople } from "./core";

export function attachMentions(box: HTMLTextAreaElement) {
  const list = document.createElement("div");
  list.className = "hub-suggest hidden";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Names to tag");
  box.insertAdjacentElement("afterend", list);

  let start = -1; // index of the "@" being typed
  let picks: Record<string, any>[] = [];

  const close = () => {
    start = -1;
    picks = [];
    list.classList.add("hidden");
    list.innerHTML = "";
  };

  const pick = (handle: string) => {
    const caret = box.selectionStart;
    box.value = `${box.value.slice(0, start)}@${handle} ${box.value.slice(caret)}`;
    const at = start + handle.length + 2;
    close();
    box.focus();
    box.setSelectionRange(at, at);
  };

  const update = () => {
    const before = box.value.slice(0, box.selectionStart);
    const m = /(^|[^\w@])@([A-Za-z0-9-]*)$/.exec(before);
    if (!m) return close();
    start = before.length - m[2].length - 1;
    const typed = m[2].toLowerCase();
    picks = sortedPeople()
      .filter((p) => p.handle.toLowerCase().startsWith(typed) || p.name.toLowerCase().startsWith(typed))
      .slice(0, 12);
    if (!picks.length) return close();
    list.innerHTML = picks
      .map((p, i) => `<button type="button" role="option" aria-selected="${i === 0}" data-handle="${esc(p.handle)}">@${esc(p.handle)}${
        p.handle.toLowerCase() === p.name.toLowerCase() ? "" : ` <span style="font-weight:400">(${esc(p.name)})</span>`}</button>`)
      .join("");
    list.classList.remove("hidden");
  };

  box.addEventListener("input", update);
  box.addEventListener("click", update);
  box.addEventListener("keydown", (e) => {
    if (start < 0 || !picks.length) return;
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(picks[0].handle);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  // mousedown, not click, so the text box does not lose its place first.
  list.addEventListener("mousedown", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    e.preventDefault();
    pick(b.dataset.handle!);
  });
  box.addEventListener("blur", () => setTimeout(close, 150));
}
