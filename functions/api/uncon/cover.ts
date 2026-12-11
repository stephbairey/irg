// PUT /api/uncon/cover?id=&uploadId=&token=
// Optional cover picture, sent before /complete. One request, 15 MB at most.

import {
  type Env, IMAGE_TYPES, MAX_COVER_SIZE, checkUploadToken, coverKey, fail, json,
  metaKey, putJson, readMeta, sameOrigin,
} from "./_lib";

export const onRequestPut = async ({ request, env }: { request: Request; env: Env }) => {
  if (!sameOrigin(request)) return fail("Bad origin.", 403);
  const q = new URL(request.url).searchParams;
  const id = q.get("id") ?? "";
  const uploadId = q.get("uploadId") ?? "";

  if (!(await checkUploadToken(env, id, uploadId, q.get("token") ?? ""))) {
    return fail("This upload has expired. Refresh the page and start again.", 401);
  }
  const meta = await readMeta(env, id);
  if (!meta || meta.source?.upload_id !== uploadId) return fail("Unknown upload.", 404);

  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  const ext = IMAGE_TYPES[type];
  if (!ext) return fail("The cover picture should be a JPEG, PNG, WebP or HEIC photo.");
  if (Number(request.headers.get("Content-Length")) > MAX_COVER_SIZE) {
    return fail("The cover picture is over 15 MB.", 413);
  }
  const data = await request.arrayBuffer();
  if (!data.byteLength || data.byteLength > MAX_COVER_SIZE) {
    return fail("The cover picture is over 15 MB.", 413);
  }

  await env.UNCON_BUCKET.put(coverKey(id), data, { httpMetadata: { contentType: type } });
  meta.cover = { extension: ext, content_type: type, size: data.byteLength };
  await putJson(env, metaKey(id), meta);
  return json({ ok: true });
};
