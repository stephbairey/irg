// PUT /api/uncon/part?id=&uploadId=&n=&token=
// One chunk of the video, streamed into the open R2 multipart upload.
// Safe to retry: re-sending part n simply replaces it.

import {
  type Env, PART_SIZE, checkUploadToken, fail, json, readMeta, sameOrigin, videoKey,
} from "./_lib";

export const onRequestPut = async ({ request, env }: { request: Request; env: Env }) => {
  if (!sameOrigin(request)) return fail("Bad origin.", 403);
  const q = new URL(request.url).searchParams;
  const id = q.get("id") ?? "";
  const uploadId = q.get("uploadId") ?? "";
  const n = Number(q.get("n"));

  if (!(await checkUploadToken(env, id, uploadId, q.get("token") ?? ""))) {
    return fail("This upload has expired. Refresh the page and start again.", 401);
  }
  const meta = await readMeta(env, id);
  if (!meta || meta.source?.upload_id !== uploadId) return fail("Unknown upload.", 404);

  const total = Math.ceil(meta.source.size / PART_SIZE);
  if (!Number.isInteger(n) || n < 1 || n > total) return fail("Bad part number.");
  const expected = n < total ? PART_SIZE : meta.source.size - PART_SIZE * (total - 1);

  const declared = Number(request.headers.get("Content-Length"));
  if (declared && declared !== expected) return fail("That chunk is the wrong size.");

  const data = await request.arrayBuffer();
  if (data.byteLength !== expected) return fail("That chunk is the wrong size.");

  try {
    const part = await env.UNCON_BUCKET
      .resumeMultipartUpload(videoKey(id), uploadId)
      .uploadPart(n, data);
    return json({ ok: true, partNumber: part.partNumber, etag: part.etag });
  } catch {
    return fail("Storage hiccup. Trying again usually works.", 502);
  }
};
