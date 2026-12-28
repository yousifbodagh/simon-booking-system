import { describeTime } from "./time.ts";

export interface Person { name: string; services: { name: string }[] }

export const POLICY = "Cancellations within less than 24 hours are not permitted.";

export function bookingText(
  kind: "confirmation" | "reminder_24h" | "reminder_1h",
  settings: Record<string, string>,
  startAt: number,
  people: Person[],
): string {
  const when = describeTime(startAt, settings.timezone);
  const who = people.map((p) => `${p.name}: ${p.services.map((s) => s.name).join(" + ")}`).join("; ");
  const intro = kind === "confirmation" ? "You're booked for" : kind === "reminder_24h" ? "Reminder: your appointment is" : "Reminder: your appointment is today,";
  const lines = [`${settings.business_name}: ${intro} ${when}.`, who];
  const withAddress = kind === "confirmation" ? settings.address_in_confirmation : settings.address_in_reminders;
  if (withAddress === "1" && settings.full_address) lines.push(`Address: ${settings.full_address}`);
  if (kind === "confirmation") {
    lines.push(POLICY);
    if (settings.contact_text) lines.push(settings.contact_text);
  }
  return lines.join("\n");
}
