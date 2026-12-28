import { getSettings, now } from "./db.ts";
import type { Env } from "./env.ts";
import { bookingText } from "./messages.ts";
import { sendSms } from "./sms.ts";

const REMINDERS = [
  // lead: when it's due. cutoff: too late to bother retrying.
  { kind: "reminder_24h", col: "reminder_24", lead: 24 * 3600, cutoff: 2 * 3600 },
  { kind: "reminder_1h", col: "reminder_1", lead: 3600, cutoff: 10 * 60 },
] as const;

export async function sendDueReminders(env: Env, t = now()) {
  const settings = await getSettings(env);
  for (const { kind, col, lead, cutoff } of REMINDERS) {
    // Bookings made inside the reminder period are skipped: the confirmation just went out.
    const { results } = await env.DB.prepare(
      `SELECT b.id, b.start_at, c.phone FROM bookings b JOIN clients c ON c.id = b.client_id
       WHERE b.status = 'booked' AND b.${col}_at IS NULL AND b.${col}_tries < 3
         AND b.start_at <= ?1 AND b.start_at > ?2 AND b.created_at <= b.start_at - ?3
       ORDER BY b.start_at LIMIT 10`,
    ).bind(t + lead, t + cutoff, lead).all<{ id: number; start_at: number; phone: string }>();

    for (const b of results) {
      // Claim first so overlapping runs can't send twice.
      const claim = await env.DB.prepare(`UPDATE bookings SET ${col}_at = ?, ${col}_tries = ${col}_tries + 1 WHERE id = ? AND ${col}_at IS NULL`)
        .bind(t, b.id).run();
      if (!claim.meta.changes) continue;
      const people = await env.DB.prepare("SELECT name, services FROM booking_people WHERE booking_id = ? ORDER BY id")
        .bind(b.id).all<{ name: string; services: string }>();
      const text = bookingText(kind, settings, b.start_at, people.results.map((p) => ({ name: p.name, services: JSON.parse(p.services) })));
      if (!(await sendSms(env, b.phone, text, kind))) {
        await env.DB.prepare(`UPDATE bookings SET ${col}_at = NULL WHERE id = ?`).bind(b.id).run();
      }
    }
  }
}

export async function cleanUp(env: Env, t = now()) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pending_bookings WHERE expires_at < ?").bind(t),
    env.DB.prepare("DELETE FROM rate_events WHERE created_at < ?").bind(t - 2 * 86400),
    env.DB.prepare("DELETE FROM sms_log WHERE created_at < ?").bind(t - 90 * 86400),
  ]);
}
