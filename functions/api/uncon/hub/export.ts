// GET /api/uncon/hub/export
// Full dump, archived items and the whole change log included. For backups.

import { json } from "../_lib";
import { type HubEnv, guard, readAll, readLog } from "./_hub";

export const onRequestGet = async ({ request, env }: { request: Request; env: HubEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  return json({
    ok: true,
    exported_at: new Date().toISOString(),
    ...(await readAll(env.UNCON_DB, true)),
    log: await readLog(env.UNCON_DB, 100000),
    memory_versions: (await env.UNCON_DB.prepare("SELECT * FROM memory_versions ORDER BY id").all()).results,
  });
};
