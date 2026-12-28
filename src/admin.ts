import { getSettings, now } from "./db.ts";
import type { Env } from "./env.ts";
import { HttpError, json, readJson, str } from "./http.ts";
import { blocksFor, parseWindows } from "./slots.ts";
import { addDays, isDate, isValidTimeZone, localParts, zonedToUtc } from "./time.ts";

// Flags are worked out from booking history, so correcting a status also corrects the flag.
const FLAGS = `
  (SELECT COUNT(*) FROM bookings x WHERE x.client_id = c.id AND x.status = 'no_show') AS no_shows,
  (SELECT COUNT(*) FROM bookings x WHERE x.client_id = c.id AND x.status = 'cancelled' AND x.cancelled_by = 'client') AS cancels`;

async function bookingsWhere(env: Env, where: string, ...params: unknown[]) {
  const [bookings, people] = await env.DB.batch<any>([
    env.DB.prepare(
      `SELECT b.id, b.start_at, b.end_at, b.status, b.cancelled_by, b.late_cancel, b.contact_name,
              c.id AS client_id, c.phone, c.email, c.notes, ${FLAGS}
       FROM bookings b JOIN clients c ON c.id = b.client_id WHERE ${where} ORDER BY b.start_at`,
    ).bind(...params),
    env.DB.prepare(
      `SELECT p.booking_id, p.name, p.services, p.duration_min FROM booking_people p
       JOIN bookings b ON b.id = p.booking_id WHERE ${where} ORDER BY p.id`,
    ).bind(...params),
  ]);
  return bookings.results.map((b) => ({
    ...b,
    people: people.results
      .filter((p) => p.booking_id === b.id)
      .map((p) => ({ name: p.name, duration: p.duration_min, services: JSON.parse(p.services).map((s: { name: string }) => s.name) })),
  }));
}

async function listBookings(env: Env, url: URL) {
  const s = await getSettings(env);
  const from = url.searchParams.get("from") ?? localParts(now(), s.timezone).date;
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 1, 1), 62);
  if (!isDate(from)) throw new HttpError(400, "Invalid date");
  const start = zonedToUtc(from, 0, s.timezone) ?? zonedToUtc(from, 60, s.timezone)!;
  const endDate = addDays(from, days);
  const end = zonedToUtc(endDate, 0, s.timezone) ?? zonedToUtc(endDate, 60, s.timezone)!;
  return json({ from, timezone: s.timezone, bookings: await bookingsWhere(env, "b.start_at >= ? AND b.start_at < ?", start, end) });
}

async function setStatus(env: Env, id: number, req: Request) {
  const body = await readJson(req);
  const status = String(body.status);
  if (!["booked", "completed", "no_show", "cancelled"].includes(status)) throw new HttpError(400, "Invalid status");
  const cancelledBy = status === "cancelled" ? (body.cancelledBy === "barber" ? "barber" : "client") : null;
  const b = await env.DB.prepare("SELECT start_at, end_at, status FROM bookings WHERE id = ?")
    .bind(id).first<{ start_at: number; end_at: number; status: string }>();
  if (!b) throw new HttpError(404, "Booking not found");
  const late = cancelledBy === "client" && b.start_at - now() < 86400 ? 1 : 0;

  const statements = [
    env.DB.prepare("UPDATE bookings SET status = ?, cancelled_by = ?, late_cancel = ? WHERE id = ?")
      .bind(status, cancelledBy, late, id),
  ];
  if (status === "cancelled") {
    statements.push(env.DB.prepare("DELETE FROM booking_slots WHERE booking_id = ?").bind(id));
  } else if (b.status === "cancelled") {
    statements.push(
      env.DB.prepare("INSERT INTO booking_slots (slot_at, booking_id) SELECT value, ? FROM json_each(?)")
        .bind(id, JSON.stringify(blocksFor(b.start_at, (b.end_at - b.start_at) / 60))),
    );
  }
  try {
    await env.DB.batch(statements);
  } catch (e) {
    if (String(e).includes("UNIQUE constraint")) throw new HttpError(409, "That time has since been booked by someone else");
    throw e;
  }
  return json({ ok: true });
}

async function listClients(env: Env, url: URL) {
  const q = `%${(url.searchParams.get("q") ?? "").slice(0, 60).replace(/[%_\\]/g, "\\$&")}%`;
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.phone, c.email, c.notes, ${FLAGS} FROM clients c
     WHERE c.name LIKE ?1 ESCAPE '\\' OR c.phone LIKE ?1 ESCAPE '\\' ORDER BY c.name LIMIT 200`,
  ).bind(q).all();
  return json({ clients: results });
}

async function clientDetail(env: Env, id: number) {
  const client = await env.DB.prepare(`SELECT c.id, c.name, c.phone, c.email, c.notes, ${FLAGS} FROM clients c WHERE c.id = ?`).bind(id).first();
  if (!client) throw new HttpError(404, "Client not found");
  const s = await getSettings(env);
  return json({ client, timezone: s.timezone, bookings: await bookingsWhere(env, "b.client_id = ?", id) });
}

async function saveNotes(env: Env, id: number, req: Request) {
  const notes = str((await readJson(req)).notes, 4000, "Notes");
  await env.DB.prepare("UPDATE clients SET notes = ? WHERE id = ?").bind(notes, id).run();
  return json({ ok: true });
}

async function getSetup(env: Env) {
  const s = await getSettings(env);
  const [weekly, special, notices, services] = await env.DB.batch<any>([
    env.DB.prepare("SELECT weekday, start_min, end_min FROM weekly_hours ORDER BY weekday, start_min"),
    env.DB.prepare("SELECT date, windows, label FROM special_days WHERE date >= ? ORDER BY date").bind(localParts(now(), s.timezone).date),
    env.DB.prepare("SELECT id, message, starts_on, ends_on FROM notices ORDER BY id DESC"),
    env.DB.prepare("SELECT id, name, duration_min, price_cents, active FROM services ORDER BY id"),
  ]);
  return json({
    settings: s,
    weekly: Array.from({ length: 7 }, (_, d) => weekly.results.filter((w) => w.weekday === d).map((w) => [w.start_min, w.end_min])),
    specialDays: special.results.map((r) => ({ ...r, windows: JSON.parse(r.windows) })),
    notices: notices.results,
    services: services.results,
  });
}

async function saveWeekly(env: Env, req: Request) {
  const { weekly } = await readJson(req);
  if (!Array.isArray(weekly) || weekly.length !== 7) throw new HttpError(400, "Invalid hours");
  const rows = weekly.flatMap((day, weekday) => {
    const windows = parseWindows(day);
    if (!windows) throw new HttpError(400, "Check your hours: end must be after start, in 5-minute steps, without overlaps");
    return windows.map(([a, b]) => env.DB.prepare("INSERT INTO weekly_hours (weekday, start_min, end_min) VALUES (?, ?, ?)").bind(weekday, a, b));
  });
  await env.DB.batch([env.DB.prepare("DELETE FROM weekly_hours"), ...rows]);
  return json({ ok: true });
}

async function saveSpecialDay(env: Env, req: Request) {
  const body = await readJson(req);
  if (!isDate(body.date)) throw new HttpError(400, "Pick a date");
  const windows = parseWindows(body.windows);
  if (!windows) throw new HttpError(400, "Check the hours for this day");
  await env.DB.prepare("INSERT OR REPLACE INTO special_days (date, windows, label) VALUES (?, ?, ?)")
    .bind(body.date, JSON.stringify(windows), str(body.label, 100, "Label")).run();
  return json({ ok: true });
}

async function addNotice(env: Env, req: Request) {
  const body = await readJson(req);
  const message = str(body.message, 500, "Message", true);
  const date = (v: unknown) => (v ? (isDate(v) ? v : null) : null);
  await env.DB.prepare("INSERT INTO notices (message, starts_on, ends_on, created_at) VALUES (?, ?, ?, ?)")
    .bind(message, date(body.startsOn), date(body.endsOn), now()).run();
  return json({ ok: true });
}

async function saveService(env: Env, req: Request) {
  const body = await readJson(req);
  const name = str(body.name, 60, "Name", true);
  const duration = Number(body.durationMin);
  if (!Number.isInteger(duration) || duration < 5 || duration > 240 || duration % 5) {
    throw new HttpError(400, "Length must be 5 to 240 minutes, in 5-minute steps");
  }
  const price = body.priceCents === null || body.priceCents === undefined ? null : Number(body.priceCents);
  if (price !== null && (!Number.isInteger(price) || price < 0)) throw new HttpError(400, "Invalid price");
  const active = body.active === false ? 0 : 1;
  if (body.id) {
    await env.DB.prepare("UPDATE services SET name = ?, duration_min = ?, price_cents = ?, active = ? WHERE id = ?")
      .bind(name, duration, price, active, Number(body.id)).run();
  } else {
    await env.DB.prepare("INSERT INTO services (name, duration_min, price_cents, active) VALUES (?, ?, ?, ?)")
      .bind(name, duration, price, active).run();
  }
  return json({ ok: true });
}

async function saveSettings(env: Env, req: Request) {
  const body = await readJson(req);
  const updates: [string, string][] = [];
  const text = (key: string, max: number, required = false) => {
    if (key in body) updates.push([key, str(body[key], max, key.replace(/_/g, " "), required)]);
  };
  text("business_name", 60, true);
  text("intersection", 100);
  text("city", 60);
  text("full_address", 200);
  text("contact_text", 160);
  for (const key of ["address_in_confirmation", "address_in_reminders"]) {
    if (key in body) updates.push([key, body[key] === true || body[key] === "1" ? "1" : "0"]);
  }
  if ("timezone" in body) {
    const tz = String(body.timezone);
    if (!isValidTimeZone(tz)) throw new HttpError(400, "Unknown time zone");
    updates.push(["timezone", tz]);
  }
  for (const [key, min, max] of [["min_notice_min", 0, 10080], ["max_days_ahead", 1, 60]] as const) {
    if (!(key in body)) continue;
    const n = Number(body[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${key.replace(/_/g, " ")} must be ${min} to ${max}`);
    updates.push([key, String(n)]);
  }
  if (updates.length) {
    await env.DB.batch(updates.map(([k, v]) => env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(k, v)));
  }
  return json({ ok: true });
}

export async function adminRoute(env: Env, req: Request, url: URL): Promise<Response> {
  const route = `${req.method} ${url.pathname.slice("/api/admin".length)}`;
  const id = (re: RegExp) => { const m = route.match(re); return m ? Number(m[1]) : null; };
  let n: number | null;

  if (route === "GET /bookings") return listBookings(env, url);
  if ((n = id(/^POST \/bookings\/(\d+)\/status$/)) !== null) return setStatus(env, n, req);
  if (route === "GET /clients") return listClients(env, url);
  if ((n = id(/^GET \/clients\/(\d+)$/)) !== null) return clientDetail(env, n);
  if ((n = id(/^PUT \/clients\/(\d+)\/notes$/)) !== null) return saveNotes(env, n, req);
  if (route === "GET /setup") return getSetup(env);
  if (route === "PUT /weekly") return saveWeekly(env, req);
  if (route === "PUT /special-days") return saveSpecialDay(env, req);
  if (route.startsWith("DELETE /special-days/")) {
    await env.DB.prepare("DELETE FROM special_days WHERE date = ?").bind(route.split("/")[2]).run();
    return json({ ok: true });
  }
  if (route === "POST /notices") return addNotice(env, req);
  if ((n = id(/^DELETE \/notices\/(\d+)$/)) !== null) {
    await env.DB.prepare("DELETE FROM notices WHERE id = ?").bind(n).run();
    return json({ ok: true });
  }
  if (route === "POST /services") return saveService(env, req);
  if (route === "PUT /settings") return saveSettings(env, req);
  if (route === "GET /messages") {
    const { results } = await env.DB.prepare("SELECT created_at, phone, kind, status, detail FROM sms_log ORDER BY id DESC LIMIT 100").all();
    return json({ messages: results, testMode: env.SMS_MODE === "log" });
  }
  throw new HttpError(404, "Not found");
}
