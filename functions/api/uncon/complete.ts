// POST /api/uncon/complete  { id, uploadId, token, parts: [{ partNumber, etag }] }
// Stitches the uploaded parts into one object and writes ready.json, the
// marker the processing worker polls for. Safe to call twice.

import {
  type Env, PART_SIZE, checkUploadToken, fail, json, putJson, readMeta, readyKey,
  sameOrigin, videoKey,
} from "./_lib";

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }) => {
  if (!sameOrigin(request)) return fail("Bad origin.", 403);
  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read the request.");
  }
  const id = String(body.id ?? "");
  const uploadId = String(body.uploadId ?? "");

  if (!(await checkUploadToken(env, id, uploadId, String(body.token ?? "")))) {
    return fail("This upload has expired. Refresh the page and start again.", 401);
  }
  const meta = await readMeta(env, id);
  if (!meta || meta.source?.upload_id !== uploadId) return fail("Unknown upload.", 404);

  // Already finished (a retry after a dropped response).
  if (await env.UNCON_BUCKET.get(readyKey(id))) return json({ ok: true, id });

  const total = Math.ceil(meta.source.size / PART_SIZE);
  const parts = Array.isArray(body.parts)
    ? body.parts
        .map((p: any) => ({ partNumber: Number(p?.partNumber), etag: String(p?.etag ?? "") }))
        .filter((p: any) => Number.isInteger(p.partNumber) && p.etag)
        .sort((a: any, b: any) => a.partNumber - b.partNumber)
    : [];
  if (parts.length !== total || parts.some((p: any, i: number) => p.partNumber !== i + 1)) {
    return fail("Some of the video didn't arrive. Please try sending it again.");
  }

  try {
    await env.UNCON_BUCKET.resumeMultipartUpload(videoKey(id), uploadId).complete(parts);
  } catch {
    return fail("Storage hiccup while finishing. Trying again usually works.", 502);
  }
  const stored = await env.UNCON_BUCKET.head(videoKey(id));
  if (!stored || stored.size !== meta.source.size) {
    return fail("The video arrived incomplete. Please try sending it again.", 502);
  }

  await putJson(env, readyKey(id), { ...meta, ready: new Date().toISOString() });
  return json({ ok: true, id });
};
