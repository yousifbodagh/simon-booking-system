import assert from "node:assert/strict";
import { test } from "node:test";
import { bookingText } from "../src/messages.ts";
import { normalizePhone } from "../src/phone.ts";
import { nearFirst, openStarts, parseWindows } from "../src/slots.ts";
import { localParts, zonedToUtc } from "../src/time.ts";

const tz = "America/Toronto";
const iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString());

test("converts local time across daylight saving", () => {
  assert.equal(iso(zonedToUtc("2027-01-15", 600, tz)), "2027-01-15T15:00:00.000Z");
  assert.equal(iso(zonedToUtc("2027-07-15", 600, tz)), "2027-07-15T14:00:00.000Z");
  assert.equal(zonedToUtc("2027-03-14", 150, tz), null); // 2:30 AM is skipped
  assert.equal(iso(zonedToUtc("2027-11-07", 90, tz)), "2027-11-07T05:30:00.000Z"); // first 1:30 AM
  assert.deepEqual(localParts(zonedToUtc("2027-01-15", 0, tz)!, tz), { date: "2027-01-15", minutes: 0 });
});

test("offers 5-minute starts that fit and don't overlap", () => {
  const at = (m: number) => zonedToUtc("2027-01-15", m, tz)!;
  const base = { date: "2027-01-15", tz, windows: [[600, 660]] as [number, number][], durationMin: 30, earliest: 0 };
  assert.deepEqual(openStarts({ ...base, busy: new Set() }), [600, 605, 610, 615, 620, 625, 630].map(at));
  assert.deepEqual(openStarts({ ...base, busy: new Set([at(625)]) }), [at(630)]);
  assert.deepEqual(openStarts({ ...base, busy: new Set(), earliest: at(625) }), [at(625), at(630)]);
});

test("rejects bad opening hours", () => {
  assert.deepEqual(parseWindows([[780, 900], [600, 720]]), [[600, 720], [780, 900]]);
  for (const bad of [[[600, 600]], [[601, 660]], [[600, 700], [690, 800]], [[NaN, 5]]]) assert.equal(parseWindows(bad), null);
});

test("normalises only Canadian/US numbers", () => {
  assert.equal(normalizePhone("(905) 555-0123"), "+19055550123");
  assert.equal(normalizePhone("+1 905 555 0123"), "+19055550123");
  for (const bad of ["555-0123", "+44 20 7946 0958", "1234567890", "905555012a"]) assert.equal(normalizePhone(bad), null);
});

test("adds the address only when switched on", () => {
  const settings = { business_name: "Simon's Snips", timezone: tz, full_address: "1 Secret St", address_in_confirmation: "1", address_in_reminders: "0" };
  const people = [{ name: "Sam", services: [{ name: "Haircut" }] }];
  const start = zonedToUtc("2027-01-15", 870, tz)!;
  assert.match(bookingText("confirmation", settings, start, people), /Fri, Jan 15 at 2:30 PM[\s\S]*1 Secret St[\s\S]*24 hours/);
  assert.doesNotMatch(bookingText("reminder_24h", settings, start, people), /Secret/);
});

test("offers only times near the first opening", () => {
  const starts = [0, 30, 90, 95, 400].map((m) => m * 60);
  assert.deepEqual(nearFirst(starts, 90), [0, 30, 90].map((m) => m * 60));
  assert.deepEqual(nearFirst(starts, 0), starts);
  assert.deepEqual(nearFirst([], 90), []);
});

test("reads phone and Google contact exports", async () => {
  // @ts-ignore plain browser module
  const { parseContacts } = await import("../public/contacts.js");
  const vcf = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Michael Zero Fades\r\nTEL;type=HOME:905-555-0001\r\nitem1.TEL;type=CELL:+1 (905) 555-0002\r\nEND:VCARD\r\n"
    + "BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;Ren=C3=A9\r\nTEL;CELL:9055550003\r\nEND:VCARD\r\n"
    + "BEGIN:VCARD\r\nFN:Overseas\r\nTEL:+44 20 7946 0958\r\nEND:VCARD\r\n";
  assert.deepEqual(parseContacts(vcf), { contacts: [{ name: "Michael Zero Fades", phone: "9055550002" }, { name: "René", phone: "9055550003" }], skipped: 1 });
  const csv = 'First Name,Last Name,Phone 1 - Label,Phone 1 - Value\n"Sam, the",Barber,Mobile,(905) 555-0004 ::: 905-555-0005\n';
  assert.deepEqual(parseContacts(csv).contacts, [{ name: "Sam, the Barber", phone: "9055550004" }]);
});

test("spaces start times by the chosen step", () => {
  const at = (m: number) => zonedToUtc("2027-01-15", m, tz)!;
  const starts = openStarts({ date: "2027-01-15", tz, windows: [[600, 660]], durationMin: 30, busy: new Set(), earliest: 0, stepMin: 10 });
  assert.deepEqual(starts, [600, 610, 620, 630].map(at));
});

test("formats and limits phone numbers as they're typed", async () => {
  // @ts-ignore plain browser module
  const { formatPhoneInput: f } = await import("../public/common.js");
  assert.deepEqual(["", "9", "905", "9055", "9055550", "9055550123"].map(f), ["", "(9", "(905", "(905) 5", "(905) 555-0", "(905) 555-0123"]);
  assert.equal(f("+1 905-555-0123"), "(905) 555-0123");
  assert.equal(f("905555012399999"), "(905) 555-0123");
});

test("signs in to Twilio with an API key when given, else the auth token", async () => {
  const { sendSms } = await import("../src/sms.ts");
  const real = globalThis.fetch;
  const calls: { url: string; auth: string }[] = [];
  globalThis.fetch = (async (url: string, init: { headers: { authorization: string } }) => {
    calls.push({ url, auth: atob(init.headers.authorization.slice(6)) });
    return new Response("{}", { status: 201 });
  }) as unknown as typeof fetch;
  const DB = { prepare: () => ({ bind: () => ({ run: async () => ({}) }) }) };
  const base = { DB, TWILIO_ACCOUNT_SID: "AC1", TWILIO_FROM: "+19055550000", TWILIO_AUTH_TOKEN: "token" };
  try {
    await sendSms(base as never, "+19055550001", "hi", "code");
    await sendSms({ ...base, TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "shh" } as never, "+19055550001", "hi", "code");
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(calls.map((c) => c.auth), ["AC1:token", "SK1:shh"]);
  assert.ok(calls.every((c) => c.url.includes("/Accounts/AC1/")));
});

test("reminders stay within 8 AM to 9 PM", async () => {
  const { reminderSendAt } = await import("../src/reminders.ts");
  const { localParts, zonedToUtc } = await import("../src/time.ts");
  const tz = "America/Toronto";
  const at = (date: string, h: number, m = 0) => zonedToUtc(date, h * 60 + m, tz)!;
  const sent = (kind: "reminder_24h" | "reminder_1h", start: number) => {
    const t = reminderSendAt(kind, start, tz);
    if (t === null) return null;
    const l = localParts(t, tz);
    return `${l.date} ${Math.floor(l.minutes / 60)}:${String(l.minutes % 60).padStart(2, "0")}`;
  };
  assert.equal(sent("reminder_1h", at("2027-01-06", 8)), null); // due 7 AM
  assert.equal(sent("reminder_1h", at("2027-01-06", 9)), "2027-01-06 8:00");
  assert.equal(sent("reminder_1h", at("2027-01-06", 22)), "2027-01-06 21:00");
  assert.equal(sent("reminder_1h", at("2027-01-06", 22, 30)), null);
  assert.equal(sent("reminder_24h", at("2027-01-06", 14)), "2027-01-05 14:00");
  assert.equal(sent("reminder_24h", at("2027-01-06", 7)), "2027-01-05 8:00");
  assert.equal(sent("reminder_24h", at("2027-01-06", 22)), "2027-01-05 20:45");
});

test("texts are friendly, plain characters only", () => {
  const settings = { business_name: "Simon's Snips", timezone: "America/Toronto" };
  const people = [{ name: "Alex Smith", services: [{ name: "Haircut" }] }];
  for (const kind of ["confirmation", "reminder_24h", "reminder_1h"] as const) {
    const text = bookingText(kind, settings, 1800000000, people);
    assert.match(text, /^Hi Alex! /);
    assert.match(text, /^[\x20-\x7e\n]+$/);
  }
});

test("the sender holds reminders in quiet hours and skips the ones it should", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync } = await import("node:fs");
  const { sendDueReminders } = await import("../src/reminders.ts");
  const { zonedToUtc } = await import("../src/time.ts");
  const db = new DatabaseSync(":memory:");
  db.exec(["0001_init", "0002_moved_at"].map((n) => readFileSync(`migrations/${n}.sql`, "utf8")).join("\n"));
  // Just enough of D1 for the sender.
  const prepare = (sql: string) => {
    let args: any[] = [];
    const named = () => (/\?\d/.test(sql) ? [Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))] : args);
    const stmt = {
      bind: (...a: any[]) => ((args = a), stmt),
      all: async () => ({ results: db.prepare(sql).all(...named()) }),
      first: async () => db.prepare(sql).get(...named()) ?? null,
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...named()).changes) } }),
    };
    return stmt;
  };
  const env = { DB: { prepare }, SMS_MODE: "log" } as never;
  const at = (day: string, h: number, m = 0) => zonedToUtc(day, h * 60 + m, "America/Toronto")!;
  const book = (id: number, start: number) => {
    db.prepare("INSERT INTO clients (id, phone, name, created_at) VALUES (?, ?, 'Al', 0)").run(id, `+1905555000${id}`);
    db.prepare("INSERT INTO bookings (id, ref, client_id, contact_name, start_at, end_at, created_at) VALUES (?, ?, ?, 'Al', ?, ?, 0)").run(id, `R${id}`, id, start, start + 1800);
  };
  book(1, at("2027-01-06", 8)); // 1-hour reminder would be 7 AM
  book(2, at("2027-01-07", 22)); // day-before reminder would be 10 PM
  const sent = () => db.prepare("SELECT id, reminder_24_at IS NOT NULL AS day, reminder_1_at IS NOT NULL AS hour FROM bookings ORDER BY id").all().map((r: any) => `${r.id}:${r.day}${r.hour}`);
  const log = console.log;
  console.log = () => {};
  try {
    await sendDueReminders(env, at("2027-01-06", 7)); // before 8 AM: nothing
    assert.deepEqual(sent(), ["1:00", "2:00"]);
    await sendDueReminders(env, at("2027-01-06", 8, 1)); // too late for booking 1's hour reminder
    assert.deepEqual(sent(), ["1:00", "2:00"]);
    await sendDueReminders(env, at("2027-01-06", 20, 45)); // booking 2's goes out early
    assert.deepEqual(sent(), ["1:00", "2:10"]);
  } finally {
    console.log = log;
  }
});
