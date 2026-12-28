import { hmac, safeEqual } from "./crypto.ts";
import { now, rateLimit } from "./db.ts";
import type { Env } from "./env.ts";
import { HttpError, json, readJson } from "./http.ts";

const COOKIE = "admin_session";
const TTL = 14 * 86400;

// The password is part of the signature, so changing it signs everyone out.
const sign = (env: Env, expires: number) => hmac(env.SESSION_SECRET, `admin:${expires}:${env.ADMIN_PASSWORD}`);

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

export async function login(env: Env, req: Request): Promise<Response> {
  const { password } = await readJson(req);
  await rateLimit(env, `login:${req.headers.get("cf-connecting-ip") ?? "local"}`, 10, 900);
  const [a, b] = await Promise.all([hmac(env.SESSION_SECRET, String(password)), hmac(env.SESSION_SECRET, env.ADMIN_PASSWORD)]);
  if (!safeEqual(a, b)) throw new HttpError(401, "Wrong password");
  const expires = now() + TTL;
  return json({ ok: true }, 200, { "set-cookie": cookie(`${expires}.${await sign(env, expires)}`, TTL) });
}

export const logout = () => json({ ok: true }, 200, { "set-cookie": cookie("", 0) });

export async function requireAdmin(env: Env, req: Request) {
  const match = req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([0-9a-f]+)`));
  if (!match || Number(match[1]) < now() || !safeEqual(match[2], await sign(env, Number(match[1])))) {
    throw new HttpError(401, "Please sign in");
  }
}
