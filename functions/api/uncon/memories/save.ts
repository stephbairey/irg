// POST /api/uncon/memories/save
// Add a memory, or change one. Any granny with the password may do either.

import { fail } from "../_lib";
import { type MemEnv, guard, saveMemory } from "./_mem";

export const onRequestPost = async ({ request, env }: { request: Request; env: MemEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read that.");
  }
  return saveMemory(env.UNCON_DB, body);
};
