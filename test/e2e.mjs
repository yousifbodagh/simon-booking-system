// End-to-end check against a running `npm run dev` with SMS_MODE=log and a fresh local database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const PASSWORD = readFileSync(".dev.vars", "utf8").match(/^ADMIN_PASSWORD=(.+)$/m)[1].trim();
let cookie = "";

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body && { "content-type": "application/json" }), ...(cookie && { cookie }) },
    body: body && JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  return { status: res.status, data: await res.json().catch(() => null) };
}
const ok = async (...args) => {
  const r = await call(...args);
  assert.equal(r.status, 200, `${args[0]} ${args[1]} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

assert.equal((await call("GET", "/api/admin/bookings")).status, 401);
await ok("POST", "/api/admin/login", { password: PASSWORD });
await ok("PUT", "/api/admin/settings", {
  intersection: "Main & Bronte", city: "Milton", full_address: "99 Hidden Lane",
  address_in_confirmation: true, address_in_reminders: true,
});
await ok("POST", "/api/admin/notices", { message: "Closed New Year's Day" });

const info = await ok("GET", "/api/info");
assert.equal(info.intersection, "Main & Bronte");
assert.ok(!JSON.stringify(info).includes("Hidden"), "address leaked to public API");

const { days } = await ok("GET", "/api/availability?duration=45");
const day = days.at(-3);
const startAt = day.slots[0];
assert.equal(day.slots[1] - startAt, 300, "5-minute intervals");
assert.equal(day.slots.at(-1) - startAt, 90 * 60, "only near the first opening");

const people = [{ name: "Sam", serviceIds: [1] }, { name: "Alex", serviceIds: [2] }];
const lastCode = async () => (await ok("GET", "/api/admin/messages")).messages.find((m) => m.kind === "code").detail.match(/\d{6}/)[0];
const request = (phone) => ok("POST", "/api/bookings", { name: "Sam", phone, startAt, people, acceptedPolicy: true });

const first = await request("905-555-0100");
const firstCode = await lastCode();
const second = await request("905-555-0101");
const secondCode = await lastCode();

assert.equal((await call("POST", "/api/bookings/verify", { pendingId: first.pendingId, code: firstCode === "000000" ? "000001" : "000000" })).status, 400);
await ok("POST", "/api/bookings/verify", { pendingId: first.pendingId, code: firstCode });
assert.equal((await call("POST", "/api/bookings/verify", { pendingId: second.pendingId, code: secondCode })).status, 409, "double booking");

const confirmation = (await ok("GET", "/api/admin/messages")).messages.find((m) => m.kind === "confirmation");
assert.match(confirmation.detail, /99 Hidden Lane/);

const bookings = async () => (await ok("GET", `/api/admin/bookings?from=${day.date}`)).bookings;
let [booking] = await bookings();
assert.equal(booking.people.length, 2);
assert.equal(booking.end_at - booking.start_at, 45 * 60);

await ok("PUT", `/api/admin/clients/${booking.client_id}`, { notes: "Likes a low fade", alias: "Sam Zero Fades" });
await ok("POST", `/api/admin/bookings/${booking.id}/status`, { status: "no_show" });
[booking] = await bookings();
assert.equal(booking.no_shows, 1);
assert.equal(booking.notes, "Likes a low fade");

await ok("POST", `/api/admin/bookings/${booking.id}/status`, { status: "cancelled", cancelledBy: "client" });
[booking] = await bookings();
assert.deepEqual([booking.no_shows, booking.cancels], [0, 1]);
const after = (await ok("GET", "/api/availability?duration=45")).days.find((d) => d.date === day.date);
assert.ok(after.slots.includes(startAt), "cancelling frees the time");

// Prices can be hidden, and fee + tip are stored per appointment.
await ok("POST", "/api/admin/services", { id: 1, name: "Haircut", durationMin: 30, priceCents: 3000 });
assert.equal((await ok("GET", "/api/info")).services[0].price_cents, 3000);
await ok("PUT", "/api/admin/settings", { show_prices: false });
assert.equal((await ok("GET", "/api/info")).services[0].price_cents, null);
await ok("PUT", "/api/admin/settings", { show_prices: true });
await ok("POST", `/api/admin/bookings/${booking.id}/payment`, { feeCents: 4500, tipCents: 1000 });
[booking] = await bookings();
assert.deepEqual([booking.fee_cents, booking.tip_cents], [4500, 1000]);
assert.equal((await call("POST", `/api/admin/bookings/${booking.id}/payment`, { feeCents: -1 })).status, 400);

// Special day closes the date.
await ok("PUT", "/api/admin/special-days", { date: day.date, windows: [], label: "Off" });
assert.ok(!(await ok("GET", "/api/availability?duration=45")).days.some((d) => d.date === day.date));
await ok("DELETE", `/api/admin/special-days/${day.date}`);

// Simon adds a client and books them himself, outside opening hours.
const client = { name: "Pat", phone: "905-555-0177" };
await ok("POST", "/api/admin/clients", { ...client, notes: "Prefers mornings" });
assert.equal((await call("POST", "/api/admin/clients", client)).status, 409);
const own = { ...client, date: day.date, startMin: 20 * 60, people: [{ name: "Pat", serviceIds: [1] }], sendText: true };
await ok("POST", "/api/admin/bookings", own);
assert.equal((await call("POST", "/api/admin/bookings", own)).status, 409, "overlap");
assert.ok((await bookings()).some((b) => b.contact_name === "Pat" && b.notes === "Prefers mornings"));
assert.equal((await call("POST", "/api/admin/bookings", { ...own, startMin: 601 })).status, 400);

// A confirmation can be sent again on demand, or left off.
const confirmations = async () => (await ok("GET", "/api/admin/messages")).messages.filter((m) => m.kind === "confirmation").length;
const before = await confirmations();
await ok("POST", "/api/admin/bookings", { ...own, startMin: 21 * 60, sendText: false });
assert.equal(await confirmations(), before, "no text when switched off");
const pat = (await bookings()).find((b) => b.contact_name === "Pat");
await ok("POST", `/api/admin/bookings/${pat.id}/confirmation`);
assert.equal(await confirmations(), before + 1);

// Imported contacts get aliases, keep existing ones, and the alias is never texted.
const imported = await ok("POST", "/api/admin/clients/import", { contacts: [
  { name: "Michael Zero Fades", phone: "9055550188" }, { name: "Other name", phone: "9055550100" }, { name: "Bad", phone: "123" },
] });
assert.deepEqual(imported, { added: 1, updated: 0, kept: 1, skipped: 1 });
const found = (await ok("GET", "/api/admin/clients?q=zero")).clients;
assert.deepEqual(found.map((c) => c.alias).sort(), ["Michael Zero Fades", "Sam Zero Fades"]);
await ok("POST", "/api/admin/bookings", { name: "Michael", phone: "9055550188", date: day.date, startMin: 22 * 60, people: [{ name: "Michael", serviceIds: [1] }], sendText: true });
const texts = (await ok("GET", "/api/admin/messages")).messages;
assert.ok(!texts.some((m) => m.detail.includes("Zero Fades")), "alias leaked into a text");
assert.ok((await bookings()).some((b) => b.alias === "Michael Zero Fades" && b.contact_name === "Michael"));

// A repeat online booking updates the name but not the alias, and only the booker becomes a client.
const clientsBefore = (await ok("GET", "/api/admin/clients")).clients.length;
const open = (await ok("GET", "/api/availability?duration=55")).days[0].slots[0];
const again = await ok("POST", "/api/bookings", { name: "Mike", phone: "(905) 555-0188", startAt: open, acceptedPolicy: true,
  people: [{ name: "Mike", serviceIds: [1] }, { name: "Junior", serviceIds: [4] }] });
await ok("POST", "/api/bookings/verify", { pendingId: again.pendingId, code: await lastCode() });
const { clients } = await ok("GET", "/api/admin/clients");
assert.equal(clients.length, clientsBefore, "no client for the second person");
assert.ok(!clients.some((c) => c.name === "Junior"));
const mike = (await ok("GET", "/api/admin/clients?q=" + encodeURIComponent("(905) 555-0188"))).clients;
assert.deepEqual(mike.map((c) => [c.name, c.alias]), [["Mike", "Michael Zero Fades"]]);

console.log("End-to-end checks passed");

// Moving and cancelling an appointment, with and without telling the client.
{
  const day = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const mover = { name: "Mo Mover", phone: "9055550190", date: day, startMin: 600, people: [{ name: "Mo Mover", serviceIds: [1] }] };
  await ok("POST", "/api/admin/bookings", mover);
  await ok("POST", "/api/admin/bookings", { ...mover, name: "Other", phone: "9055550191", startMin: 720, people: [{ name: "Other", serviceIds: [1] }] });
  const find = async () => (await ok("GET", `/api/admin/bookings?from=${day}&days=1`)).bookings.find((b) => b.contact_name === "Mo Mover");
  const texts = async () => (await ok("GET", "/api/admin/messages")).messages.filter((m) => m.phone === "+19055550190");
  const before = await find();
  const url = `/api/admin/bookings/${before.id}`;
  assert.equal((await call("POST", `${url}/reschedule`, { date: day, startMin: 720, sendText: true })).status, 409, "can't move onto another");
  assert.equal((await find()).start_at, before.start_at, "a refused move changes nothing");
  assert.equal((await texts()).length, 0);
  // Overlapping only itself is fine.
  assert.equal((await ok("POST", `${url}/reschedule`, { date: day, startMin: 615, sendText: true })).texted, true);
  assert.equal((await find()).start_at, before.start_at + 900);
  assert.match((await texts())[0].detail, /^Hi Mo! .*has moved from .* at 10:00 AM to .* at 10:15 AM\./);
  await ok("POST", "/api/admin/bookings", { ...mover, name: "Fill", phone: "9055550192", startMin: 585, people: [{ name: "Fill", serviceIds: [2] }] }); // old time is free again
  assert.equal((await ok("POST", `${url}/reschedule`, { date: day, startMin: 900, sendText: false })).texted, null);
  assert.equal((await texts()).length, 1);
  assert.equal((await ok("POST", `${url}/status`, { status: "cancelled", cancelledBy: "barber", sendText: true })).texted, true);
  assert.match((await texts())[0].detail, /So sorry, .* had to cancel your appointment/);
  assert.equal((await ok("POST", `${url}/status`, { status: "booked", sendText: true })).texted, true);
  assert.match((await texts())[0].detail, /is back on/);
  assert.equal((await ok("POST", `${url}/status`, { status: "cancelled", cancelledBy: "client", sendText: false })).texted, null);
  assert.equal((await texts()).length, 3);
  console.log("Reschedule and cancellation texts passed");
}
