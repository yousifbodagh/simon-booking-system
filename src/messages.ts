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
  const business = settings.business_name;
  const first = people[0]?.name.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first}!` : "Hi there!";
  const list = (p: Person) => p.services.map((s) => s.name).join(" + ");
  const who = people.length === 1 ? list(people[0]) : people.map((p) => `${p.name}: ${list(p)}`).join("; ");
  // Plain characters only: emoji or curly quotes would split texts into more (billed) parts.
  const intro = kind === "confirmation" ? `You're all set with ${business} for ${when}.`
    : kind === "reminder_24h" ? `Just a friendly reminder that your appointment with ${business} is coming up on ${when}.`
    : `Your appointment with ${business} is in about an hour: ${when}.`;
  const lines = [`${hi} ${intro}`, who];
  const withAddress = kind === "confirmation" ? settings.address_in_confirmation : settings.address_in_reminders;
  if (withAddress === "1" && settings.full_address) lines.push(`Address: ${settings.full_address}`);
  if (kind === "confirmation") {
    lines.push("Quick heads-up: cancellations with less than 24 hours' notice aren't permitted.");
    if (settings.contact_text) lines.push(settings.contact_text);
  }
  lines.push(kind === "reminder_1h" ? "See you soon!" : "Looking forward to seeing you!");
  return lines.join("\n");
}

/** Tells the client what Simon changed. \`movedFrom\` is the old time of a rescheduled appointment. */
export function changeText(
  kind: "rescheduled" | "cancelled" | "restored",
  settings: Record<string, string>,
  startAt: number,
  people: { name: string }[],
  opts: { movedFrom?: number; byBarber?: boolean } = {},
): string {
  const business = settings.business_name;
  const first = people[0]?.name.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first}!` : "Hi there!";
  const when = describeTime(startAt, settings.timezone);
  const lines = [
    kind === "rescheduled"
      ? `${hi} Your appointment with ${business} has moved from ${describeTime(opts.movedFrom!, settings.timezone)} to ${when}.`
      : kind === "restored"
        ? `${hi} Good news: your appointment with ${business} on ${when} is back on.`
        : opts.byBarber
          ? `${hi} So sorry, ${business} had to cancel your appointment on ${when}.`
          : `${hi} Your appointment with ${business} on ${when} has been cancelled.`,
  ];
  if (kind !== "cancelled" && settings.address_in_confirmation === "1" && settings.full_address) lines.push(`Address: ${settings.full_address}`);
  if (settings.contact_text) lines.push(settings.contact_text);
  lines.push(kind === "cancelled" ? "Hope to see you again soon!" : "Looking forward to seeing you!");
  return lines.join("\n");
}
