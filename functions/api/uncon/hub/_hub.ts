// UnCon Planning Hub: shared server code (Cloudflare Pages Functions + D1).
//
//   POST /api/uncon/hub/login   committee password (+ Turnstile) -> session token
//   GET  /api/uncon/hub/state   everything the page shows
//   POST /api/uncon/hub/items   create / update / archive / restore one item
//   GET  /api/uncon/hub/export  full dump, for the nightly backup
//
// Sign-in is one shared committee password. Who did what is an honour system:
// the browser sends the id of the name its user picked.

import { clean, fail, hmacHex, json, sameOrigin, timingSafeEqual } from "../_lib";
import { HANDLE, normHandle, parseMentions } from "./_mentions";

// Minimal shapes of the D1 binding, so this compiles without workers-types.
interface D1Stmt {
  bind(...values: unknown[]): D1Stmt;
  first<T = Record<string, any>>(): Promise<T | null>;
  all<T = Record<string, any>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { last_row_id: number; changes: number } }>;
}
export interface D1Like {
  prepare(query: string): D1Stmt;
  batch(statements: D1Stmt[]): Promise<unknown[]>;
}

export interface HubEnv {
  UNCON_DB: D1Like;
  UNCON_COMMITTEE_PASSWORD: string; // NOT the gaggle password: every gaggle knows that one
  TURNSTILE_SECRET?: string;
  // Optional. Lets the Web Granny's own tools (imports from meeting notes, the
  // video worker, the nightly backup) in without the browser spam check.
  UNCON_HUB_KEY?: string;
}

export const SESSION_DAYS = 30;

// ---------------------------------------------------------------- schema

const COMMON = `id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS people (${COMMON}, name TEXT NOT NULL, handle TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS committees (${COMMON}, name TEXT NOT NULL, blurb TEXT NOT NULL DEFAULT '',
     notes TEXT NOT NULL DEFAULT '', members TEXT NOT NULL DEFAULT '[]', sort INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS tasks (${COMMON}, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
     committee_id INTEGER, owner_id INTEGER, due TEXT NOT NULL DEFAULT '',
     done INTEGER NOT NULL DEFAULT 0, done_at INTEGER, src_table TEXT, src_id INTEGER)`,
  `CREATE TABLE IF NOT EXISTS meetings (${COMMON}, date TEXT NOT NULL, time TEXT NOT NULL DEFAULT '',
     title TEXT NOT NULL DEFAULT '', agenda TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS decisions (${COMMON}, date TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
     committee_id INTEGER, meeting_id INTEGER)`,
  `CREATE TABLE IF NOT EXISTS lessons (${COMMON}, topic TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
     applies TEXT NOT NULL DEFAULT 'both', committee_id INTEGER, document_id INTEGER)`,
  `CREATE TABLE IF NOT EXISTS documents (${COMMON}, title TEXT NOT NULL, year INTEGER,
     about TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS nominations (${COMMON}, nominee TEXT NOT NULL, gaggle TEXT NOT NULL DEFAULT '',
     bio TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'received', notes TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS memorial (${COMMON}, name TEXT NOT NULL, gaggle TEXT NOT NULL DEFAULT '',
     dates TEXT NOT NULL DEFAULT '', tribute TEXT NOT NULL DEFAULT '', has_photo INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'name_only', notes TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS gaggles (${COMMON}, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unknown',
     note TEXT NOT NULL DEFAULT '')`,
  // Grannies who offered to help. Committee-only, so it may hold an email address.
  `CREATE TABLE IF NOT EXISTS volunteers (${COMMON}, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
     gaggle TEXT NOT NULL DEFAULT '', offered TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'answered',
     notes TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS links (${COMMON}, title TEXT NOT NULL, url TEXT NOT NULL, about TEXT NOT NULL DEFAULT '',
     sort INTEGER NOT NULL DEFAULT 0)`,
  // Open questions and parking-lot ideas: things said aloud that are nobody's job yet.
  `CREATE TABLE IF NOT EXISTS questions (${COMMON}, text TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'open',
     status TEXT NOT NULL DEFAULT 'open', answer TEXT NOT NULL DEFAULT '', committee_id INTEGER)`,
  // Start times are Pacific wall-clock time; the page shows Eastern beside it.
  `CREATE TABLE IF NOT EXISTS sessions (${COMMON}, day TEXT NOT NULL, start TEXT NOT NULL DEFAULT '',
     minutes INTEGER, kind TEXT NOT NULL DEFAULT 'other', title TEXT NOT NULL, host TEXT NOT NULL DEFAULT '',
     room TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idea', committee_id INTEGER,
     notes TEXT NOT NULL DEFAULT '')`,
  // Fed by the video worker, never edited by hand. One row per submission.
  `CREATE TABLE IF NOT EXISTS videos (${COMMON}, sid TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT '',
     gaggle TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
     duration TEXT NOT NULL DEFAULT '', flags TEXT NOT NULL DEFAULT '', received TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS mentions (id INTEGER PRIMARY KEY AUTOINCREMENT, src_table TEXT NOT NULL,
     src_id INTEGER NOT NULL, src_field TEXT NOT NULL, person_id INTEGER NOT NULL,
     task_id INTEGER NOT NULL, auto_title TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS mentions_src ON mentions (src_table, src_id, src_field)`,
  `CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
     actor TEXT NOT NULL, action TEXT NOT NULL, tbl TEXT NOT NULL, item_id INTEGER, summary TEXT NOT NULL)`,
  // Imports carry a reference; one already applied is skipped, so re-sending is harmless.
  `CREATE TABLE IF NOT EXISTS applied (ref TEXT PRIMARY KEY, ts INTEGER NOT NULL, tbl TEXT NOT NULL, item_id INTEGER)`,
  // The Memories page (D094): what grannies write about someone in the memorial list.
  // Written only through /api/uncon/memories/*, behind the gaggle password.
  `CREATE TABLE IF NOT EXISTS memories (${COMMON}, memorial_id INTEGER NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL)`,
  // Every edit keeps the wording it replaced, so nothing a granny wrote is ever lost.
  `CREATE TABLE IF NOT EXISTS memory_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id INTEGER NOT NULL,
     ts INTEGER NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL)`,
];

// Subcommittees as set on 10 Nov 2026. Names only; people are added in the app.
const SEED_COMMITTEES: [string, string][] = [
  ["Workshops", "What we teach each other, and who leads it."],
  ["Speakers and Panels", "Keynote nominations and any panels."],
  ["Show and Tell", "Gaggle videos: guidelines, deadline, how we show them."],
  ["Memorials", "Honouring the grannies we have lost."],
  ["Outreach", "Reaching every gaggle and getting them to come."],
  ["Poster Page", "The parking lot and poster page."],
  ["Tech", "Zoom, the website, videos and training."],
];

// Columns added after a table first shipped. Each runs alone; "duplicate column" means it is already there.
const MIGRATIONS = [
  `ALTER TABLE meetings ADD COLUMN zoom TEXT NOT NULL DEFAULT ''`,
  // Contact details for the People tab. They live here, behind the committee password, and nowhere else.
  `ALTER TABLE people ADD COLUMN full_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE people ADD COLUMN gaggle TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE people ADD COLUMN email TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE people ADD COLUMN phone TEXT NOT NULL DEFAULT ''`,
  // Memorial slides can carry two photos, and a photo can be too small to show large.
  `ALTER TABLE memorial ADD COLUMN photo2 INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE memorial ADD COLUMN photo_small INTEGER NOT NULL DEFAULT 0`,
  // The address gaggles write to for this subcommittee, shown on its card.
  `ALTER TABLE committees ADD COLUMN email TEXT NOT NULL DEFAULT ''`,
  // Set once a square headshot is in the bucket for the Memories page; the value names the file.
  `ALTER TABLE memorial ADD COLUMN headshot TEXT NOT NULL DEFAULT ''`,
];

let ready: Promise<void> | null = null;

/** Creates the tables on first use, so there is no separate install step. */
export function ensureSchema(db: D1Like): Promise<void> {
  ready ??= (async () => {
    await db.batch(SCHEMA.map((q) => db.prepare(q)));
    for (const q of MIGRATIONS) {
      try {
        await db.prepare(q).run();
      } catch (e) {
        if (!/duplicate column/i.test(String((e as Error)?.message ?? e))) throw e;
      }
    }
    const n = await db.prepare("SELECT COUNT(*) AS n FROM committees").first<{ n: number }>();
    if (!n?.n) {
      const now = Date.now();
      await db.batch(SEED_COMMITTEES.map(([name, blurb], i) =>
        db.prepare("INSERT INTO committees (created_at, updated_at, name, blurb, sort) VALUES (?,?,?,?,?)")
          .bind(now, now, name, blurb, i)));
    }
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

// ---------------------------------------------------------------- fields

type Field =
  | { k: "text"; max: number; ml?: boolean; req?: boolean; tag?: boolean }
  | { k: "handle" }
  | { k: "ref"; table: string }
  | { k: "ids" } // JSON list of people ids
  | { k: "date"; req?: boolean }
  | { k: "time" }
  | { k: "bool" }
  | { k: "int"; min: number; max: number }
  | { k: "enum"; opts: string[] }
  | { k: "url" };

/** Every table and field the browser may write. Anything else is ignored. */
export const TABLES: Record<string, Record<string, Field>> = {
  people: {
    name: { k: "text", max: 60, req: true },
    handle: { k: "handle" },
    full_name: { k: "text", max: 120 },
    gaggle: { k: "text", max: 120 },
    email: { k: "text", max: 200 },
    phone: { k: "text", max: 40 },
  },
  committees: {
    name: { k: "text", max: 80, req: true },
    blurb: { k: "text", max: 300 },
    email: { k: "text", max: 200 },
    notes: { k: "text", max: 20000, ml: true, tag: true },
    members: { k: "ids" },
    sort: { k: "int", min: 0, max: 999 },
  },
  tasks: {
    title: { k: "text", max: 300, req: true },
    notes: { k: "text", max: 2000, ml: true },
    committee_id: { k: "ref", table: "committees" },
    owner_id: { k: "ref", table: "people" },
    due: { k: "date" },
    done: { k: "bool" },
  },
  meetings: {
    date: { k: "date", req: true },
    time: { k: "text", max: 80 },
    title: { k: "text", max: 120 },
    zoom: { k: "url" },
    agenda: { k: "text", max: 10000, ml: true, tag: true },
    notes: { k: "text", max: 40000, ml: true, tag: true },
  },
  decisions: {
    date: { k: "date" },
    text: { k: "text", max: 2000, ml: true, req: true, tag: true },
    committee_id: { k: "ref", table: "committees" },
    meeting_id: { k: "ref", table: "meetings" },
  },
  lessons: {
    topic: { k: "text", max: 60 },
    text: { k: "text", max: 1500, ml: true, req: true, tag: true },
    applies: { k: "enum", opts: ["both", "zoom", "in_person"] },
    committee_id: { k: "ref", table: "committees" },
    document_id: { k: "ref", table: "documents" },
  },
  nominations: {
    nominee: { k: "text", max: 120, req: true },
    gaggle: { k: "text", max: 120 },
    bio: { k: "text", max: 2500, ml: true },
    status: { k: "enum", opts: ["received", "bio_requested", "complete", "not_eligible"] },
    notes: { k: "text", max: 2000, ml: true, tag: true },
  },
  memorial: {
    name: { k: "text", max: 120, req: true },
    gaggle: { k: "text", max: 120 },
    dates: { k: "text", max: 80 },
    tribute: { k: "text", max: 2500, ml: true },
    has_photo: { k: "bool" },
    photo2: { k: "bool" },
    photo_small: { k: "bool" },
    headshot: { k: "text", max: 80 },
    status: { k: "enum", opts: ["name_only", "asked", "complete"] },
    notes: { k: "text", max: 2000, ml: true, tag: true },
  },
  gaggles: {
    name: { k: "text", max: 120, req: true },
    status: { k: "enum", opts: ["unknown", "contacted", "replied", "coming", "not_coming", "no_contact"] },
    note: { k: "text", max: 300 },
  },
  volunteers: {
    name: { k: "text", max: 120, req: true },
    email: { k: "text", max: 200 },
    gaggle: { k: "text", max: 120 },
    offered: { k: "text", max: 1500, ml: true },
    status: { k: "enum", opts: ["answered", "discussing", "joined"] },
    notes: { k: "text", max: 2000, ml: true, tag: true },
  },
  links: {
    title: { k: "text", max: 120, req: true },
    url: { k: "url" },
    about: { k: "text", max: 300 },
    sort: { k: "int", min: 0, max: 999 },
  },
  questions: {
    text: { k: "text", max: 1000, ml: true, req: true, tag: true },
    kind: { k: "enum", opts: ["open", "parking"] },
    status: { k: "enum", opts: ["open", "settled"] },
    answer: { k: "text", max: 600, ml: true },
    committee_id: { k: "ref", table: "committees" },
  },
  sessions: {
    day: { k: "date", req: true },
    start: { k: "time" },
    minutes: { k: "int", min: 5, max: 720 },
    kind: { k: "enum", opts: ["workshop", "social", "show_and_tell", "memorial", "speaker", "plenary", "business", "training", "other"] },
    title: { k: "text", max: 200, req: true },
    host: { k: "text", max: 160 },
    room: { k: "text", max: 80 },
    status: { k: "enum", opts: ["idea", "planned", "confirmed"] },
    committee_id: { k: "ref", table: "committees" },
    notes: { k: "text", max: 3000, ml: true, tag: true },
  },
  documents: {
    title: { k: "text", max: 200, req: true },
    year: { k: "int", min: 1987, max: 2100 },
    about: { k: "text", max: 300 },
    url: { k: "url" },
  },
};

// "memories" is read here (for the backup and the Web Granny's notices) but is not in TABLES:
// the planning page cannot write it.
export const READ_TABLES = [...Object.keys(TABLES), "videos", "mentions", "memories"];

const LABEL: Record<string, string> = {
  people: "person", committees: "subcommittee", tasks: "to-do", meetings: "meeting",
  decisions: "decision", lessons: "lesson", documents: "document",
  nominations: "nomination", memorial: "memorial entry", gaggles: "gaggle", sessions: "session", questions: "question",
  volunteers: "volunteer", links: "link",
};

type Checked = { v: unknown } | { error: string };

async function check(db: D1Like, name: string, f: Field, value: unknown): Promise<Checked> {
  switch (f.k) {
    case "text": {
      const v = clean(value, f.max, !!f.ml);
      return f.req && !v ? { error: `Please fill in the ${name}.` } : { v };
    }
    case "handle": {
      const v = clean(value, 31).replace(/^@/, "");
      return HANDLE.test(v) && !v.endsWith("-")
        ? { v }
        : { error: "A tag name is letters, numbers or hyphens, starting with a letter, with no spaces." };
    }
    case "ref": {
      if (value === null || value === "" || value === undefined) return { v: null };
      const id = Number(value);
      if (!Number.isInteger(id)) return { error: `Bad ${name}.` };
      const row = await db.prepare(`SELECT id FROM ${f.table} WHERE id = ?`).bind(id).first();
      return row ? { v: id } : { error: `That ${name} no longer exists.` };
    }
    case "ids": {
      const list = Array.isArray(value) ? value : [];
      const ids = [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
      return { v: JSON.stringify(ids) };
    }
    case "date": {
      const v = clean(value, 10);
      if (!v) return f.req ? { error: "Please choose a date." } : { v: "" };
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
        ? { v } : { error: "That date doesn't look right." };
    }
    case "time": {
      const v = clean(value, 5);
      return !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? { v } : { error: "That time doesn't look right." };
    }
    case "bool":
      return { v: value === true || value === 1 ? 1 : 0 };
    case "int": {
      if (value === null || value === "" || value === undefined) return { v: null };
      const n = Number(value);
      return Number.isInteger(n) && n >= f.min && n <= f.max ? { v: n } : { error: `Bad ${name}.` };
    }
    case "enum":
      return f.opts.includes(String(value)) ? { v: String(value) } : { error: `Bad ${name}.` };
    case "url": {
      const v = clean(value, 500);
      if (!v) return { v: "" };
      try {
        const u = new URL(v);
        if (u.protocol === "https:" || u.protocol === "http:") return { v: u.toString() };
      } catch { /* fall through */ }
      return { error: "The link should start with https://" };
    }
  }
}

// ---------------------------------------------------------------- sessions

const sessionKey = (env: HubEnv) =>
  `uncon-hub:${env.TURNSTILE_SECRET ?? ""}:${env.UNCON_COMMITTEE_PASSWORD}`;

export async function signSession(env: HubEnv): Promise<{ token: string; expires: number }> {
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  return { token: `${expires}.${await hmacHex(sessionKey(env), `hub.${expires}`)}`, expires };
}

async function checkSession(env: HubEnv, request: Request): Promise<boolean> {
  const header = request.headers.get("Authorization") || "";
  const [expText, sig] = header.replace(/^Bearer\s+/i, "").split(".");
  const exp = Number(expText);
  if (!sig || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  return timingSafeEqual(sig, await hmacHex(sessionKey(env), `hub.${exp}`));
}

/** Names only, never values: tells the Web Granny which setting is absent. */
export function notSetUp(env: HubEnv): Response | null {
  const missing = (["UNCON_DB", "UNCON_COMMITTEE_PASSWORD"] as const).filter((n) => !env[n]);
  return missing.length
    ? json({ ok: false, message: "The planning page is not set up yet.", missing }, 503)
    : null;
}

/** True when the request carries the tools key (at least 32 characters). */
export function hasKey(env: HubEnv, request: Request): boolean {
  const key = (env.UNCON_HUB_KEY ?? "").trim();
  const sent = (request.headers.get("Authorization") || "").replace(/^Key\s+/i, "");
  return key.length >= 32 && /^Key\s/i.test(request.headers.get("Authorization") || "") && timingSafeEqual(sent, key);
}

/** Returns a refusal, or null when the request may go ahead. */
export async function guard(env: HubEnv, request: Request): Promise<Response | null> {
  const absent = notSetUp(env);
  if (absent) return absent;
  if (!sameOrigin(request)) return fail("Bad origin.", 403);
  if (!hasKey(env, request) && !(await checkSession(env, request))) return fail("Please sign in again.", 401);
  await ensureSchema(env.UNCON_DB);
  return null;
}

// ---------------------------------------------------------------- reading

export async function readAll(db: D1Like, withArchived = false) {
  const out: Record<string, any[]> = {};
  for (const t of READ_TABLES) {
    const where = withArchived || t === "mentions" ? "" : " WHERE archived = 0";
    out[t] = (await db.prepare(`SELECT * FROM ${t}${where} ORDER BY id`).all()).results;
  }
  for (const c of out.committees) {
    try { c.members = JSON.parse(c.members); } catch { c.members = []; }
  }
  return out;
}

export const readLog = async (db: D1Like, limit: number) =>
  (await db.prepare("SELECT * FROM log ORDER BY id DESC LIMIT ?").bind(limit).all()).results;

// ---------------------------------------------------------------- writing

const short = (s: string, n = 70) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function describe(table: string, row: Record<string, any>): string {
  const what = row.title || row.name || row.nominee || row.text || row.date || "";
  return `${LABEL[table]}: ${short(String(what).split("\n")[0])}`;
}

const logIt = (db: D1Like, actor: string, action: string, tbl: string, id: number, summary: string) =>
  db.prepare("INSERT INTO log (ts, actor, action, tbl, item_id, summary) VALUES (?,?,?,?,?,?)")
    .bind(Date.now(), actor, action, tbl, id, summary).run();

/**
 * Brings the to-dos made from one text field in line with what the text says
 * now. Returns the to-dos it created and the @names that matched nobody.
 */
async function syncMentions(
  db: D1Like, table: string, row: Record<string, any>, field: string, actor: string,
) {
  const people = (await db.prepare("SELECT id, handle FROM people WHERE archived = 0").all()).results;
  const handles = new Map<string, number>(people.map((p) => [normHandle(p.handle), p.id]));
  const { entries, unknown } = parseMentions(String(row[field] ?? ""), handles);

  const old = (await db.prepare(
    "SELECT * FROM mentions WHERE src_table = ? AND src_id = ? AND src_field = ? ORDER BY id",
  ).bind(table, row.id, field).all()).results;

  const freeOld = new Set(old.map((o) => o.id));
  const fresh: typeof entries = [];
  // 1. Lines that have not changed.
  for (const e of entries) {
    const same = old.find((o) => freeOld.has(o.id) && o.person_id === e.person_id && o.auto_title === e.title);
    if (same) freeOld.delete(same.id);
    else fresh.push(e);
  }
  // 2. Lines that were reworded: same person, in order.
  const created: Record<string, any>[] = [];
  const now = Date.now();
  const committee = table === "committees" ? row.id : (row.committee_id ?? null);
  for (const e of fresh) {
    const was = old.find((o) => freeOld.has(o.id) && o.person_id === e.person_id);
    if (was) {
      freeOld.delete(was.id);
      // Only reword a to-do nobody has touched since it was made.
      await db.prepare(
        "UPDATE tasks SET title = ?, updated_at = ?, updated_by = ? WHERE id = ? AND title = ? AND done = 0 AND archived = 0",
      ).bind(e.title, now, actor, was.task_id, was.auto_title).run();
      await db.prepare("UPDATE mentions SET auto_title = ? WHERE id = ?").bind(e.title, was.id).run();
      continue;
    }
    // 3. New lines.
    const made = await db.prepare(
      `INSERT INTO tasks (created_at, updated_at, updated_by, title, committee_id, owner_id, src_table, src_id)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).bind(now, now, actor, e.title, committee, e.person_id, table, row.id).run();
    const taskId = made.meta.last_row_id;
    await db.prepare(
      "INSERT INTO mentions (src_table, src_id, src_field, person_id, task_id, auto_title) VALUES (?,?,?,?,?,?)",
    ).bind(table, row.id, field, e.person_id, taskId, e.title).run();
    await logIt(db, actor, "tagged", "tasks", taskId, `to-do: ${short(e.title)}`);
    created.push((await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(taskId).first())!);
  }
  // 4. Lines that were deleted: forget the link, keep the to-do.
  for (const id of freeOld) await db.prepare("DELETE FROM mentions WHERE id = ?").bind(id).run();

  return { created, unknown };
}

export async function writeItem(db: D1Like, body: Record<string, any>, trusted = false): Promise<Response> {
  const table = String(body.table ?? "");
  const spec = TABLES[table];
  if (!spec) return fail("Unknown kind of item.");
  const action = String(body.action ?? "");
  if (!["create", "update", "archive", "restore"].includes(action)) return fail("Unknown action.");

  // Who is doing this. A new member may add herself before she has a name.
  let actor = "";
  const actorId = Number(body.actor);
  if (Number.isInteger(actorId)) {
    const p = await db.prepare("SELECT name FROM people WHERE id = ? AND archived = 0").bind(actorId).first();
    actor = p?.name ?? "";
  }
  // Imports only: where the change came from, and a reference so it is applied once.
  const via = trusted ? clean(body.via, 80) : "";
  if (actor && via) actor = `${actor} (${via})`;
  const ref = trusted ? clean(body.ref, 80) : "";
  if (ref) {
    const seen = await db.prepare("SELECT tbl, item_id FROM applied WHERE ref = ?").bind(ref).first();
    if (seen) return json({ ok: true, skipped: true, already: seen, made: [], unknown: [] });
  }
  if (!actor && !(table === "people" && action === "create")) {
    return fail("Pick your name first, so we know who made the change.", 403);
  }

  const input = body.values && typeof body.values === "object" ? body.values : {};
  const values: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(spec)) {
    if (!(name in input)) {
      if (action === "create" && "req" in f && f.req) return fail(`Please fill in the ${name}.`);
      if (action === "create" && f.k === "handle") return fail("Please choose a tag name.");
      continue;
    }
    const r = await check(db, name, f, input[name]);
    if ("error" in r) return fail(r.error);
    values[name] = r.v;
  }

  if (table === "people" && typeof values.handle === "string") {
    const clash = await db.prepare("SELECT id FROM people WHERE lower(handle) = ? AND id != ?")
      .bind(values.handle.toLowerCase(), Number(body.id) || 0).first();
    if (clash) return fail(`Someone already has the tag @${values.handle}. Try adding an initial.`);
  }

  const now = Date.now();
  let row: Record<string, any> | null;
  let verb = action;

  if (action === "create") {
    actor ||= String(values.name ?? "");
    const cols = ["created_at", "updated_at", "updated_by", ...Object.keys(values)];
    const res = await db.prepare(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    ).bind(now, now, actor, ...Object.values(values)).run();
    row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(res.meta.last_row_id).first();
    verb = "added";
  } else {
    const id = Number(body.id);
    row = Number.isInteger(id) ? await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first() : null;
    if (!row) return fail("That item no longer exists.", 404);
    if (Number(body.base) !== row.updated_at) {
      return json({
        ok: false, conflict: true, item: row,
        message: `${row.updated_by || "Someone"} changed this while you had it open.`,
      }, 409);
    }
    const stamp = Math.max(now, row.updated_at + 1);
    if (action === "update") {
      if (table === "tasks" && "done" in values) {
        values.done_at = values.done ? now : null;
        verb = values.done === row.done ? "changed" : values.done ? "finished" : "reopened";
      } else verb = "changed";
      const sets = Object.keys(values).map((k) => `${k} = ?`);
      await db.prepare(
        `UPDATE ${table} SET ${[...sets, "updated_at = ?", "updated_by = ?"].join(", ")} WHERE id = ?`,
      ).bind(...Object.values(values), stamp, actor, id).run();
    } else {
      await db.prepare(`UPDATE ${table} SET archived = ?, updated_at = ?, updated_by = ? WHERE id = ?`)
        .bind(action === "archive" ? 1 : 0, stamp, actor, id).run();
      verb = action === "archive" ? "archived" : "restored";
    }
    row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
  }
  if (!row) return fail("Could not save.", 500);

  await logIt(db, actor, verb, table, row.id, describe(table, row));
  if (ref) await db.prepare("INSERT INTO applied (ref, ts, tbl, item_id) VALUES (?,?,?,?)").bind(ref, now, table, row.id).run();

  const made: Record<string, any>[] = [];
  const unknown: string[] = [];
  if (action === "create" || action === "update") {
    for (const [name, f] of Object.entries(spec)) {
      if (f.k === "text" && f.tag && name in values) {
        const r = await syncMentions(db, table, row, name, actor);
        made.push(...r.created);
        for (const u of r.unknown) if (!unknown.includes(u)) unknown.push(u);
      }
    }
  }
  if (table === "committees") {
    try { row.members = JSON.parse(row.members); } catch { row.members = []; }
  }
  return json({ ok: true, item: row, made, unknown });
}

// ---------------------------------------------------------------- video feed

const VIDEO_FIELDS = ["kind", "gaggle", "title", "status", "duration", "flags", "received"] as const;

/** The worker's view of every submission. Never the submitter's name or email. */
export async function putVideos(db: D1Like, list: unknown): Promise<Response> {
  if (!Array.isArray(list) || list.length > 2000) return fail("Bad list.");
  const now = Date.now();
  let changed = 0;
  for (const raw of list) {
    const sid = clean(raw?.sid, 40);
    if (!/^u27-\d{8}-[a-z2-7]{10}$/.test(sid)) continue;
    const v = VIDEO_FIELDS.map((f) => clean(raw[f], f === "title" || f === "flags" ? 300 : 160));
    const old = await db.prepare("SELECT * FROM videos WHERE sid = ?").bind(sid).first();
    if (!old) {
      await db.prepare(
        `INSERT INTO videos (created_at, updated_at, updated_by, sid, ${VIDEO_FIELDS.join(", ")}) VALUES (?,?,?,?,${VIDEO_FIELDS.map(() => "?").join(",")})`,
      ).bind(now, now, "Video pipeline", sid, ...v).run();
      await logIt(db, "A new video", "arrived:", "videos", 0, short(`${v[1]}: ${v[2]}`));
      changed++;
    } else if (VIDEO_FIELDS.some((f, i) => old[f] !== v[i])) {
      await db.prepare(`UPDATE videos SET ${VIDEO_FIELDS.map((f) => `${f} = ?`).join(", ")}, updated_at = ? WHERE sid = ?`)
        .bind(...v, now, sid).run();
      changed++;
    }
  }
  return json({ ok: true, changed });
}
