import { getSettings, now } from "./db.ts";
import type { Env } from "./env.ts";
import { HttpError, json, readJson, str } from "./http.ts";
import { bookingText, changeText } from "./messages.ts";
import { normalizePhone } from "./phone.ts";
import { createBooking, parsePeople } from "./public.ts";
import { blocksFor, parseWindows } from "./slots.ts";
import { sendSms } from "./sms.ts";
import { addDays, isDate, isValidTimeZone, localParts, weekdayOf, zonedToUtc } from "./time.ts";

// Flags are worked out from booking history, so correcting a status also corrects the flag.
const FLAGS = `
  (SELECT COUNT(*) FROM bookings x WHERE x.client_id = c.id AND x.status = 'no_show') AS no_shows,
  (SELECT COUNT(*) FROM bookings x WHERE x.client_id = c.id AND x.status = 'cancelled' AND x.cancelled_by = 'client') AS cancels`;

async function bookingsWhere(env: Env, where: string, ...params: unknown[]) {
  const [bookings, people] = await env.DB.batch<any>([
    env.DB.prepare(
      `SELECT b.id, b.start_at, b.end_at, b.status, b.cancelled_by, b.late_cancel, b.contact_name, b.fee_cents, b.tip_cents,
              c.id AS client_id, c.alias, c.phone, c.email, c.notes, ${FLAGS}
       FROM bookings b JOIN clients c ON c.id = b.client_id WHERE ${where} ORDER BY b.start_at`,
    ).bind(...params),
    env.DB.prepare(
      `SELECT p.booking_id, p.name, p.services, p.duration_min FROM booking_people p
       JOIN bookings b ON b.id = p.booking_id WHERE ${where} ORDER BY p.id`,
    ).bind(...params),
  ]);
  return bookings.results.map((b) => {
    const mine = people.results.filter((p) => p.booking_id === b.id)
      .map((p) => ({ name: p.name, duration: p.duration_min, services: JSON.parse(p.services) as { name: string; price_cents: number | null }[] }));
    const prices = mine.flatMap((p) => p.services.map((s) => s.price_cents));
    return {
      ...b,
      // Price as it was when booked; null if any service had no price.
      quoted_cents: prices.some((c) => c === null) ? null : prices.reduce<number>((n, c) => n + c!, 0),
      people: mine.map((p) => ({ ...p, services: p.services.map((s) => s.name) })),
    };
  });
}

async function listBookings(env: Env, url: URL) {
  const s = await getSettings(env);
  const from = url.searchParams.get("from") ?? localParts(now(), s.timezone).date;
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 1, 1), 62);
  if (!isDate(from)) throw new HttpError(400, "Invalid date");
  const start = zonedToUtc(from, 0, s.timezone) ?? zonedToUtc(from, 60, s.timezone)!;
  const endDate = addDays(from, days);
  const end = zonedToUtc(endDate, 0, s.timezone) ?? zonedToUtc(endDate, 60, s.timezone)!;
    // Opening hours per date, so the calendar can shade closed time.
  const [weekly, special] = await env.DB.batch<any>([
    env.DB.prepare("SELECT weekday, start_min, end_min FROM weekly_hours ORDER BY start_min"),
    env.DB.prepare("SELECT date, windows FROM special_days WHERE date >= ? AND date < ?").bind(from, endDate),
  ]);
  const overrides = new Map<string, unknown>(special.results.map((r) => [r.date, JSON.parse(r.windows)]));
  const hours = Object.fromEntries(Array.from({ length: days }, (_, i) => addDays(from, i)).map((date) => [
    date,
    overrides.get(date) ?? weekly.results.filter((w) => w.weekday === weekdayOf(date)).map((w) => [w.start_min, w.end_min]),
  ]));
  return json({ from, timezone: s.timezone, hours, bookings: await bookingsWhere(env, "b.start_at >= ? AND b.start_at < ?", start, end) });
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
  // Tell the client when an upcoming appointment is cancelled or put back, if Simon asked to.
  const change = status === "cancelled" && b.status !== "cancelled" ? "cancelled" : status === "booked" && b.status === "cancelled" ? "restored" : null;
  let texted: boolean | null = null;
  if (change && body.sendText === true && b.end_at > now()) {
    texted = await textChange(env, id, change, { byBarber: cancelledBy === "barber" });
  }
  return json({ ok: true, texted });
}

async function textChange(env: Env, id: number, kind: "rescheduled" | "cancelled" | "restored", opts: { movedFrom?: number; byBarber?: boolean }) {
  const s = await getSettings(env);
  const [b] = await bookingsWhere(env, "b.id = ?", id);
  return sendSms(env, b.phone, changeText(kind, s, b.start_at, b.people, opts), kind === "cancelled" ? "cancelled" : kind === "restored" ? "confirmation" : "rescheduled");
}

/** Moves an appointment to another day or time, keeping its length. */
async function reschedule(env: Env, id: number, req: Request) {
  const body = await readJson(req);
  const s = await getSettings(env);
  const startAt = startTime(body, s.timezone);
  const b = await env.DB.prepare("SELECT start_at, end_at, status FROM bookings WHERE id = ?")
    .bind(id).first<{ start_at: number; end_at: number; status: string }>();
  if (!b) throw new HttpError(404, "Booking not found");
  if (b.status !== "booked") throw new HttpError(400, "Only a booked appointment can be moved");
  if (startAt === b.start_at) throw new HttpError(400, "That's already its time");
  const length = b.end_at - b.start_at;
  try {
    // One transaction: free the old blocks, take the new ones, and let the reminders go out again.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM booking_slots WHERE booking_id = ?").bind(id),
      env.DB.prepare("INSERT INTO booking_slots (slot_at, booking_id) SELECT value, ? FROM json_each(?)")
        .bind(id, JSON.stringify(blocksFor(startAt, length / 60))),
      env.DB.prepare(
        `UPDATE bookings SET start_at = ?, end_at = ?, moved_at = ?,
         reminder_24_at = NULL, reminder_24_tries = 0, reminder_1_at = NULL, reminder_1_tries = 0 WHERE id = ?`,
      ).bind(startAt, startAt + length, now(), id),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE constraint")) throw new HttpError(409, "That overlaps another appointment");
    throw e;
  }
  const texted = body.sendText === true && startAt + length > now() ? await textChange(env, id, "rescheduled", { movedFrom: b.start_at }) : null;
  return json({ ok: true, texted });
}

async function savePayment(env: Env, id: number, req: Request) {
  const body = await readJson(req);
  const cents = (v: unknown) => {
    if (v === null || v === undefined) return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000) throw new HttpError(400, "Enter an amount from $0 to $10,000");
    return v;
  };
  const res = await env.DB.prepare("UPDATE bookings SET fee_cents = ?, tip_cents = ? WHERE id = ?")
    .bind(cents(body.feeCents), cents(body.tipCents), id).run();
  if (!res.meta.changes) throw new HttpError(404, "Booking not found");
  return json({ ok: true });
}

function contact(body: Record<string, unknown>) {
  const name = str(body.name, 60, "Name", true);
  const phone = normalizePhone(body.phone);
  if (!phone) throw new HttpError(400, "Enter a 10-digit Canadian or US number");
  const email = str(body.email, 120, "Email");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "That email doesn't look right");
  return { name, phone, email };
}

async function addClient(env: Env, req: Request) {
  const body = await readJson(req);
  const c = contact(body);
  const row = await env.DB.prepare(
    "INSERT INTO clients (phone, name, alias, email, notes, created_at) VALUES (?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?) ON CONFLICT(phone) DO NOTHING RETURNING id",
  ).bind(c.phone, c.name, str(body.alias, 60, "Alias"), c.email, str(body.notes, 4000, "Notes"), now()).first<{ id: number }>();
  if (!row) throw new HttpError(409, "A client with that number already exists");
  return json({ id: row.id });
}

/** A date and minute-of-day typed by Simon, as UTC seconds. */
function startTime(body: Record<string, unknown>, tz: string) {
  const minutes = Number(body.startMin);
  if (!isDate(body.date) || !Number.isInteger(minutes) || minutes < 0 || minutes >= 1440 || minutes % 5) {
    throw new HttpError(400, "Pick a date, and a time in 5-minute steps");
  }
  const startAt = zonedToUtc(body.date, minutes, tz);
  if (startAt === null) throw new HttpError(400, "That time is skipped by the clock change");
  return startAt;
}

/** Simon's own bookings: no code, and any time he likes as long as it doesn't overlap another. */
async function addBooking(env: Env, req: Request, ctx: ExecutionContext) {
  const body = await readJson(req);
  const c = contact(body);
  const s = await getSettings(env);
  const startAt = startTime(body, s.timezone);
  const people = await parsePeople(env, body.people);
  if (!(await createBooking(env, { ...c, startAt, people }))) throw new HttpError(409, "That overlaps another appointment");
  if (body.sendText === true && startAt > now()) {
    ctx.waitUntil(sendSms(env, c.phone, bookingText("confirmation", s, startAt, people), "confirmation"));
  }
  return json({ ok: true });
}

async function sendConfirmation(env: Env, id: number) {
  const s = await getSettings(env);
  const [b] = await bookingsWhere(env, "b.id = ?", id);
  if (!b || b.status !== "booked" || b.start_at <= now()) throw new HttpError(400, "Only upcoming appointments can be confirmed by text");
  const people = await env.DB.prepare("SELECT name, services FROM booking_people WHERE booking_id = ? ORDER BY id")
    .bind(id).all<{ name: string; services: string }>();
  const text = bookingText("confirmation", s, b.start_at, people.results.map((p) => ({ name: p.name, services: JSON.parse(p.services) })));
  if (!(await sendSms(env, b.phone, text, "confirmation"))) throw new HttpError(502, "The text couldn't be sent. Check the Texts tab.");
  return json({ ok: true });
}

async function listClients(env: Env, url: URL) {
  const typed = (url.searchParams.get("q") ?? "").slice(0, 60);
  // A formatted number is matched on its digits.
  const term = /^[\d\s()+.\-]+$/.test(typed) ? typed.replace(/\D/g, "") : typed;
  const q = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.alias, c.phone, c.email, c.notes, ${FLAGS} FROM clients c
     WHERE c.alias LIKE ?1 ESCAPE '\\' OR c.name LIKE ?1 ESCAPE '\\' OR c.phone LIKE ?1 ESCAPE '\\' ORDER BY COALESCE(c.alias, c.name) COLLATE NOCASE LIMIT 200`,
  ).bind(q).all();
  return json({ clients: results });
}

async function clientDetail(env: Env, id: number) {
  const client = await env.DB.prepare(`SELECT c.id, c.name, c.alias, c.phone, c.email, c.notes, ${FLAGS} FROM clients c WHERE c.id = ?`).bind(id).first();
  if (!client) throw new HttpError(404, "Client not found");
  const s = await getSettings(env);
  return json({ client, timezone: s.timezone, bookings: await bookingsWhere(env, "b.client_id = ?", id) });
}

async function saveClient(env: Env, id: number, req: Request) {
  const body = await readJson(req);
  const notes = str(body.notes, 4000, "Notes");
  await env.DB.prepare("UPDATE clients SET notes = ?, alias = NULLIF(?, '') WHERE id = ?")
    .bind(notes, str(body.alias, 60, "Alias"), id).run();
  return json({ ok: true });
}

/** Phone contacts become clients; their contact name is stored as the private alias. */
async function importContacts(env: Env, req: Request) {
  const { contacts } = await readJson(req);
  if (!Array.isArray(contacts) || contacts.length > 150) throw new HttpError(400, "Send up to 150 contacts at a time");
  const byPhone = new Map<string, string>();
  let skipped = 0;
  for (const raw of contacts) {
    const c = (raw ?? {}) as { name?: unknown; phone?: unknown };
    const phone = normalizePhone(c.phone);
    const alias = typeof c.name === "string" ? c.name.trim().slice(0, 60) : "";
    if (phone && alias) byPhone.set(phone, alias);
    else skipped++;
  }
  const rows = JSON.stringify([...byPhone].map(([phone, alias]) => ({ phone, alias })));
  const { results } = await env.DB.prepare(
    "SELECT alias FROM clients WHERE phone IN (SELECT json_extract(value, '$.phone') FROM json_each(?))",
  ).bind(rows).all<{ alias: string | null }>();
  // name stays empty until they book, so an alias can never end up in a text. Existing aliases are kept.
  await env.DB.prepare(
    `INSERT INTO clients (phone, name, alias, created_at)
     SELECT json_extract(value, '$.phone'), '', json_extract(value, '$.alias'), ? FROM json_each(?) WHERE true
     ON CONFLICT(phone) DO UPDATE SET alias = COALESCE(clients.alias, excluded.alias)`,
  ).bind(now(), rows).run();
  const kept = results.filter((r) => r.alias).length;
  return json({ added: byPhone.size - results.length, updated: results.length - kept, kept, skipped });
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
  for (const key of ["address_in_confirmation", "address_in_reminders", "show_prices"]) {
    if (key in body) updates.push([key, body[key] === true || body[key] === "1" ? "1" : "0"]);
  }
  if ("timezone" in body) {
    const tz = String(body.timezone);
    if (!isValidTimeZone(tz)) throw new HttpError(400, "Unknown time zone");
    updates.push(["timezone", tz]);
  }
  for (const [key, min, max] of [["min_notice_min", 0, 10080], ["max_days_ahead", 1, 60], ["slot_window_min", 0, 1440], ["slot_step_min", 5, 60]] as const) {
    if (!(key in body)) continue;
    const n = Number(body[key]);
    if (!Number.isInteger(n) || n < min || n > max || (key === "slot_step_min" && n % 5)) throw new HttpError(400, `${key.replace(/_/g, " ")} must be ${min} to ${max}`);
    updates.push([key, String(n)]);
  }
  if (updates.length) {
    await env.DB.batch(updates.map(([k, v]) => env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(k, v)));
  }
  return json({ ok: true });
}

export async function adminRoute(env: Env, req: Request, url: URL, ctx: ExecutionContext): Promise<Response> {
  const route = `${req.method} ${url.pathname.slice("/api/admin".length)}`;
  const id = (re: RegExp) => { const m = route.match(re); return m ? Number(m[1]) : null; };
  let n: number | null;

  if (route === "GET /bookings") return listBookings(env, url);
  if ((n = id(/^POST \/bookings\/(\d+)\/status$/)) !== null) return setStatus(env, n, req);
  if ((n = id(/^POST \/bookings\/(\d+)\/payment$/)) !== null) return savePayment(env, n, req);
  if ((n = id(/^POST \/bookings\/(\d+)\/confirmation$/)) !== null) return sendConfirmation(env, n);
  if ((n = id(/^POST \/bookings\/(\d+)\/reschedule$/)) !== null) return reschedule(env, n, req);
  if (route === "POST /bookings") return addBooking(env, req, ctx);
  if (route === "POST /clients") return addClient(env, req);
  if (route === "POST /clients/import") return importContacts(env, req);
  if (route === "GET /clients") return listClients(env, url);
  if ((n = id(/^GET \/clients\/(\d+)$/)) !== null) return clientDetail(env, n);
  if ((n = id(/^PUT \/clients\/(\d+)$/)) !== null) return saveClient(env, n, req);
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
