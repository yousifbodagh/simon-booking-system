import { hmac, randomId, safeEqual, sixDigitCode } from "./crypto.ts";
import { getSettings, now, rateLimit } from "./db.ts";
import type { Env } from "./env.ts";
import { HttpError, json, readJson, str } from "./http.ts";
import { bookingText, POLICY } from "./messages.ts";
import { normalizePhone } from "./phone.ts";
import { blocksFor, nearFirst, openStarts, type Window } from "./slots.ts";
import { sendSms } from "./sms.ts";
import { addDays, isDate, localParts, weekdayOf } from "./time.ts";

const MAX_PEOPLE = 5;
const MAX_MINUTES = 240;
const CODE_TTL = 600;
const MAX_CODE_ATTEMPTS = 5;

interface Service { id: number; name: string; duration_min: number; price_cents: number | null }
interface BookedPerson { name: string; services: Service[]; duration: number }
interface Payload { name: string; email: string; startAt: number; people: BookedPerson[] }

export async function publicInfo(env: Env): Promise<Response> {
  const s = await getSettings(env);
  const today = localParts(now(), s.timezone).date;
  const [services, notices] = await env.DB.batch([
    env.DB.prepare("SELECT id, name, duration_min, price_cents FROM services WHERE active = 1 ORDER BY id"),
    env.DB.prepare(
      "SELECT message FROM notices WHERE (starts_on IS NULL OR starts_on <= ?1) AND (ends_on IS NULL OR ends_on >= ?1) ORDER BY id DESC",
    ).bind(today),
  ]);
  // Deliberately a fixed list of fields: the street address must never be exposed here.
  return json({
    businessName: s.business_name,
    intersection: s.intersection,
    city: s.city,
    timezone: s.timezone,
    contactText: s.contact_text,
    policy: POLICY,
    maxPeople: MAX_PEOPLE,
    maxMinutes: MAX_MINUTES,
    services: s.show_prices === "1" ? services.results : services.results.map((x) => ({ ...(x as object), price_cents: null })),
    notices: notices.results.map((n) => (n as { message: string }).message),
  });
}

/** Open start times per date for an appointment of the given length. */
async function availabilityFor(env: Env, s: Record<string, string>, durationMin: number, dates: string[]) {
  const tz = s.timezone;
  const earliest = now() + Number(s.min_notice_min) * 60;
  const from = Date.parse(`${dates[0]}T00:00:00Z`) / 1000 - 86400;
  const to = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) / 1000 + 2 * 86400;
  const [weekly, special, busyRows] = await env.DB.batch<any>([
    env.DB.prepare("SELECT weekday, start_min, end_min FROM weekly_hours"),
    env.DB.prepare("SELECT date, windows FROM special_days WHERE date >= ? AND date <= ?").bind(dates[0], dates[dates.length - 1]),
    env.DB.prepare("SELECT slot_at FROM booking_slots WHERE slot_at >= ? AND slot_at < ?").bind(from, to),
  ]);
  const busy = new Set<number>(busyRows.results.map((r) => r.slot_at));
  const overrides = new Map<string, Window[]>(special.results.map((r) => [r.date, JSON.parse(r.windows)]));
  return dates.map((date) => {
    const windows = overrides.get(date) ??
      weekly.results.filter((w) => w.weekday === weekdayOf(date)).map((w): Window => [w.start_min, w.end_min]);
    return { date, slots: nearFirst(openStarts({ date, tz, windows, durationMin, busy, earliest, stepMin: Number(s.slot_step_min) }), Number(s.slot_window_min)) };
  });
}

export async function availability(env: Env, url: URL): Promise<Response> {
  const duration = Number(url.searchParams.get("duration"));
  if (!Number.isInteger(duration) || duration < 5 || duration > MAX_MINUTES || duration % 5) {
    throw new HttpError(400, "Invalid duration");
  }
  const s = await getSettings(env);
  const today = localParts(now(), s.timezone).date;
  const dates = Array.from({ length: Number(s.max_days_ahead) + 1 }, (_, i) => addDays(today, i));
  const days = await availabilityFor(env, s, duration, dates);
  return json({ days: days.filter((d) => d.slots.length) });
}

async function isOpen(env: Env, s: Record<string, string>, startAt: number, durationMin: number) {
  const { date } = localParts(startAt, s.timezone);
  const today = localParts(now(), s.timezone).date;
  if (!isDate(date) || date > addDays(today, Number(s.max_days_ahead))) return false;
  const [day] = await availabilityFor(env, s, durationMin, [date]);
  return day.slots.includes(startAt);
}

export async function parsePeople(env: Env, input: unknown): Promise<BookedPerson[]> {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_PEOPLE) {
    throw new HttpError(400, `Book between 1 and ${MAX_PEOPLE} people`);
  }
  const { results } = await env.DB.prepare("SELECT id, name, duration_min, price_cents FROM services WHERE active = 1").all<Service>();
  const byId = new Map(results.map((r) => [r.id, r]));
  return input.map((raw) => {
    const person = (raw ?? {}) as { name?: unknown; serviceIds?: unknown };
    const name = str(person.name, 60, "Each person's name", true);
    const ids = Array.isArray(person.serviceIds) ? [...new Set(person.serviceIds)] : [];
    if (!ids.length || ids.length > 5) throw new HttpError(400, `Choose a service for ${name}`);
    const services = ids.map((id) => {
      const svc = byId.get(id as number);
      if (!svc) throw new HttpError(400, "That service is no longer available");
      return svc;
    });
    return { name, services, duration: services.reduce((n, x) => n + x.duration_min, 0) };
  });
}

export const totalMinutes = (people: BookedPerson[]) => people.reduce((n, p) => n + p.duration, 0);

/** Saves a booking. Returns false, saving nothing, if any of the time is already booked. */
export async function createBooking(
  env: Env,
  b: { phone: string; name: string; email: string; startAt: number; people: BookedPerson[] },
  extra: D1PreparedStatement[] = [],
): Promise<boolean> {
  const t = now();
  const ref = randomId();
  const duration = totalMinutes(b.people);
  const bookingId = "(SELECT id FROM bookings WHERE ref = ?)";
  try {
    // A batch is one transaction: if any 5-minute block is already taken, nothing is saved.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO clients (phone, name, email, created_at) VALUES (?, ?, NULLIF(?, ''), ?)
         ON CONFLICT(phone) DO UPDATE SET name = excluded.name, email = COALESCE(excluded.email, email)`,
      ).bind(b.phone, b.name, b.email, t),
      env.DB.prepare(
        "INSERT INTO bookings (ref, client_id, contact_name, start_at, end_at, created_at) VALUES (?, (SELECT id FROM clients WHERE phone = ?), ?, ?, ?, ?)",
      ).bind(ref, b.phone, b.name, b.startAt, b.startAt + duration * 60, t),
      env.DB.prepare(`INSERT INTO booking_slots (slot_at, booking_id) SELECT value, ${bookingId} FROM json_each(?)`)
        .bind(ref, JSON.stringify(blocksFor(b.startAt, duration))),
      ...b.people.map((person) =>
        env.DB.prepare(`INSERT INTO booking_people (booking_id, name, services, duration_min) VALUES (${bookingId}, ?, ?, ?)`)
          .bind(ref, person.name, JSON.stringify(person.services), person.duration),
      ),
      ...extra,
    ]);
    return true;
  } catch (e) {
    if (String(e).includes("UNIQUE constraint failed: booking_slots")) return false;
    throw e;
  }
}

/** Step 1: validate the request and text a verification code. Nothing is reserved yet. */
export async function requestCode(env: Env, req: Request): Promise<Response> {
  const body = await readJson(req);
  const name = str(body.name, 60, "Your name", true);
  const phone = normalizePhone(body.phone);
  if (!phone) throw new HttpError(400, "Enter a 10-digit Canadian or US mobile number");
  const email = str(body.email, 120, "Email");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "That email doesn't look right");
  if (body.acceptedPolicy !== true) throw new HttpError(400, "Please accept the cancellation policy");

  const s = await getSettings(env);
  const people = await parsePeople(env, body.people);
  const duration = totalMinutes(people);
  if (duration > MAX_MINUTES) throw new HttpError(400, "That's too long for one booking. Please split it up.");
  const startAt = Number(body.startAt);
  if (!Number.isInteger(startAt) || !(await isOpen(env, s, startAt, duration))) {
    throw new HttpError(409, "That time is no longer available. Please pick another.");
  }

  // Limits on who can trigger texts, to protect the Twilio bill.
  await rateLimit(env, `code:ip:${req.headers.get("cf-connecting-ip") ?? "local"}`, 8, 3600);
  await rateLimit(env, `code:phone:${phone}`, 4, 3600);
  await rateLimit(env, "code:all", 150, 86400);

  const id = randomId();
  const code = sixDigitCode();
  const payload: Payload = { name, email, startAt, people };
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pending_bookings WHERE phone = ?").bind(phone),
    env.DB.prepare("INSERT INTO pending_bookings (id, phone, payload, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, phone, JSON.stringify(payload), await hmac(env.SESSION_SECRET, `code:${id}:${code}`), now() + CODE_TTL),
  ]);
  const sent = await sendSms(env, phone, `Hi there! Your ${s.business_name} code is ${code}. It expires in 10 minutes.`, "code");
  if (!sent) throw new HttpError(502, "We couldn't text that number. Check it and try again.");
  return json({ pendingId: id });
}

/** Step 2: check the code and create the booking. */
export async function verifyCode(env: Env, req: Request, ctx: ExecutionContext): Promise<Response> {
  const body = await readJson(req);
  const id = str(body.pendingId, 64, "Booking", true);
  const code = str(body.code, 10, "Code", true);

  // Count the attempt first so parallel guesses can't get past the limit.
  const pending = await env.DB.prepare(
    "UPDATE pending_bookings SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND expires_at > ? RETURNING phone, payload, code_hash",
  ).bind(id, MAX_CODE_ATTEMPTS, now()).first<{ phone: string; payload: string; code_hash: string }>();
  if (!pending) throw new HttpError(410, "That code has expired. Please request a new one.");
  if (!safeEqual(pending.code_hash, await hmac(env.SESSION_SECRET, `code:${id}:${code}`))) {
    throw new HttpError(400, "Incorrect code");
  }

  const p: Payload = JSON.parse(pending.payload);
  const s = await getSettings(env);
  const duration = totalMinutes(p.people);
  const taken = new HttpError(409, "Sorry, that time was just taken. Please pick another.");
  if (!(await isOpen(env, s, p.startAt, duration))) throw taken;

  const booking = { phone: pending.phone, name: p.name, email: p.email, startAt: p.startAt, people: p.people };
  const done = env.DB.prepare("DELETE FROM pending_bookings WHERE id = ?").bind(id);
  if (!(await createBooking(env, booking, [done]))) throw taken;

  ctx.waitUntil(sendSms(env, pending.phone, bookingText("confirmation", s, p.startAt, p.people), "confirmation"));
  return json({ startAt: p.startAt, people: p.people.map((x) => ({ name: x.name, services: x.services.map((v) => v.name) })) });
}
