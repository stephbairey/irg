// The Memories page (D094): a list of the grannies we remember, and a page for
// each where any granny with the gaggle password can leave a memory or change one.
// Plain TypeScript, no framework; the server does the checking.

type Row = Record<string, any>;

const LS_TOKEN = "irg-memories-token";
const LS_NAME = "irg-memories-name";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const gate = $("mem-gate"), app = $("mem-app"), loading = $("mem-loading"), view = $("mem-view");

const S = {
  token: localStorage.getItem(LS_TOKEN) || "",
  grannies: [] as Row[],
  memories: [] as Row[],
  editing: 0, // id of the memory whose edit form is open
  thanks: "", // shown once above the list after a save
  photos: new Map<number, string>(), // memorial id -> object URL
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const day = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

function setToken(token: string) {
  S.token = token;
  if (token) localStorage.setItem(LS_TOKEN, token);
  else localStorage.removeItem(LS_TOKEN);
}

class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function api(path: string, body?: unknown): Promise<Row> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(S.token ? { Authorization: `Bearer ${S.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Couldn't reach the site. Check your internet and try again.", 0);
  }
  let data: Row = {};
  try {
    data = await res.json();
  } catch { /* not JSON */ }
  if (!res.ok || data.ok === false) throw new ApiError(data.message || "Something went wrong. Please try again.", res.status);
  return data;
}

function show(which: HTMLElement | null, message = "") {
  for (const el of [gate, app]) el.classList.toggle("hidden", el !== which);
  loading.classList.toggle("hidden", !!which);
  if (!which) loading.textContent = message || "One moment…";
}

function showGate(message = "") {
  setToken("");
  const err = $("mem-pw-error");
  err.textContent = message;
  err.classList.toggle("hidden", !message);
  show(gate);
}

async function load() {
  const d = await api("/api/uncon/memories/list");
  S.grannies = d.grannies;
  S.memories = d.memories;
}

// ---------------------------------------------------------------- photos

/** Headshots come through the password, so each is fetched and shown from memory. */
async function fillPhotos() {
  for (const img of view.querySelectorAll<HTMLImageElement>("img[data-photo]")) {
    const id = Number(img.dataset.photo);
    try {
      let url = S.photos.get(id);
      if (!url) {
        const res = await fetch(`/api/uncon/memories/photo?id=${id}`, { headers: { Authorization: `Bearer ${S.token}` } });
        if (!res.ok) throw new Error("no photo");
        url = URL.createObjectURL(await res.blob());
        S.photos.set(id, url);
      }
      img.src = url;
    } catch {
      img.replaceWith(blank(img.alt.replace(/^Photo of /, "")));
    }
  }
}

function blank(name: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "mem-photo blank";
  el.setAttribute("aria-hidden", "true");
  el.textContent = (name.trim()[0] || "").toUpperCase();
  return el;
}

const photo = (g: Row) => g.headshot
  ? `<img class="mem-photo" data-photo="${g.id}" alt="Photo of ${esc(g.name)}" width="400" height="400">`
  : `<div class="mem-photo blank" aria-hidden="true">${esc((String(g.name).trim()[0] || "").toUpperCase())}</div>`;

// ---------------------------------------------------------------- views

const countFor = (id: number) => S.memories.filter((m) => m.memorial_id === id).length;
const meta = (g: Row) => [g.gaggle, g.dates].filter(Boolean).map(esc).join("<br>");

function listView(): string {
  if (!S.grannies.length) {
    return `<p class="mem-empty">The list is still being gathered. Please check back soon.</p>`;
  }
  return `<p class="mem-intro">These are the Raging Grannies we have lost since we last gathered in 2018.
    Choose a granny to read what others remember about her, and to add a memory of your own.</p>
  <div class="mem-grid">${S.grannies.map((g) => {
    const n = countFor(g.id);
    return `<a class="mem-card" href="#granny-${g.id}">${photo(g)}
      <h2>${esc(g.name)}</h2>
      <p class="mem-meta">${meta(g)}</p>
      <p class="mem-count">${n ? `${n} ${n === 1 ? "memory" : "memories"}` : "Be the first to share a memory"}</p></a>`;
  }).join("")}</div>`;
}

function form(kind: "new" | "edit", m: Row | null): string {
  const id = kind === "new" ? "mem-new" : `mem-edit-${m!.id}`;
  return `<form class="mem-form" data-form="${kind}"${m ? ` data-id="${m.id}" data-base="${m.updated_at}"` : ""} novalidate>
    <label class="mem-field"><span class="mem-label">Your name</span>
      <input type="text" name="name" id="${id}-name" autocomplete="name" value="${esc(m ? m.name : localStorage.getItem(LS_NAME) || "")}"></label>
    <label class="mem-field"><span class="mem-label">${kind === "new" ? "Your memory" : "The memory"}</span>
      <textarea name="text" id="${id}-text" rows="7">${esc(m ? m.text : "")}</textarea></label>
    <p class="mem-error hidden" role="alert"></p>
    <div class="mem-actions">
      <button type="submit" class="btn btn-pill">${kind === "new" ? "Share this memory" : "Save changes"}</button>
      ${kind === "edit" ? `<button type="button" class="mem-linkbtn" data-act="cancel">Never mind</button>` : ""}
    </div>
  </form>`;
}

function personView(g: Row): string {
  const mine = S.memories.filter((m) => m.memorial_id === g.id);
  const thanks = S.thanks;
  S.thanks = "";
  return `<a class="mem-back" href="#">&larr; All the grannies we remember</a>
  <section class="mem-person">
    <div>${photo(g)}</div>
    <div><h2>${esc(g.name)}</h2>
      <p class="mem-meta" style="font-size:17px">${meta(g)}</p>
      ${g.tribute ? `<p class="mem-tribute">${esc(g.tribute)}</p>` : ""}</div>
  </section>
  <section class="mem-box"><h3>Share a memory of ${esc(String(g.name).split(" ")[0])}</h3>${form("new", null)}</section>
  <h3 class="mem-list-title">${mine.length ? `Memories (${mine.length})` : "No memories yet"}</h3>
  ${thanks ? `<p class="mem-thanks" role="status">${esc(thanks)}</p>` : ""}
  ${mine.length ? `<ul class="mem-list">${mine.map((m) => `<li class="mem-item" id="memory-${m.id}">${
    S.editing === m.id ? form("edit", m) : `<p class="mem-text">${esc(m.text)}</p>
      <p class="mem-by"><strong>${esc(m.name)}</strong><span>${day(m.created_at)}${m.updated_at !== m.created_at ? ", edited" : ""}</span>
        <button type="button" class="mem-linkbtn" data-act="edit" data-id="${m.id}">Edit</button></p>`}</li>`).join("")}</ul>`
    : `<p class="mem-empty" style="text-align:left">Yours can be the first.</p>`}`;
}

function current(): Row | null {
  const m = location.hash.match(/^#granny-(\d+)$/);
  return m ? S.grannies.find((g) => g.id === Number(m[1])) || null : null;
}

function render() {
  const g = current();
  view.innerHTML = g ? personView(g) : listView();
  document.title = g ? `${g.name} | Memories` : "Memories";
  show(app);
  fillPhotos();
}

window.addEventListener("hashchange", () => {
  S.editing = 0;
  render();
  window.scrollTo({ top: Math.max(0, app.getBoundingClientRect().top + window.scrollY - 12) });
});

// ---------------------------------------------------------------- actions

view.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el) return;
  if (el.dataset.act === "edit") S.editing = Number(el.dataset.id);
  if (el.dataset.act === "cancel") S.editing = 0;
  render();
  if (S.editing) document.getElementById(`mem-edit-${S.editing}-text`)?.focus();
});

view.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement;
  const g = current();
  if (!g) return;
  const name = (f.elements.namedItem("name") as HTMLInputElement).value.trim();
  const text = (f.elements.namedItem("text") as HTMLTextAreaElement).value.trim();
  const err = f.querySelector<HTMLElement>(".mem-error")!;
  const fail = (message: string) => {
    err.textContent = message;
    err.classList.remove("hidden");
  };
  if (!name) return fail("Please add your name.");
  if (!text) return fail("Please write your memory before saving.");
  const button = f.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  button.disabled = true;
  const isNew = f.dataset.form === "new";
  try {
    const res = await api("/api/uncon/memories/save", isNew
      ? { memorial_id: g.id, name, text }
      : { id: Number(f.dataset.id), base: Number(f.dataset.base), name, text });
    if (isNew) localStorage.setItem(LS_NAME, name);
    await load();
    S.editing = 0;
    S.thanks = isNew ? "Thank you. Your memory is here for every granny to read." : "Your changes are saved.";
    render();
    document.getElementById(`memory-${res.id}`)?.scrollIntoView({ block: "center" });
  } catch (error) {
    const x = error as ApiError;
    if (x.status === 401) return showGate("Please enter the password again. What you wrote is still in the box if you go back.");
    fail(x.message);
    button.disabled = false;
  }
});

// ---------------------------------------------------------------- sign-in

async function start() {
  if (!S.token) return showGate();
  try {
    await load();
    render();
  } catch (error) {
    const x = error as ApiError;
    if (x.status === 401) showGate();
    else show(null, x.status === 503 ? "This page is still being set up. Check back shortly." : x.message);
  }
}

($("mem-pw-form") as HTMLFormElement).addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement;
  const password = ($("mem-pw-input") as HTMLInputElement).value;
  if (!password) return;
  const needsCheck = !!$("mem-config").dataset.sitekey;
  const turnstile = (f.querySelector('[name="cf-turnstile-response"]') as HTMLInputElement)?.value || "";
  if (needsCheck && !turnstile) return showGate("The spam check hasn't finished loading. Give it a moment and try again.");
  try {
    const res = await api("/api/uncon/memories/login", { password, "cf-turnstile-response": turnstile });
    setToken(res.token);
    ($("mem-pw-input") as HTMLInputElement).value = "";
    await start();
  } catch (error) {
    showGate((error as ApiError).message);
    (window as any).turnstile?.reset?.();
  }
});

start();
