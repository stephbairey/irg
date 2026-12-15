// POST /api/uncon/hub/videos   { videos: [{ sid, kind, gaggle, title, status, duration, flags, received }] }
// The video worker reports every submission here, so the Trackers tab can
// show what has arrived. Tools key only; a browser session cannot write this.

import { fail } from "../_lib";
import { type HubEnv, guard, hasKey, putVideos } from "./_hub";

export const onRequestPost = async ({ request, env }: { request: Request; env: HubEnv }) => {
  const refused = await guard(env, request);
  if (refused) return refused;
  if (!hasKey(env, request)) return fail("Not allowed.", 403);
  let body: Record<string, any>;
  try {
    body = await request.json();
  } catch {
    return fail("Could not read that.");
  }
  return putVideos(env.UNCON_DB, body.videos);
};
