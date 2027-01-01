import { getSettings, now } from "./db.ts";
import type { Env } from "./env.ts";
import { bookingText } from "./messages.ts";
import { sendSms } from "./sms.ts";
import { localParts, zonedToUtc } from "./time.ts";

// Reminders are only texted between 8 AM and 9 PM, shop time.
const OPEN_MIN = 8 * 60;
const CLOSE_MIN = 21 * 60;
const EVENING_MIN = CLOSE_MIN - 15; // early enough to leave room for retries

const REMINDERS = [
  // lead: when it's due. cutoff: too late to bother retrying.
  { kind: "reminder_24h", col: "reminder_24", lead: 24 * 3600, cutoff: 2 * 3600 },
  { kind: "reminder_1h", col: "reminder_1", lead: 3600, cutoff: 10 * 60 },
] as const;

const quiet = (utcSec: number, tz: string) => {
  const { minutes } = localParts(utcSec, tz);
  return minutes < OPEN_MIN || minutes > CLOSE_MIN;
};

/**
 * When a reminder should go out, or null to skip it. A day-before reminder that falls in quiet hours
 * moves to that morning or evening; a 1-hour one is skipped, as it couldn't arrive in time.
 */
export function reminderSendAt(kind: "reminder_24h" | "reminder_1h", startAt: number, tz: string): number | null {
  const due = startAt - (kind === "reminder_24h" ? 24 * 3600 : 3600);
  if (!quiet(due, tz)) return due;
  if (kind === "reminder_1h") return null;
  const { date, minutes } = localParts(due, tz);
  return zonedToUtc(date, minutes < OPEN_MIN ? OPEN_MIN : EVENING_MIN, tz);
}

export async function sendDueReminders(env: Env, t = now()) {
  const settings = await getSettings(env);
  if (quiet(t, settings.timezone)) return;
  for (const { kind, col, lead, cutoff } of REMINDERS) {
    // Look a few hours past the lead time: an evening send goes out before the reminder is strictly due.
    const { results: upcoming } = await env.DB.prepare(
      `SELECT b.id, b.start_at, COALESCE(b.moved_at, b.created_at) AS set_at, c.phone FROM bookings b JOIN clients c ON c.id = b.client_id
       WHERE b.status = 'booked' AND b.${col}_at IS NULL AND b.${col}_tries < 3
         AND b.start_at <= ?1 AND b.start_at > ?2
       ORDER BY b.start_at`,
    ).bind(t + lead + 4 * 3600, t + cutoff).all<{ id: number; start_at: number; set_at: number; phone: string }>();
    const results = upcoming.filter((b) => {
      const sendAt = reminderSendAt(kind, b.start_at, settings.timezone);
      // Skipped if booked or moved inside the reminder period: the client has just been told the time.
      return sendAt !== null && sendAt <= t && b.set_at <= Math.min(sendAt, b.start_at - lead);
    }).slice(0, 10);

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
