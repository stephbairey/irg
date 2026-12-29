// POST /api/uncon/memories/login
// Checks the gaggle password (and Turnstile, when the site has it) and hands
// back a session token good for 30 days.

import { fail, json, sameOrigin, timingSafeEqual, verifyTurnstile } from "../_lib";
import { ensureSchema } from "../hub/_hub";
import { type MemEnv, notSetUp, signSession } from "./_mem";

export const onRequestPost = async ({ request, env }: { request: Request; env: MemEnv }) => {
  const absent = notSetUp(env);
  if (absent) return absent;
  if (!sameOrigin(request)) return fail("Bad origin.", 403);

  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read that.");
  }

  if (env.TURNSTILE_SECRET &&
      !(await verifyTurnstile(env as any, String(body["cf-turnstile-response"] ?? ""), request))) {
    return fail("Spam check failed. Refresh the page and try again.", 403);
  }
  if (!timingSafeEqual(String(body.password ?? "").trim(), env.SUBMIT_PASSWORD.trim())) {
    return fail("That's not the right password. Ask any granny in your gaggle.", 401);
  }

  await ensureSchema(env.UNCON_DB);
  return json({ ok: true, ...(await signSession(env)) });
};
