import type { Env } from "./env.ts";
import { HttpError } from "./http.ts";

export const now = () => Math.floor(Date.now() / 1000);

export async function getSettings(env: Env): Promise<Record<string, string>> {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

/** Records an event and fails once more than `limit` have happened within the window. */
export async function rateLimit(env: Env, key: string, limit: number, windowSec: number) {
  const t = now();
  const [, count] = await env.DB.batch<{ n: number }>([
    env.DB.prepare("INSERT INTO rate_events (key, created_at) VALUES (?, ?)").bind(key, t),
    env.DB.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE key = ? AND created_at > ?").bind(key, t - windowSec),
  ]);
  if (count.results[0].n > limit) throw new HttpError(429, "Too many attempts. Please try again later.");
}
