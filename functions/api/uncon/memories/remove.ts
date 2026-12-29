// POST /api/uncon/memories/remove   { id, restore? }
// The page has no Remove button, on purpose. This is the Web Granny's own way
// to take a memory down (or put it back), and it answers only to her tools key.
// Nothing is deleted: the row is archived.

import { fail, json } from "../_lib";
import { type HubEnv, ensureSchema, hasKey } from "../hub/_hub";

export const onRequestPost = async ({ request, env }: { request: Request; env: HubEnv }) => {
  if (!env.UNCON_DB) return fail("This page is not set up yet.", 503);
  if (!hasKey(env, request)) return fail("Not allowed.", 401);
  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read that.");
  }
  await ensureSchema(env.UNCON_DB);
  const id = Number(body.id);
  const row = Number.isInteger(id)
    ? await env.UNCON_DB.prepare("SELECT id FROM memories WHERE id = ?").bind(id).first()
    : null;
  if (!row) return fail("No such memory.", 404);
  const archived = body.restore ? 0 : 1;
  await env.UNCON_DB.prepare("UPDATE memories SET archived = ?, updated_at = ? WHERE id = ?").bind(archived, Date.now(), id).run();
  return json({ ok: true, id, archived });
};
