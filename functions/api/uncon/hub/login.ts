// POST /api/uncon/hub/login
// Checks the committee password (and Turnstile, when the site has it) and
// hands back a session token good for 30 days.

import { fail, json, sameOrigin, timingSafeEqual, verifyTurnstile } from "../_lib";
import { type HubEnv, ensureSchema, notSetUp, signSession } from "./_hub";

export const onRequestPost = async ({ request, env }: { request: Request; env: HubEnv }) => {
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
  if (!timingSafeEqual(String(body.password ?? "").trim(), env.UNCON_COMMITTEE_PASSWORD.trim())) {
    return fail("That's not the right password. Ask the Web Granny.", 401);
  }

  await ensureSchema(env.UNCON_DB);
  return json({ ok: true, ...(await signSession(env)) });
};
