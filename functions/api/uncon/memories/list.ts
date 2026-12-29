// GET /api/uncon/memories/list
// The grannies we remember and every memory left for them. Small, so it comes whole.

import { json } from "../_lib";
import { type MemEnv, guard, readEverything } from "./_mem";

export const onRequestGet = async ({ request, env }: { request: Request; env: MemEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  return json({ ok: true, ...(await readEverything(env.UNCON_DB)) });
};
