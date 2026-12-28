export const SLOT_SEC = 300;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try { formatter(tz); return true; } catch { return false; }
}

/** Wall-clock date and minute-of-day in the zone for a UTC instant (seconds). */
export function localParts(utcSec: number, tz: string): { date: string; minutes: number } {
  const p: Record<string, string> = {};
  for (const part of formatter(tz).formatToParts(utcSec * 1000)) p[part.type] = part.value;
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function wallSec(date: string, minutes: number): number {
  return Date.parse(`${date}T00:00:00Z`) / 1000 + minutes * 60;
}

/** UTC seconds for a wall-clock time, or null if the clocks skip over it (DST). */
export function zonedToUtc(date: string, minutes: number, tz: string): number | null {
  const wall = wallSec(date, minutes);
  const offsetAt = (t: number) => { const l = localParts(t, tz); return wallSec(l.date, l.minutes) - t; };
  // Try the offsets on either side of the day, earliest instant first.
  const candidates = [wall - offsetAt(wall - 86400), wall - offsetAt(wall + 86400)].sort((a, b) => a - b);
  for (const t of candidates) if (t + offsetAt(t) === wall) return t;
  return null;
}

export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** e.g. "Tue, Jan 5 at 2:30 PM" */
export function describeTime(utcSec: number, tz: string): string {
  const d = new Date(utcSec * 1000);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  return `${day} at ${time.replace(/\u202f/g, " ")}`;
}
