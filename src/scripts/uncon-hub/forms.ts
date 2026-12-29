// The one dialog every "Add" and "Change" goes through, plus the little panel
// that says which to-dos a note just made, and the toast with Undo.

import {
  type Row, ApiError, D, byId, esc, personName, sortedCommittees, sortedPeople, today, fmtDate, write,
} from "./core";
import { attachMentions } from "./mention";

type Option = [value: string | number, label: string];

interface Field {
  name: string;
  label: string;
  type: "text" | "area" | "date" | "time" | "select" | "checks" | "number" | "url";
  hint?: string;
  req?: boolean;
  tag?: boolean; // @names here make to-dos
  rows?: number;
  options?: () => Option[];
  blank?: string; // label for "none", on a select
  list?: () => string[]; // suggestions for a text box
}

interface Form {
  table: string;
  noun: string;
  fields: Field[];
  defaults?: () => Row;
  canRemove?: boolean;
}

const TAG_HINT = "Type @ and a name to give someone a to-do. One line, one to-do.";
const peopleOptions = (): Option[] => sortedPeople().map((p) => [p.id, p.name]);
const committeeOptions = (): Option[] => sortedCommittees().map((c) => [c.id, c.name]);
export const TOPICS = ["Schedule", "Workshops", "Speakers", "Show and Tell", "Memorial", "Outreach", "Money", "Tech", "What to skip"];

export const NOMINATION_STATUS: Record<string, string> = {
  received: "Received", bio_requested: "Asked for a bio", complete: "Bio in", not_eligible: "Not eligible",
};
export const MEMORIAL_STATUS: Record<string, string> = {
  name_only: "Name only so far", asked: "Asked the gaggle for more", complete: "Complete",
};
export const GAGGLE_STATUS: Record<string, string> = {
  unknown: "Not heard from yet", contacted: "Written to", replied: "Replied", coming: "Coming",
  not_coming: "Not coming", no_contact: "No contact found",
};

export const VOLUNTEER_STATUS: Record<string, string> = { answered: "Answered the call", discussing: "Talking it over", joined: "Joined" };
export const SESSION_KIND: Record<string, string> = {
  workshop: "Workshop", social: "Social", show_and_tell: "Show and Tell", memorial: "Memorial", speaker: "Speaker",
  plenary: "Plenary", business: "Business", training: "Zoom practice", other: "Something else",
};
export const SESSION_STATUS: Record<string, string> = { idea: "Just an idea", planned: "Planned", confirmed: "Confirmed" };

export const FORMS: Record<string, Form> = {
  volunteers: {
    table: "volunteers", noun: "volunteer", canRemove: true,
    fields: [
      { name: "name", label: "Her name", type: "text", req: true },
      { name: "email", label: "Email", type: "text" },
      { name: "gaggle", label: "Gaggle", type: "text", list: () => D().gaggles.map((g) => g.name) },
      { name: "offered", label: "What she offered to do", type: "area", rows: 3 },
      { name: "status", label: "Where it stands", type: "select", options: () => Object.entries(VOLUNTEER_STATUS) },
      { name: "notes", label: "Notes", type: "area", rows: 3, tag: true, hint: TAG_HINT },
    ],
  },
  links: {
    table: "links", noun: "link", canRemove: true,
    fields: [
      { name: "title", label: "What it is", type: "text", req: true },
      { name: "url", label: "Link", type: "url", req: true, hint: "Paste the whole link, starting with https://" },
      { name: "about", label: "A line about it", type: "text" },
    ],
  },
  questions: {
    table: "questions", noun: "question or idea", canRemove: true,
    fields: [
      { name: "text", label: "The question or idea", type: "area", rows: 3, req: true, tag: true, hint: TAG_HINT },
      { name: "kind", label: "What is it", type: "select", options: () => [["open", "A question we still have to settle"], ["parking", "A good idea for the parking lot"]] },
      { name: "committee_id", label: "Subcommittee", type: "select", options: committeeOptions, blank: "Whole committee" },
      { name: "status", label: "Where it stands", type: "select", options: () => [["open", "Still open"], ["settled", "Settled, or taken up"]] },
      { name: "answer", label: "What we settled on", type: "area", rows: 2, hint: "Fill this in when it's settled." },
    ],
  },
  sessions: {
    table: "sessions", noun: "session", canRemove: true,
    defaults: () => ({ day: "2027-06-18", minutes: 60, kind: "workshop", status: "idea", room: "Main room" }),
    fields: [
      { name: "title", label: "What it is", type: "text", req: true },
      { name: "kind", label: "Kind", type: "select", options: () => Object.entries(SESSION_KIND) },
      { name: "day", label: "Day", type: "date", req: true },
      { name: "start", label: "Starts (Pacific time)", type: "time", hint: "Type the Pacific time. The page shows Eastern beside it." },
      {
        name: "minutes", label: "How long", type: "select",
        options: () => [15, 30, 45, 60, 75, 90, 120, 180].map((n) => [n, n < 60 ? `${n} minutes` : n === 60 ? "1 hour" : `${n / 60} hours`.replace(".5", " and a half").replace(".25", " and a quarter")]),
      },
      { name: "host", label: "Who leads it", type: "text", hint: "A granny, a gaggle or a guest." },
      { name: "room", label: "Zoom room", type: "text", list: () => ["Main room", "Breakout 1", "Breakout 2", "Breakout 3"] },
      { name: "status", label: "How firm", type: "select", options: () => Object.entries(SESSION_STATUS) },
      { name: "committee_id", label: "Subcommittee", type: "select", options: committeeOptions, blank: "Whole committee" },
      { name: "notes", label: "Notes", type: "area", rows: 4, tag: true, hint: TAG_HINT },
    ],
  },
  tasks: {
    table: "tasks", noun: "to-do", canRemove: true,
    fields: [
      { name: "title", label: "What needs doing", type: "text", req: true },
      { name: "owner_id", label: "Who", type: "select", options: peopleOptions, blank: "Nobody yet" },
      { name: "due", label: "Due", type: "date", hint: "Leave empty if there's no date." },
      { name: "committee_id", label: "Subcommittee", type: "select", options: committeeOptions, blank: "General (whole committee)" },
      { name: "notes", label: "Notes", type: "area", rows: 3 },
    ],
  },
  meetings: {
    table: "meetings", noun: "meeting", canRemove: true,
    // A new meeting starts with the usual Zoom link, taken from the Links page.
    defaults: () => ({
      time: "10 AM Pacific / 1 PM Eastern", title: "Planning committee",
      zoom: D().links.find((l) => /zoom/i.test(l.title))?.url ?? "",
    }),
    fields: [
      { name: "date", label: "Date", type: "date", req: true },
      { name: "time", label: "Time", type: "text" },
      { name: "title", label: "What it is", type: "text" },
      { name: "zoom", label: "Zoom link", type: "url", hint: "The usual link is filled in for you. Change it if this meeting uses a different one." },
      { name: "agenda", label: "Agenda", type: "area", rows: 6, tag: true, hint: `One item per line. ${TAG_HINT}` },
      { name: "notes", label: "Notes from the meeting", type: "area", rows: 10, tag: true, hint: TAG_HINT },
    ],
  },
  decisions: {
    table: "decisions", noun: "decision", canRemove: true,
    defaults: () => ({ date: today() }),
    fields: [
      { name: "text", label: "What we decided", type: "area", rows: 4, req: true, tag: true, hint: TAG_HINT },
      { name: "date", label: "When", type: "date" },
      { name: "committee_id", label: "Subcommittee", type: "select", options: committeeOptions, blank: "Whole committee" },
      {
        name: "meeting_id", label: "At which meeting", type: "select", blank: "Not at a meeting",
        options: () => [...D().meetings].sort((a, b) => b.date.localeCompare(a.date)).map((m) => [m.id, fmtDate(m.date)]),
      },
    ],
  },
  lessons: {
    table: "lessons", noun: "lesson", canRemove: true,
    fields: [
      { name: "text", label: "The lesson", type: "area", rows: 4, req: true, tag: true, hint: "Short and plain: what worked, or what to do differently." },
      { name: "topic", label: "Topic", type: "text", list: () => [...new Set([...TOPICS, ...D().lessons.map((l) => l.topic).filter(Boolean)])] },
      {
        name: "applies", label: "Does it fit a Zoom UnCon?", type: "select",
        options: () => [["both", "Yes, works either way"], ["zoom", "Yes, especially on Zoom"], ["in_person", "No, in person only"]],
      },
      { name: "committee_id", label: "Who should read it", type: "select", options: committeeOptions, blank: "Everyone" },
      { name: "document_id", label: "Where it comes from", type: "select", blank: "No document", options: () => D().documents.map((d) => [d.id, `${d.title}${d.year ? ` (${d.year})` : ""}`]) },
    ],
  },
  documents: {
    table: "documents", noun: "document", canRemove: true,
    fields: [
      { name: "title", label: "Name of the document", type: "text", req: true },
      { name: "year", label: "Year", type: "number" },
      { name: "about", label: "What it is, in a line", type: "text" },
      { name: "url", label: "Link", type: "url", hint: "Paste the link. The document stays where it is." },
    ],
  },
  people: {
    table: "people", noun: "person", canRemove: true,
    fields: [
      { name: "name", label: "Name", type: "text", req: true, hint: "First name is plenty." },
      { name: "handle", label: "Tag name", type: "text", req: true, hint: "What others type after @ to give her a to-do. No spaces. Changing it later does not rewrite old notes." },
      { name: "full_name", label: "Full name", type: "text" },
      { name: "gaggle", label: "Gaggle", type: "text" },
      { name: "email", label: "Email", type: "text" },
      { name: "phone", label: "Phone", type: "text", hint: "Only the committee can see this page." },
    ],
  },
  committees: {
    table: "committees", noun: "subcommittee", canRemove: true,
    fields: [
      { name: "name", label: "Name", type: "text", req: true },
      { name: "blurb", label: "What it looks after", type: "text" },
      { name: "email", label: "Email address", type: "text", hint: "The address gaggles write to for this subcommittee, if it has one." },
      { name: "members", label: "Who is on it", type: "checks", options: peopleOptions },
    ],
  },
  nominations: {
    table: "nominations", noun: "nomination", canRemove: true,
    fields: [
      { name: "nominee", label: "Who is nominated", type: "text", req: true },
      { name: "gaggle", label: "Nominated by (gaggle)", type: "text", list: () => D().gaggles.map((g) => g.name) },
      { name: "status", label: "Where it stands", type: "select", options: () => Object.entries(NOMINATION_STATUS) },
      { name: "bio", label: "Bio", type: "area", rows: 6, hint: "About 150 words." },
      { name: "notes", label: "Notes", type: "area", rows: 3, tag: true, hint: TAG_HINT },
    ],
  },
  memorial: {
    table: "memorial", noun: "memorial entry", canRemove: true,
    fields: [
      { name: "name", label: "Her name", type: "text", req: true },
      { name: "gaggle", label: "Gaggle", type: "text", list: () => D().gaggles.map((g) => g.name) },
      { name: "dates", label: "Dates", type: "text", hint: "As much as we know. For example: 1934 to 2022, or passed March 2021." },
      { name: "status", label: "Where it stands", type: "select", options: () => Object.entries(MEMORIAL_STATUS) },
      { name: "has_photo", label: "Photo", type: "select", options: () => [[0, "No photo yet"], [1, "We have a photo"]] },
      { name: "photo2", label: "Second photo", type: "select", options: () => [[0, "No second photo"], [1, "We have a second photo"]] },
      { name: "photo_small", label: "Photo size", type: "select", options: () => [[0, "Big enough for a slide"], [1, "Too small. We have asked for a bigger one"]], hint: "Photos are shown large on a slide, so bigger is better." },
      { name: "tribute", label: "Tribute", type: "area", rows: 6, hint: "The words are the gaggle's to choose. The guide is about 50 words." },
      { name: "notes", label: "Notes", type: "area", rows: 3, tag: true, hint: TAG_HINT },
    ],
  },
  gaggles: {
    table: "gaggles", noun: "gaggle", canRemove: true,
    fields: [
      { name: "name", label: "Gaggle", type: "text", req: true },
      { name: "status", label: "Where it stands", type: "select", options: () => Object.entries(GAGGLE_STATUS) },
      { name: "note", label: "Note", type: "text", hint: "Who we heard from, or what we're waiting on. No email addresses or phone numbers, please." },
    ],
  },
  committee_notes: {
    table: "committees", noun: "notes",
    fields: [{ name: "notes", label: "Notes", type: "area", rows: 12, tag: true, hint: TAG_HINT }],
  },
};

const dialog = () => document.getElementById("hub-dialog") as HTMLDialogElement;
const rerender = () => document.dispatchEvent(new Event("hub:render"));

function fieldHtml(f: Field, value: unknown): string {
  const id = `hub-f-${f.name}`;
  const v = value ?? "";
  let control = "";
  if (f.type === "area") {
    control = `<textarea id="${id}" name="${f.name}" rows="${f.rows ?? 5}"${f.tag ? " data-tag" : ""}>${esc(v)}</textarea>`;
  } else if (f.type === "select") {
    const opts = f.options!().map(([val, label]) => `<option value="${esc(val)}"${String(val) === String(v) ? " selected" : ""}>${esc(label)}</option>`);
    control = `<select id="${id}" name="${f.name}">${f.blank ? `<option value="">${esc(f.blank)}</option>` : ""}${opts.join("")}</select>`;
  } else if (f.type === "checks") {
    const on = Array.isArray(value) ? value : [];
    const boxes = f.options!().map(([val, label]) =>
      `<label><input type="checkbox" name="${f.name}" value="${esc(val)}"${on.includes(val) ? " checked" : ""}> ${esc(label)}</label>`);
    return `<fieldset class="hub-field" style="border:0;padding:0;margin:0"><legend class="hub-label" style="margin-bottom:8px">${esc(f.label)}</legend>
      ${boxes.length ? `<div class="hub-checks">${boxes.join("")}</div>` : `<p class="hub-hint">Add people under People first.</p>`}</fieldset>`;
  } else {
    const type = f.type === "url" ? "url" : f.type;
    const list = f.list ? ` list="${id}-list"` : "";
    control = `<input id="${id}" name="${f.name}" type="${type}" value="${esc(v)}"${list} autocomplete="off">` +
      (f.list ? `<datalist id="${id}-list">${f.list().map((o) => `<option value="${esc(o)}">`).join("")}</datalist>` : "");
  }
  return `<div class="hub-field"><label class="hub-label" for="${id}">${esc(f.label)}</label>${control}${
    f.hint ? `<span class="hub-hint">${esc(f.hint)}</span>` : ""}</div>`;
}

function readForm(form: HTMLFormElement, fields: Field[]): Row {
  const out: Row = {};
  for (const f of fields) {
    if (f.type === "checks") {
      out[f.name] = [...form.querySelectorAll<HTMLInputElement>(`input[name="${f.name}"]:checked`)].map((b) => Number(b.value));
      continue;
    }
    const raw = (form.elements.namedItem(f.name) as HTMLInputElement).value;
    if (f.type === "select") {
      const numeric = f.options!().some(([val]) => typeof val === "number");
      out[f.name] = raw === "" ? (numeric ? null : "") : numeric ? Number(raw) : raw;
    } else if (f.type === "number") out[f.name] = raw.trim() === "" ? null : Number(raw);
    else out[f.name] = raw;
  }
  return out;
}

/** Opens the dialog to add (item null) or change an item. */
export function openForm(key: string, item: Row | null, preset: Row = {}) {
  const def = FORMS[key];
  const dlg = dialog();
  const start: Row = item ?? { ...(def.defaults?.() ?? {}), ...preset };
  const heading = key === "committee_notes" ? `Notes: ${esc(item?.name)}` : `${item ? "Change" : "Add a"} ${def.noun}`;
  dlg.innerHTML = `
    <h2>${heading}</h2>
    <form class="hub-form" novalidate>
      ${def.fields.map((f) => fieldHtml(f, start[f.name])).join("")}
      <p class="hub-error" role="alert" hidden></p>
      <div class="hub-form-actions">
        <button type="submit" class="hub-btn solid">Save</button>
        <button type="button" class="hub-btn" data-close>Cancel</button>
        ${item && def.canRemove ? `<button type="button" class="hub-btn quiet push" data-remove>Remove this ${def.noun}</button>` : ""}
      </div>
    </form>`;
  const form = dlg.querySelector("form")!;
  const error = dlg.querySelector<HTMLElement>(".hub-error")!;
  const fail = (msg: string) => { error.textContent = msg; error.hidden = false; };
  form.querySelectorAll<HTMLTextAreaElement>("textarea[data-tag]").forEach(attachMentions);

  // A new person's tag name follows her name until she types her own.
  if (key === "people" && !item) {
    const name = form.elements.namedItem("name") as HTMLInputElement;
    const handle = form.elements.namedItem("handle") as HTMLInputElement;
    let own = false;
    handle.addEventListener("input", () => (own = true));
    name.addEventListener("input", () => {
      if (!own) handle.value = name.value.trim().split(/\s+/)[0].replace(/[^A-Za-z0-9-]/g, "");
    });
  }

  // Preset values with no box of their own (a new subcommittee's place in the order).
  const extras = Object.fromEntries(Object.entries(preset).filter(([k]) => !def.fields.some((f) => f.name === k)));
  const before = JSON.stringify(readForm(form, def.fields));
  const dirty = () => JSON.stringify(readForm(form, def.fields)) !== before;
  const tryClose = () => {
    if (!dirty() || confirm("Close without saving what you typed?")) dlg.close();
  };
  dlg.oncancel = (e) => { e.preventDefault(); tryClose(); };
  dlg.querySelector<HTMLElement>("[data-close]")!.onclick = tryClose;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const values = readForm(form, def.fields);
    for (const f of def.fields) {
      if (f.req && !String(values[f.name] ?? "").trim()) {
        (form.elements.namedItem(f.name) as HTMLElement)?.focus();
        return fail(`Please fill in: ${f.label}.`);
      }
    }
    const btn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    btn.disabled = true;
    try {
      const res = item
        ? await write(def.table, "update", { id: item.id, base: item.updated_at, values })
        : await write(def.table, "create", { values: { ...extras, ...values } });
      dlg.close();
      rerender();
      if (res.made?.length || res.unknown?.length) showMade(res.made ?? [], res.unknown ?? []);
      else toast("Saved.");
    } catch (err) {
      btn.disabled = false;
      if (err instanceof ApiError && err.status === 409) {
        fail(`${err.message} Your words are still here. Copy anything you want to keep, press Cancel, and open it again.`);
      } else fail((err as Error).message);
    }
  };

  const remove = dlg.querySelector<HTMLElement>("[data-remove]");
  if (remove && item) {
    remove.onclick = async () => {
      try {
        const res = await write(def.table, "archive", { id: item.id, base: item.updated_at });
        dlg.close();
        rerender();
        toast(`Removed.`, async () => {
          await write(def.table, "restore", { id: item.id, base: res.item.updated_at });
          rerender();
        });
      } catch (err) {
        fail((err as Error).message);
      }
    };
  }

  dlg.showModal();
  (form.querySelector("input, textarea, select") as HTMLElement)?.focus();
}

/** "This made 2 to-dos": each with a date box and an Undo. */
export function showMade(made: Row[], unknown: string[]) {
  const dlg = dialog();
  const count = made.length === 1 ? "1 to-do" : `${made.length} to-dos`;
  dlg.innerHTML = `
    <h2>${made.length ? `Saved. This made ${count}.` : "Saved."}</h2>
    ${made.length ? `<ul class="hub-made">${made.map((t) => `
      <li data-task="${t.id}">
        <strong>${esc(t.title)}</strong>
        <div class="hub-made-row">
          <span>for ${esc(personName(t.owner_id))}</span>
          <label>Due <input type="date" aria-label="Due date for: ${esc(t.title)}"></label>
          <button type="button" class="hub-btn quiet" data-undo>Undo</button>
        </div>
      </li>`).join("")}</ul>` : ""}
    ${unknown.length ? `<p class="hub-error">No one is called ${unknown.map((u) => `@${esc(u)}`).join(" or ")}, so ${
      unknown.length === 1 ? "that line" : "those lines"} made no to-do. Check the spelling, or add her under People.</p>` : ""}
    <div class="hub-form-actions" style="margin-top:16px"><button type="button" class="hub-btn solid" data-close>Done</button></div>`;
  dlg.oncancel = null;
  dlg.querySelector<HTMLElement>("[data-close]")!.onclick = () => dlg.close();
  dlg.querySelectorAll<HTMLElement>("li[data-task]").forEach((li) => {
    const id = Number(li.dataset.task);
    const current = () => byId("tasks", id);
    // One save at a time: a date box can fire several changes while it is typed in.
    let queue = Promise.resolve();
    li.querySelector<HTMLInputElement>('input[type="date"]')!.onchange = (e) => {
      const due = (e.target as HTMLInputElement).value;
      queue = queue.then(async () => {
        const t = current();
        if (!t || t.due === due) return;
        try {
          await write("tasks", "update", { id, base: t.updated_at, values: { due } });
          rerender();
        } catch (err) { alert((err as Error).message); }
      });
    };
    li.querySelector<HTMLElement>("[data-undo]")!.onclick = async () => {
      const t = current();
      if (!t) return;
      try {
        await write("tasks", "archive", { id, base: t.updated_at });
        li.remove();
        rerender();
      } catch (err) { alert((err as Error).message); }
    };
  });
  if (!dlg.open) dlg.showModal();
}

let toastTimer = 0;

export function toast(message: string, undo?: () => Promise<void>) {
  const el = document.getElementById("hub-toast")!;
  el.innerHTML = `<span>${esc(message)}</span>${undo ? `<button type="button">Undo</button>` : ""}`;
  el.classList.remove("hidden");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add("hidden"), undo ? 12000 : 3000);
  const btn = el.querySelector("button");
  if (btn && undo) {
    btn.onclick = async () => {
      el.classList.add("hidden");
      try { await undo(); } catch (err) { alert((err as Error).message); }
    };
  }
}
