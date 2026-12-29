// Day, week and month views of Simon's appointments.
import { calendarDate, h } from "/common.js";

export const HOUR_PX = 72;

export const shift = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Which dates a view shows. Weeks start on Sunday; a month is shown as six whole weeks. */
export function rangeFor(view, date) {
  if (view === "day") return { from: date, days: 1 };
  if (view === "week") return { from: shift(date, -weekday(date)), days: 7 };
  const first = `${date.slice(0, 8)}01`;
  return { from: shift(first, -weekday(first)), days: 42 };
}

export function step(view, date, direction) {
  if (view === "day") return shift(date, direction);
  if (view === "week") return shift(date, 7 * direction);
  const d = new Date(`${date.slice(0, 8)}01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + direction);
  return d.toISOString().slice(0, 10);
}

export function title(view, date) {
  if (view === "day") return calendarDate(date, { weekday: "long", month: "long", day: "numeric" });
  if (view === "month") return calendarDate(date, { month: "long", year: "numeric" });
  const { from } = rangeFor("week", date);
  return `${calendarDate(from, { month: "short", day: "numeric" })} – ${calendarDate(shift(from, 6), { month: "short", day: "numeric" })}`;
}

/** Local date and minute-of-day of a booking, in the shop's time zone. */
export function placer(tz) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return (sec) => {
    const p = Object.fromEntries(format.formatToParts(sec * 1000).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
  };
}

const clock = (min) => `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, "0")}`;
const hourLabel = (hour) => `${((hour + 11) % 12) + 1} ${hour % 24 < 12 ? "AM" : "PM"}`;

/**
 * The time grid used by the day and week views.
 * events: [{ date, start, length, label, detail, status, flagged, open() }]
 */
export function timeGrid({ dates, events, hours, today, nowMinutes, onSlot, onDay }) {
  // Show the opening hours, stretched to fit anything booked outside them.
  const starts = [...dates.flatMap((d) => (hours[d] ?? []).map((w) => w[0])), ...events.map((e) => e.start)];
  const ends = [...dates.flatMap((d) => (hours[d] ?? []).map((w) => w[1])), ...events.map((e) => e.start + e.length)];
  const first = Math.floor((starts.length ? Math.min(...starts) : 540) / 60);
  const last = Math.min(24, Math.ceil((ends.length ? Math.max(...ends) : 1080) / 60));
  const y = (min) => ((min - first * 60) / 60) * HOUR_PX;
  const height = (last - first) * HOUR_PX;

  const place = (el, top, size) => {
    el.style.top = `${top}px`;
    if (size !== undefined) el.style.height = `${size}px`;
    return el;
  };
  const lines = Array.from({ length: last - first }, (_, i) => i);

  const column = (date) => {
    const windows = [...(hours[date] ?? [])].sort((a, b) => a[0] - b[0]);
    const closed = [];
    let from = first * 60;
    for (const [open, close] of windows) {
      if (open > from) closed.push([from, open]);
      from = Math.max(from, close);
    }
    if (from < last * 60) closed.push([from, last * 60]);
    const el = h("div", { class: `col${date === today ? " today" : ""}` },
      closed.map(([a, b]) => place(h("div", { class: "closed" }), y(a), y(b) - y(a))),
      lines.map((i) => place(h("div", { class: "line" }), i * HOUR_PX)),
      events.filter((e) => e.date === date).map((e) => {
        const size = Math.max(y(e.start + e.length) - y(e.start), 24);
        return place(h("button", {
          type: "button", class: `event ${e.status}${size < 40 ? " tiny" : ""}`,
          "aria-label": `${e.label}, ${clock(e.start)}, ${e.detail}`,
          onclick: (ev) => { ev.stopPropagation(); e.open(); },
        },
          h("strong", {}, e.flagged ? "⚑ " : "", e.label),
          h("span", {}, `${clock(e.start)} – ${clock(e.start + e.length)}`),
          h("span", {}, e.detail)), y(e.start) + 1, size - 2);
      }),
      date === today && nowMinutes >= first * 60 && nowMinutes <= last * 60 && place(h("div", { class: "now" }), y(nowMinutes)));
    el.style.height = `${height}px`;
    // Tapping empty space starts a booking at that quarter hour.
    el.addEventListener("click", (ev) => {
      const min = first * 60 + ((ev.clientY - el.getBoundingClientRect().top) / HOUR_PX) * 60;
      onSlot(date, Math.max(0, Math.floor(min / 15) * 15));
    });
    return el;
  };

  const gutter = h("div", { class: "gutter" }, lines.map((i) => place(h("span", {}, hourLabel(first + i)), i * HOUR_PX)));
  gutter.style.height = `${height}px`;
  const many = dates.length > 1;
  const grid = h("div", { class: `grid${many ? " week" : ""}` },
    many && h("div", { class: "corner" }),
    many && dates.map((d) => h("button", { type: "button", class: `dayhead${d === today ? " today" : ""}`, onclick: () => onDay(d) },
      h("small", {}, calendarDate(d, { weekday: "short" })), h("strong", {}, String(Number(d.slice(8)))))),
    gutter, dates.map(column));
  grid.style.setProperty("--days", dates.length);
  return h("div", { class: "calendar" }, grid);
}

/** Week of tappable days above the day view. */
export function weekStrip(date, today, busy, onDay) {
  const { from } = rangeFor("week", date);
  return h("div", { class: "strip" }, Array.from({ length: 7 }, (_, i) => shift(from, i)).map((d) =>
    h("button", { type: "button", class: `${d === date ? "selected" : ""}${d === today ? " today" : ""}`, onclick: () => onDay(d) },
      h("small", {}, calendarDate(d, { weekday: "narrow" })),
      h("strong", {}, String(Number(d.slice(8)))),
      h("i", { class: busy.has(d) ? "dot" : "" }))));
}

export function monthGrid({ date, from, events, today, onDay }) {
  return h("div", { class: "calendar month" },
    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => h("div", { class: "weekname" }, d)),
    Array.from({ length: 42 }, (_, i) => shift(from, i)).map((d) => {
      const mine = events.filter((e) => e.date === d);
      return h("button", {
        type: "button", onclick: () => onDay(d),
        class: `cell${d.slice(0, 7) !== date.slice(0, 7) ? " outside" : ""}${d === today ? " today" : ""}`,
        "aria-label": `${calendarDate(d)}, ${mine.length} appointments`,
      },
        h("strong", {}, String(Number(d.slice(8)))),
        mine.slice(0, 3).map((e) => h("span", { class: `chipline ${e.status}` }, `${clock(e.start)} ${e.label}`)),
        mine.length > 3 && h("span", { class: "more" }, `+${mine.length - 3} more`),
        mine.length > 0 && h("span", { class: "count" }, String(mine.length)));
    }));
}
