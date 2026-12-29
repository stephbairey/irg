// GET /api/uncon/memories/photo?id=<memorial id>
// One square headshot from the private bucket. The page fetches it with the
// session token and shows it from memory, so the picture has no public address.

import { fail } from "../_lib";
import { type MemEnv, PHOTO_FILE, guard, photoKey } from "./_mem";

export const onRequestGet = async ({ request, env }: { request: Request; env: MemEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  const id = Number(new URL(request.url).searchParams.get("id"));
  const row = Number.isInteger(id)
    ? await env.UNCON_DB.prepare(
        "SELECT headshot FROM memorial WHERE id = ? AND archived = 0 AND status = 'complete'",
      ).bind(id).first<{ headshot: string }>()
    : null;
  if (!row?.headshot || !PHOTO_FILE.test(row.headshot) || !env.UNCON_BUCKET) return fail("No photo.", 404);
  const object = (await env.UNCON_BUCKET.get(photoKey(row.headshot))) as unknown as { body: ReadableStream } | null;
  if (!object) return fail("No photo.", 404);
  return new Response(object.body, {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" },
  });
};
