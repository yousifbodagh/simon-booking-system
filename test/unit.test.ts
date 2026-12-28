import assert from "node:assert/strict";
import { test } from "node:test";
import { bookingText } from "../src/messages.ts";
import { normalizePhone } from "../src/phone.ts";
import { openStarts, parseWindows } from "../src/slots.ts";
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
  assert.equal(normalizePhone("(416) 555-0123"), "+14165550123");
  assert.equal(normalizePhone("+1 416 555 0123"), "+14165550123");
  for (const bad of ["555-0123", "+44 20 7946 0958", "1234567890", "416555012a"]) assert.equal(normalizePhone(bad), null);
});

test("adds the address only when switched on", () => {
  const settings = { business_name: "Simon's Snips", timezone: tz, full_address: "1 Secret St", address_in_confirmation: "1", address_in_reminders: "0" };
  const people = [{ name: "Sam", services: [{ name: "Haircut" }] }];
  const start = zonedToUtc("2027-01-15", 870, tz)!;
  assert.match(bookingText("confirmation", settings, start, people), /Fri, Jan 15 at 2:30 PM[\s\S]*1 Secret St[\s\S]*24 hours/);
  assert.doesNotMatch(bookingText("reminder_24h", settings, start, people), /Secret/);
});
