// UnCon Planning Hub: state, server calls and small helpers shared by every tab.

import { TAG, normHandle, titleOf } from "../../../functions/api/uncon/hub/_mentions";

export type Row = Record<string, any>;

export interface Data {
  now: number;
  people: Row[];
  committees: Row[];
  tasks: Row[];
  meetings: Row[];
  decisions: Row[];
  lessons: Row[];
  documents: Row[];
  nominations: Row[];
  memorial: Row[];
  gaggles: Row[];
  videos: Row[];
  sessions: Row[];
  questions: Row[];
  volunteers: Row[];
  links: Row[];
  mentions: Row[];
  log: Row[];
}

const LS_TOKEN = "irg-hub-token";
const LS_ME = "irg-hub-me";

export const S = {
  data: null as Data | null,
  token: localStorage.getItem(LS_TOKEN) || "",
  me: Number(localStorage.getItem(LS_ME)) || 0,
  tab: "home",
  sub: "", // which sub-committee page is open: an id, "general", or "" for the list
  open: new Set<string>(), // which <details> are open, so a refresh keeps them
  lessonFilter: "all",
  gaggleFilter: "all",
};

export const D = () => S.data!;

export function setToken(token: string) {
  S.token = token;
  if (token) localStorage.setItem(LS_TOKEN, token);
  else localStorage.removeItem(LS_TOKEN);
}

export function setMe(id: number) {
  S.me = id;
  if (id) localStorage.setItem(LS_ME, String(id));
  else localStorage.removeItem(LS_ME);
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public data: Row) {
    super(message);
  }
}

export async function api(path: string, body?: unknown): Promise<Row> {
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
    throw new ApiError("Couldn't reach the site. Check your internet and try again.", 0, {});
  }
  let data: Row = {};
  try {
    data = await res.json();
  } catch { /* not JSON */ }
  if (!res.ok || data.ok === false) {
    throw new ApiError(data.message || "Something went wrong. Please try again.", res.status, data);
  }
  return data;
}

export async function load() {
  S.data = (await api("/api/uncon/hub/state")) as Data;
}

/** One change to one item. Reloads everything afterwards. */
export async function write(table: string, action: string, extra: Row = {}): Promise<Row> {
  const res = await api("/api/uncon/hub/items", { table, action, actor: S.me, ...extra });
  await load();
  return res;
}

// ---------------------------------------------------------------- lookups

export const person = (id: unknown) => D().people.find((p) => p.id === id);
export const committee = (id: unknown) => D().committees.find((c) => c.id === id);
export const byId = (table: keyof Data, id: unknown) => (D()[table] as Row[]).find((r) => r.id === id);
export const personName = (id: unknown) => person(id)?.name ?? "Nobody yet";

export const sortedCommittees = () => [...D().committees].sort((a, b) => a.sort - b.sort || a.id - b.id);
export const sortedPeople = () => [...D().people].sort((a, b) => a.name.localeCompare(b.name));

/** Open to-dos first by due date (undated last), then finished ones, newest first. */
export function sortTasks(list: Row[]): Row[] {
  return [...list].sort((a, b) =>
    a.done - b.done ||
    (a.done ? (b.done_at ?? 0) - (a.done_at ?? 0) : (a.due || "9999").localeCompare(b.due || "9999") || a.id - b.id));
}

// ---------------------------------------------------------------- formatting

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export const UNCON_DAY = "2027-06-18";

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const atNoon = (ymd: string) => new Date(`${ymd}T12:00:00`);

export const daysUntil = (ymd: string) =>
  Math.round((atNoon(ymd).getTime() - atNoon(today()).getTime()) / 86400000);

export function fmtDate(ymd: string, long = false): string {
  if (!ymd) return "";
  const d = atNoon(ymd);
  const opts: Intl.DateTimeFormatOptions = long
    ? { weekday: "long", month: "long", day: "numeric", year: "numeric" }
    : { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) };
  return d.toLocaleDateString("en-US", opts);
}

export function dueText(t: Row): string {
  if (!t.due) return "";
  if (t.done) return `was due ${fmtDate(t.due)}`;
  const n = daysUntil(t.due);
  if (n < 0) return `<span class="hub-late">overdue since ${fmtDate(t.due)}</span>`;
  if (n === 0) return `<span class="hub-late">due today</span>`;
  if (n === 1) return "due tomorrow";
  return `due ${fmtDate(t.due)}`;
}

/** "10:00 AM Pacific / 1:00 PM Eastern" from a Pacific "HH:MM". Both zones keep the same 3-hour gap all year. */
export function clock(hhmm: string, shift = 0): string {
  const [h, m] = hhmm.split(":").map(Number);
  const total = ((h + shift) * 60 + m + 1440) % 1440;
  const hh = Math.floor(total / 60);
  return `${hh % 12 || 12}${total % 60 ? ":" + String(total % 60).padStart(2, "0") : ""} ${hh < 12 ? "AM" : "PM"}`;
}
export const bothZones = (hhmm: string) => (hhmm ? `${clock(hhmm)} Pacific / ${clock(hhmm, 3)} Eastern` : "Time not set");

export function ago(ts: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} hr ago`;
  const days = Math.round(mins / 1440);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** Where a to-do was tagged, in words. */
export function sourceText(t: Row): string {
  if (!t.src_table) return "";
  if (t.src_table === "meetings") {
    const m = byId("meetings", t.src_id);
    return m ? `from the ${fmtDate(m.date)} meeting` : "from a meeting";
  }
  if (t.src_table === "committees") return "from the sub-committee notes";
  if (t.src_table === "decisions") return "from a decision";
  if (t.src_table === "lessons") return "from a lesson";
  if (t.src_table === "sessions") {
    const x = byId("sessions", t.src_id);
    return x ? `from the session "${x.title}"` : "from a session";
  }
  if (t.src_table === "volunteers") return "from a volunteer's notes";
  if (t.src_table === "questions") return "from an open question";
  if (t.src_table === "nominations") return "from a nomination's notes";
  if (t.src_table === "memorial") return "from a memorial entry's notes";
  return "";
}

/**
 * Free text as HTML: line breaks kept, links made clickable, and each @name
 * drawn as a chip that opens its to-do (struck through once done).
 */
export function richText(text: string, table: string, id: number, field: string): string {
  if (!text) return "";
  const handles = new Map<string, Row>(D().people.map((p) => [normHandle(p.handle), p]));
  const mine = D().mentions.filter((m) => m.src_table === table && m.src_id === id && m.src_field === field);
  const linkify = (s: string) =>
    esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g, (u) => `<a class="hub-a" href="${u}" target="_blank" rel="noopener">${u}</a>`);

  const lines = text.split("\n").map((line) => {
    const title = titleOf(line.replace(TAG, (w, before, name) => (handles.has(normHandle(name)) ? before : w)));
    let out = "";
    let last = 0;
    for (const m of line.matchAll(TAG)) {
      const start = m.index! + m[1].length;
      out += linkify(line.slice(last, start));
      const p = handles.get(normHandle(m[2]));
      if (!p) {
        out += `<span class="hub-chip unknown" title="No one by that name">@${esc(m[2])}</span>`;
      } else {
        const link = mine.find((x) => x.person_id === p.id && x.auto_title === title);
        const task = link && byId("tasks", link.task_id);
        out += task
          ? `<button type="button" class="hub-chip${task.done ? " done" : ""}" data-act="edit" data-table="tasks" data-id="${task.id}" title="${task.done ? "Done" : "Open the to-do"}">@${esc(p.handle)}</button>`
          : `<span class="hub-chip plain">@${esc(p.handle)}</span>`;
      }
      last = m.index! + m[0].length;
    }
    return out + linkify(line.slice(last));
  });
  return `<p class="hub-text">${lines.join("\n")}</p>`;
}
