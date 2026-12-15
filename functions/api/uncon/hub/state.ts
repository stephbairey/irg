// GET /api/uncon/hub/state
// Everything the planning page shows. The data is small, so it comes whole.

import { json } from "../_lib";
import { type HubEnv, guard, readAll, readLog } from "./_hub";

export const onRequestGet = async ({ request, env }: { request: Request; env: HubEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  return json({
    ok: true,
    now: Date.now(),
    ...(await readAll(env.UNCON_DB)),
    log: await readLog(env.UNCON_DB, 40),
  });
};
