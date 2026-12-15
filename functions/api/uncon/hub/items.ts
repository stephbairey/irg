// POST /api/uncon/hub/items
// { table, action: create | update | archive | restore, id?, base?, values?, actor }
// `base` is the updated_at the browser last saw; a mismatch means someone
// else saved first, and the change is refused rather than overwriting theirs.

import { fail } from "../_lib";
import { type HubEnv, guard, hasKey, writeItem } from "./_hub";

export const onRequestPost = async ({ request, env }: { request: Request; env: HubEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read that.");
  }
  return writeItem(env.UNCON_DB, body, hasKey(env, request));
};
