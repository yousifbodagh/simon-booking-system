import { adminRoute } from "./admin.ts";
import { login, logout, requireAdmin } from "./auth.ts";
import type { Env } from "./env.ts";
import { HttpError, json } from "./http.ts";
import { availability, publicInfo, requestCode, verifyCode } from "./public.ts";
import { cleanUp, sendDueReminders } from "./reminders.ts";

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8 || !env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
    throw new HttpError(503, "Setup incomplete: set the ADMIN_PASSWORD (8+ characters) and SESSION_SECRET (16+) secrets");
  }
  const origin = req.headers.get("origin");
  if (req.method !== "GET" && origin && new URL(origin).host !== url.host) throw new HttpError(403, "Forbidden");

  const key = `${req.method} ${url.pathname}`;
  // Changes with every deployment; the installed admin app uses it to refresh itself.
  if (key === "GET /api/version") return json({ version: env.CF_VERSION_METADATA?.id ?? "dev" });
  if (key === "GET /api/info") return publicInfo(env);
  if (key === "GET /api/availability") return availability(env, url);
  if (key === "POST /api/bookings") return requestCode(env, req);
  if (key === "POST /api/bookings/verify") return verifyCode(env, req, ctx);
  if (key === "POST /api/admin/login") return login(env, req);
  if (key === "POST /api/admin/logout") return logout();
  if (url.pathname.startsWith("/api/admin/")) {
    await requireAdmin(env, req);
    return adminRoute(env, req, url, ctx);
  }
  throw new HttpError(404, "Not found");
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  },
  async scheduled(_event, env) {
    await sendDueReminders(env);
    await cleanUp(env);
  },
} satisfies ExportedHandler<Env>;
