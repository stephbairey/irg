// The Memories page (D094): grannies remembering the grannies in the memorial list.
//
// Behind the gaggle password (the same one as the song form), checked here on
// the server, so no name, photo or memory reaches a browser that has not given it.
//
//   POST /api/uncon/memories/login   password + Turnstile -> session token (30 days)
//   GET  /api/uncon/memories/list    the grannies remembered, and every memory
//   POST /api/uncon/memories/save    add a memory, or change one
//   GET  /api/uncon/memories/photo   one square headshot from the private bucket
//   POST /api/uncon/memories/remove  the Web Granny's tools key only: take one down or put it back
//
// The list of grannies is the memorial tracker in the planning hub: an entry
// shows here once the committee marks it complete.

import { type R2BucketLike, clean, fail, hmacHex, json, sameOrigin, timingSafeEqual } from "../_lib";
import { type D1Like, ensureSchema } from "../hub/_hub";

export interface MemEnv {
  UNCON_DB: D1Like;
  UNCON_BUCKET?: R2BucketLike;
  SUBMIT_PASSWORD: string;
  TURNSTILE_SECRET?: string;
}

export const SESSION_DAYS = 30;
export const MAX_NAME = 120;
// Nobody is told about a limit, and nobody should ever meet this one (about 3,500 words).
export const MAX_TEXT = 20000;

const sessionKey = (env: MemEnv) => `uncon-memories:${env.TURNSTILE_SECRET ?? ""}:${env.SUBMIT_PASSWORD}`;

export async function signSession(env: MemEnv): Promise<{ token: string; expires: number }> {
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  return { token: `${expires}.${await hmacHex(sessionKey(env), `memories.${expires}`)}`, expires };
}

async function checkSession(env: MemEnv, request: Request): Promise<boolean> {
  const header = request.headers.get("Authorization") || "";
  const [expText, sig] = header.replace(/^Bearer\s+/i, "").split(".");
  const exp = Number(expText);
  if (!sig || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  return timingSafeEqual(sig, await hmacHex(sessionKey(env), `memories.${exp}`));
}

/** Names only, never values. */
export function notSetUp(env: MemEnv): Response | null {
  const missing = (["UNCON_DB", "SUBMIT_PASSWORD"] as const).filter((n) => !env[n]);
  return missing.length ? json({ ok: false, message: "This page is not set up yet.", missing }, 503) : null;
}

/** Returns a refusal, or null when the request may go ahead. */
export async function guard(env: MemEnv, request: Request): Promise<Response | null> {
  const absent = notSetUp(env);
  if (absent) return absent;
  if (!sameOrigin(request)) return fail("Bad origin.", 403);
  if (!(await checkSession(env, request))) return fail("Please enter the password again.", 401);
  await ensureSchema(env.UNCON_DB);
  return null;
}

/** Only entries the committee has finished are shown. */
const SHOWN = "archived = 0 AND status = 'complete'";

export async function readEverything(db: D1Like) {
  const grannies = (await db.prepare(
    `SELECT id, name, gaggle, dates, tribute, headshot FROM memorial WHERE ${SHOWN} ORDER BY name COLLATE NOCASE`,
  ).all()).results;
  const memories = (await db.prepare(
    `SELECT m.id, m.memorial_id, m.name, m.text, m.created_at, m.updated_at FROM memories m
       JOIN memorial g ON g.id = m.memorial_id
      WHERE m.archived = 0 AND g.archived = 0 AND g.status = 'complete'
      ORDER BY m.created_at DESC, m.id DESC`,
  ).all()).results;
  return { grannies, memories };
}

/** Add a memory (no id) or change one (id + base, the updated_at the browser last saw). */
export async function saveMemory(db: D1Like, body: Record<string, any>): Promise<Response> {
  const name = clean(body.name, MAX_NAME);
  const text = clean(body.text, MAX_TEXT, true);
  if (!name) return fail("Please add your name.");
  if (!text) return fail("Please write your memory before saving.");
  const now = Date.now();

  if (body.id === undefined || body.id === null || body.id === "") {
    const gid = Number(body.memorial_id);
    const granny = Number.isInteger(gid)
      ? await db.prepare(`SELECT id FROM memorial WHERE id = ? AND ${SHOWN}`).bind(gid).first()
      : null;
    if (!granny) return fail("We could not find that granny. Go back to the list and try again.", 404);
    // The same words sent twice in a row (a double click, a retry) make one memory.
    const twin = await db.prepare(
      "SELECT id FROM memories WHERE memorial_id = ? AND name = ? AND text = ? AND archived = 0",
    ).bind(gid, name, text).first<{ id: number }>();
    if (twin) return json({ ok: true, id: twin.id, already: true });
    const res = await db.prepare(
      "INSERT INTO memories (created_at, updated_at, updated_by, memorial_id, name, text) VALUES (?,?,?,?,?,?)",
    ).bind(now, now, name, gid, name, text).run();
    return json({ ok: true, id: res.meta.last_row_id });
  }

  const id = Number(body.id);
  const old = Number.isInteger(id)
    ? await db.prepare("SELECT * FROM memories WHERE id = ? AND archived = 0").bind(id).first<Record<string, any>>()
    : null;
  if (!old) return fail("That memory is no longer here.", 404);
  if (Number(body.base) !== old.updated_at) {
    return json({ ok: false, conflict: true, message: "Someone else just changed this memory. Reload the page to see it, then try again." }, 409);
  }
  if (old.name === name && old.text === text) return json({ ok: true, id, unchanged: true });
  await db.batch([
    db.prepare("INSERT INTO memory_versions (memory_id, ts, name, text) VALUES (?,?,?,?)").bind(id, old.updated_at, old.name, old.text),
    db.prepare("UPDATE memories SET name = ?, text = ?, updated_at = ?, updated_by = ? WHERE id = ?").bind(name, text, now, name, id),
  ]);
  return json({ ok: true, id });
}

/** Where a granny's headshot lives in the bucket. The value comes from memorial.headshot. */
export const photoKey = (file: string) => `memorial/${file}`;
export const PHOTO_FILE = /^[a-z0-9][a-z0-9._-]{0,70}\.jpg$/;
