// POST /api/uncon/start
// Checks the gaggle password, Turnstile and the form fields, records the
// submission, and (when a file is coming) opens a multipart upload in R2.

import {
  type Env, KINDS, MAX_FILE_SIZE, PART_SIZE, VIDEO_EXTENSIONS,
  clean, fail, json, metaKey, newSubmissionId, putJson, readyKey, sameOrigin,
  signUploadToken, timingSafeEqual, verifyTurnstile, videoKey,
} from "./_lib";

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }) => {
  // Names only, never values: tells the Web Granny which setting is absent.
  const missing = (["UNCON_BUCKET", "SUBMIT_PASSWORD", "TURNSTILE_SECRET", "UNCON_UPLOAD_SECRET"] as const)
    .filter((name) => !env[name]);
  if (missing.length) {
    return json({ ok: false, message: "The upload form is not set up yet.", missing }, 503);
  }
  if (!sameOrigin(request)) return fail("Bad origin.", 403);

  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read the form.");
  }

  // Honeypot: pretend it worked so a bot learns nothing.
  if (clean(body.hp, 100)) return json({ ok: true, id: "u27-00000000-aaaaaaaaaa", mode: "link" });

  if (!timingSafeEqual(String(body.password ?? "").trim(), env.SUBMIT_PASSWORD.trim())) {
    return fail("That's not the right password. Refresh and try again.", 401);
  }
  if (!(await verifyTurnstile(env, String(body["cf-turnstile-response"] ?? ""), request))) {
    return fail("Spam check failed. Refresh the page and try again.", 403);
  }

  const kind = String(body.kind ?? "");
  if (!(KINDS as readonly string[]).includes(kind)) return fail("Choose what kind of video this is.");

  const fields = {
    kind,
    submitter_name: clean(body.name, 120),
    submitter_email: clean(body.email, 200),
    gaggle: clean(body.gaggle, 120),
    gaggle_display: clean(body.gaggle_display, 160),
    gaggle_listed: body.gaggle_listed === true,
    title: clean(body.title, 200),
    tune: clean(body.tune, 200),
    songwriters: clean(body.songwriters, 300),
    description: clean(body.description, 1000, true),
    lyrics: clean(body.lyrics, 20000, true),
    notes: clean(body.notes, 2000, true),
    permission: body.permission === true,
  };

  if (!fields.submitter_name) return fail("Please tell us your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.submitter_email)) {
    return fail("Please give an email address we can reach you at.");
  }
  if (!fields.gaggle) return fail("Please choose your gaggle.");
  if (!fields.title) return fail("Please give a title for the title card.");
  if (!fields.permission) return fail("We need your OK to post the video before you can send it.");

  const file = body.file && typeof body.file === "object" ? body.file : null;
  const link = clean(body.link, 1000);
  if (!file && !link) return fail("Add a video file, or paste a link to one.");

  const id = newSubmissionId();
  const meta: Record<string, any> = {
    id,
    received: new Date().toISOString(),
    ...fields,
    cover: null,
  };

  if (!file) {
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return fail("That link doesn't look right. It should start with https://");
    }
    if (url.protocol !== "https:") return fail("The link should start with https://");
    meta.source = { mode: "link", link: url.toString() };
    await putJson(env, metaKey(id), meta);
    // Link submissions go straight to the worker, which flags them for a human.
    await putJson(env, readyKey(id), { ...meta, ready: new Date().toISOString() });
    return json({ ok: true, id, mode: "link" });
  }

  const name = clean(file.name, 255);
  const size = Number(file.size);
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (!VIDEO_EXTENSIONS.includes(ext)) {
    return fail("That doesn't look like a video file. Phone videos (.mp4 or .mov) are perfect.");
  }
  if (!Number.isInteger(size) || size <= 0) return fail("That file looks empty.");
  if (size > MAX_FILE_SIZE) {
    return fail("That file is over 3 GB. Paste a link to it instead and we'll fetch it.");
  }

  const upload = await env.UNCON_BUCKET.createMultipartUpload(videoKey(id), {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  meta.source = {
    mode: "file", filename: name, extension: ext, size,
    content_type: clean(file.type, 100), upload_id: upload.uploadId,
  };
  await putJson(env, metaKey(id), meta);

  return json({
    ok: true,
    id,
    mode: "file",
    uploadId: upload.uploadId,
    token: await signUploadToken(env, id, upload.uploadId),
    partSize: PART_SIZE,
    parts: Math.ceil(size / PART_SIZE),
  });
};
