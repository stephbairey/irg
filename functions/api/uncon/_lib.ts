// Shared helpers for the UnCon video upload endpoints (Cloudflare Pages Functions).
//
// Flow: POST /api/uncon/start   password + Turnstile + form fields -> submission id + upload token
//       PUT  /api/uncon/part    one 8 MiB chunk at a time, straight into R2 via the bucket binding
//       PUT  /api/uncon/cover   optional cover picture
//       POST /api/uncon/complete  stitches the parts and writes ready.json for the worker to find
//
// Nothing here touches WordPress. The processing worker polls the bucket for
// incoming/<id>/ready.json.

export interface Env {
  UNCON_BUCKET: R2BucketLike;
  SUBMIT_PASSWORD: string; // same gaggle password as /submit/
  TURNSTILE_SECRET: string;
  UNCON_UPLOAD_SECRET?: string; // optional: signs upload tokens (see signingKey)
}

/**
 * Key that signs upload tokens. Uses UNCON_UPLOAD_SECRET when it is set;
 * otherwise falls back to the two server-only secrets the site already has,
 * so the intake needs no extra setting to work.
 */
export function signingKey(env: Env): string {
  return env.UNCON_UPLOAD_SECRET || `uncon-upload:${env.TURNSTILE_SECRET}:${env.SUBMIT_PASSWORD}`;
}

// Minimal shapes of the R2 binding, so this compiles without workers-types.
export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | string, opts?: unknown): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  head(key: string): Promise<{ size: number } | null>;
  createMultipartUpload(key: string, opts?: unknown): Promise<{ uploadId: string }>;
  resumeMultipartUpload(key: string, uploadId: string): {
    uploadPart(n: number, body: ArrayBuffer): Promise<{ partNumber: number; etag: string }>;
    complete(parts: { partNumber: number; etag: string }[]): Promise<{ size: number }>;
    abort(): Promise<void>;
  };
}

export const KINDS = ["show_and_tell", "memorial", "speaker", "workshop"] as const;
export const VIDEO_EXTENSIONS = [
  "mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp", "3g2", "mts", "m2ts", "wmv", "mpg", "mpeg",
];
export const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic",
};

export const PART_SIZE = 8 * 1024 * 1024; // every part but the last must be exactly this
export const MAX_FILE_SIZE = 3 * 1024 * 1024 * 1024; // 3 GB
export const MAX_COVER_SIZE = 15 * 1024 * 1024;
export const TOKEN_TTL_SECONDS = 24 * 3600;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

export const fail = (message: string, status = 400) => json({ ok: false, message }, status);

export const videoKey = (id: string) => `incoming/${id}/original`;
export const metaKey = (id: string) => `incoming/${id}/meta.json`;
export const readyKey = (id: string) => `incoming/${id}/ready.json`;
export const coverKey = (id: string) => `incoming/${id}/cover`;

export const ID_PATTERN = /^u27-\d{8}-[a-z2-7]{10}$/;

export function newSubmissionId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const rand = [...bytes].map((b) => alphabet[b % 32]).join("");
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `u27-${day}-${rand}`;
}

/** Browsers send Origin on POST/PUT. Refuse requests from other sites. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Token that lets one browser keep uploading parts for one submission. */
export async function signUploadToken(env: Env, id: string, uploadId: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  return `${exp}.${await hmacHex(signingKey(env), `${id}.${uploadId}.${exp}`)}`;
}

export async function checkUploadToken(
  env: Env, id: string, uploadId: string, token: string,
): Promise<boolean> {
  if (!env.TURNSTILE_SECRET || !env.SUBMIT_PASSWORD || !ID_PATTERN.test(id)) return false;
  const [expText, sig] = (token || "").split(".");
  const exp = Number(expText);
  if (!sig || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  return timingSafeEqual(sig, await hmacHex(signingKey(env), `${id}.${uploadId}.${exp}`));
}

export async function verifyTurnstile(env: Env, token: string, request: Request): Promise<boolean> {
  if (!token || !env.TURNSTILE_SECRET) return false;
  const body = new FormData();
  body.append("secret", env.TURNSTILE_SECRET);
  body.append("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) body.append("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", body,
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

/** Trimmed, length-capped, control characters removed. */
export function clean(value: unknown, max: number, multiline = false): string {
  if (typeof value !== "string") return "";
  const stripped = multiline
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n")
    : value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
  return stripped.trim().slice(0, max);
}

export async function readMeta(env: Env, id: string): Promise<Record<string, any> | null> {
  const obj = await env.UNCON_BUCKET.get(metaKey(id));
  if (!obj) return null;
  try {
    return JSON.parse(await obj.text());
  } catch {
    return null;
  }
}

export const putJson = (env: Env, key: string, value: unknown) =>
  env.UNCON_BUCKET.put(key, JSON.stringify(value, null, 2), {
    httpMetadata: { contentType: "application/json" },
  });
