import { SLOT_SEC, zonedToUtc } from "./time.ts";

export type Window = [startMin: number, endMin: number];

/** Every 5-minute block a booking occupies. */
export function blocksFor(startAt: number, durationMin: number): number[] {
  return Array.from({ length: Math.ceil((durationMin * 60) / SLOT_SEC) }, (_, i) => startAt + i * SLOT_SEC);
}

/** Bookable start times (UTC seconds) on one date. */
export function openStarts(opts: {
  date: string; tz: string; windows: Window[]; durationMin: number; busy: Set<number>; earliest: number; stepMin?: number;
}): number[] {
  const { date, tz, windows, durationMin, busy, earliest, stepMin = 5 } = opts;
  const out = new Set<number>();
  for (const [from, to] of windows) {
    // Time zone conversion is costly, so only convert per slot if a DST change falls inside the window.
    const a = zonedToUtc(date, from, tz);
    const b = zonedToUtc(date, to, tz);
    const uniform = a !== null && b !== null && b - a === (to - from) * 60;
    for (let m = from; m + durationMin <= to; m += stepMin) {
      const start = uniform ? a! + (m - from) * 60 : zonedToUtc(date, m, tz);
      if (start === null || start < earliest) continue;
      if (blocksFor(start, durationMin).every((s) => !busy.has(s))) out.add(start);
    }
  }
  return [...out].sort((x, y) => x - y);
}

/** Keeps only starts close to the day's first opening, so an empty day fills from the front. 0 = no limit. */
export function nearFirst(starts: number[], windowMin: number): number[] {
  return windowMin > 0 ? starts.filter((s) => s <= starts[0] + windowMin * 60) : starts;
}

/** Validates admin-entered windows: 5-minute steps, in order, no overlap. */
export function parseWindows(input: unknown): Window[] | null {
  if (!Array.isArray(input) || input.length > 6) return null;
  const out: Window[] = [];
  for (const w of input) {
    if (!Array.isArray(w) || w.length !== 2) return null;
    const [a, b] = w;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a % 5 || b % 5 || a < 0 || b > 1440 || a >= b) return null;
    out.push([a, b]);
  }
  out.sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < out.length; i++) if (out[i][0] < out[i - 1][1]) return null;
  return out;
}
