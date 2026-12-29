// UnCon Planning Hub: sign-in, "who are you", and click handling.

import { ApiError, D, S, api, byId, esc, load, person, setMe, setToken, sortedPeople, write } from "./core";
import { openForm, toast } from "./forms";
import { TABS, nominationSheet, view } from "./views";

const $ = (id: string) => document.getElementById(id)!;
const gate = $("hub-gate");
const who = $("hub-who");
const app = $("hub-app");
const loading = $("hub-loading");
const dialog = $("hub-dialog") as HTMLDialogElement;

function show(which: HTMLElement | null, message = "") {
  for (const el of [gate, who, app]) el.classList.toggle("hidden", el !== which);
  loading.classList.toggle("hidden", !!which);
  if (message) loading.textContent = message;
}

function render() {
  if (!S.data) return;
  if (!person(S.me)) return showWho();
  $("hub-tabs").innerHTML = TABS.map(([key, label]) =>
    `<button type="button" class="hub-tab" data-act="tab" data-tab="${key}"${S.tab === key ? ' aria-current="page"' : ""}>${label}</button>`).join("");
  $("hub-me-name").textContent = person(S.me)!.name;
  $("hub-view").innerHTML = view();
  show(app);
}

document.addEventListener("hub:render", render);

/** "#committees/3" -> the Subcommittees tab, page 3. */
function route(scroll = true) {
  const [tab, sub = ""] = location.hash.replace(/^#/, "").split("/");
  S.tab = TABS.some(([key]) => key === tab) ? tab : "home";
  S.sub = S.tab === "committees" ? sub : "";
  render();
  if (scroll && !app.classList.contains("hidden")) {
    window.scrollTo({ top: app.getBoundingClientRect().top + window.scrollY - 12 });
  }
}
window.addEventListener("hashchange", () => route());

// ---------------------------------------------------------------- sign-in

function showGate(message = "") {
  setToken("");
  const err = $("hub-pw-error");
  err.textContent = message;
  err.classList.toggle("hidden", !message);
  show(gate);
}

async function start() {
  if (!S.token) return showGate();
  try {
    await load();
    render();
  } catch (err) {
    const e = err as ApiError;
    if (e.status === 401) showGate();
    else show(null, e.status === 503 ? "The planning table is still being set up. Check back shortly." : e.message);
  }
}

($("hub-pw-form") as HTMLFormElement).addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const password = ($("hub-pw-input") as HTMLInputElement).value;
  if (!password) return;
  const needsCheck = !!$("hub-config").dataset.sitekey;
  const turnstile = (form.querySelector('[name="cf-turnstile-response"]') as HTMLInputElement)?.value || "";
  if (needsCheck && !turnstile) return showGate("The spam check hasn't finished loading. Give it a moment and try again.");
  try {
    const res = await api("/api/uncon/hub/login", { password, "cf-turnstile-response": turnstile });
    setToken(res.token);
    ($("hub-pw-input") as HTMLInputElement).value = "";
    await start();
  } catch (err) {
    const e = err as ApiError;
    showGate(e.status === 503 ? "The planning table is still being set up. Check back shortly." : e.message);
    (window as any).turnstile?.reset?.();
  }
});

// ---------------------------------------------------------------- who are you

function showWho() {
  const list = sortedPeople();
  who.innerHTML = `
    <div class="kicker text-red mb-3">One more thing</div>
    <h2 class="font-display text-ink text-[28px] leading-tight mb-3">Which granny are you?</h2>
    ${list.length ? `<p class="text-[16px] text-text-soft">Tap your name. This computer will remember it.</p>
      <div class="hub-names">${list.map((p) => `<button type="button" class="hub-btn" data-act="pick-name" data-id="${p.id}">${esc(p.name)}</button>`).join("")}</div>
      <p class="text-[16px] text-text-soft mt-4 mb-2">Not on the list?</p>` : `<p class="text-[16px] text-text-soft mb-3">You're the first one here. Add yourself.</p>`}
    <button type="button" class="hub-btn solid" data-act="add-me">Add my name</button>`;
  show(who);
}

// ---------------------------------------------------------------- clicks

async function toggleTask(box: HTMLInputElement) {
  const t = byId("tasks", Number(box.dataset.id));
  if (!t) return;
  box.disabled = true;
  try {
    await write("tasks", "update", { id: t.id, base: t.updated_at, values: { done: box.checked } });
    render();
    if (box.checked) toast("Done. Well played.");
  } catch (err) {
    alert((err as Error).message);
    await load().catch(() => {});
    render();
  }
}

document.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || el instanceof HTMLInputElement) return;
  const id = Number(el.dataset.id);
  switch (el.dataset.act) {
    case "tab":
      // The address carries the page, so the browser's Back button works and a page can be bookmarked.
      if (location.hash === `#${el.dataset.tab}`) route();
      else location.hash = el.dataset.tab!;
      break;
    case "filter":
      S.lessonFilter = el.dataset.filter!;
      render();
      break;
    case "gfilter":
      S.gaggleFilter = el.dataset.filter!;
      render();
      break;
    case "add":
      openForm(el.dataset.form!, null, JSON.parse(el.dataset.preset || "{}"));
      break;
    case "edit": {
      const table = el.dataset.table!;
      const item = (D() as any)[table]?.find((r: any) => r.id === id);
      if (item) openForm(table, item);
      else toast("That one has been removed.");
      break;
    }
    case "notes": {
      const c = byId("committees", id);
      if (c) openForm("committee_notes", c);
      break;
    }
    case "pick-name":
      setMe(id);
      render();
      break;
    case "switch-name":
      setMe(0);
      showWho();
      break;
    case "print-noms": {
      const w = window.open("", "_blank");
      if (!w) { toast("Your browser blocked the new window. Allow pop-ups for this page and try again."); break; }
      w.document.write(nominationSheet());
      w.document.close();
      break;
    }
    case "add-me":
      openForm("people", null);
      break;
  }
});

document.addEventListener("change", (e) => {
  const el = e.target as HTMLElement;
  if (el instanceof HTMLInputElement && el.dataset.act === "toggle") toggleTask(el);
});

// Remember which folded sections are open, so a refresh doesn't snap them shut.
document.addEventListener("toggle", (e) => {
  const el = e.target as HTMLDetailsElement;
  if (!el.dataset?.key) return;
  if (el.open) S.open.add(el.dataset.key);
  else S.open.delete(el.dataset.key);
}, true);

// Someone who adds herself on the "who are you" screen becomes herself.
document.addEventListener("hub:render", () => {
  if (!S.me && S.data) {
    const newest = [...D().people].sort((a, b) => b.id - a.id)[0];
    if (newest && who.dataset.adding === "1") {
      who.dataset.adding = "";
      setMe(newest.id);
      render();
    }
  }
});
who.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest('[data-act="add-me"]')) who.dataset.adding = "1";
});

// Pick up other people's changes while the page sits open.
setInterval(async () => {
  if (document.visibilityState !== "visible" || dialog.open || app.classList.contains("hidden")) return;
  try {
    await load();
    render();
  } catch (err) {
    if ((err as ApiError).status === 401) showGate("Please sign in again.");
  }
}, 45000);

route(false);
start();
