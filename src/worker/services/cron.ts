import type { Env } from "../env";
import { now, run } from "../db/client";
import { rebuildFeeds } from "./publish";
import { autoUpdateIfAllowed, originFor } from "./update";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Daily maintenance:
 * - prune expired auth challenges and old delivery logs
 * - rebuild feeds so KV stays warm even when no page was published
 * - check the release manifest and apply patch/minor updates when enabled
 */
export async function scheduled(env: Env): Promise<void> {
  const timestamp = now();

  try {
    await run(
      env.DB,
      "DELETE FROM auth_challenges WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)",
      timestamp - DAY,
      timestamp - 7 * DAY,
    );
    await run(env.DB, "DELETE FROM email_logs WHERE created_at < ?", timestamp - 90 * DAY);
    await run(env.DB, "DELETE FROM activity_log WHERE created_at < ?", timestamp - 180 * DAY);
  } catch (error) {
    console.error("CFPress scheduled cleanup failed", error instanceof Error ? error.message : String(error));
  }

  const origin = await originFor(env);
  if (origin) {
    try {
      await rebuildFeeds(env, origin);
    } catch (error) {
      console.error("CFPress scheduled feed rebuild failed", error instanceof Error ? error.message : String(error));
    }
  }

  try {
    await autoUpdateIfAllowed(env, origin);
  } catch (error) {
    console.error("CFPress scheduled update check failed", error instanceof Error ? error.message : String(error));
  }
}
