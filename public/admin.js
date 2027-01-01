import { monthGrid, placer, rangeFor, shift, step, timeGrid, title, weekStrip } from "/calendar.js";
import { parseContacts } from "/contacts.js";
import { api, calendarDate, day, h, maskPhone, money, phone, render, time } from "/common.js";

const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Standard zone ids, shown by plain names.
const TIMEZONES = [
  ["America/Halifax", "Atlantic"], ["America/Toronto", "Eastern (Ontario)"], ["America/Winnipeg", "Central"],
  ["America/Edmonton", "Mountain"], ["America/Vancouver", "Pacific"],
];

const todayIn = (tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const toClock = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toTime = (min) => `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, "0")} ${min % 1440 < 720 ? "AM" : "PM"}`;
const toMinutes = (clock) => (clock ? Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5)) : NaN);

function notify(id, message) {
  // Messages go inside the appointment sheet when it's open, since it covers the page.
  const scope = [...document.querySelectorAll("dialog[open]")].at(-1) ?? document;
  for (const other of ["error", "saved"]) for (const el of document.querySelectorAll(`.${other}`)) el.hidden = true;
  if (!message) return;
  const el = scope.querySelector(`.${id}`);
  el.textContent = message;
  el.hidden = false;
  el.scrollIntoView({ block: "nearest" });
}

/** Runs an action, showing any failure. Sends the user to sign in if the session ended. */
async function run(action, success) {
  notify("error", "");
  try {
    await action();
    if (success) notify("saved", success);
  } catch (e) {
    if (e.status === 401) loginScreen();
    notify("error", e.message);
  }
}

const send = (method, path, body) => api(`/api/admin${path}`, { method, body: body ?? {} });
const get = (path) => api(`/api/admin${path}`);
const button = (label, onclick, cls = "ghost small") => h("button", { type: "button", class: cls, onclick }, label);

// Simon sees his alias; the name they booked with sits beside it when different.
const shownName = (c, name = c.name) => c.alias || name;
const bookedAs = (c, name = c.name) => c.alias && name && c.alias !== name && h("span", { class: "muted" }, ` (${name})`);

const flags = (c) => [
  c.no_shows > 0 && h("span", { class: "badge flag" }, `⚑ ${c.no_shows} no-show${c.no_shows > 1 ? "s" : ""}`),
  c.cancels > 0 && h("span", { class: "badge flag" }, `⚑ ${c.cancels} cancelled`),
];

function paymentRow(b, reload) {
  const amount = (cents, label) => h("input", { type: "number", min: 0, step: "0.01", inputMode: "decimal", placeholder: "0", "aria-label": label, value: cents == null ? "" : cents / 100 });
  // Suggest the booked price until an amount has been saved.
  const fee = amount(b.fee_cents ?? (b.tip_cents == null && b.status !== "no_show" ? b.quoted_cents : null), "Service fee $");
  const tip = amount(b.tip_cents, "Tip $");
  const cents = (input) => (input.value === "" ? null : Math.round(Number(input.value) * 100));
  const field = (label, input) => h("label", { class: "money" }, h("span", {}, label), h("i", {}, "$"), input);
  return h("div", { class: "payment" },
    field("Fee", fee),
    field("Tip", tip),
    button(b.fee_cents == null && b.tip_cents == null ? "Save payment" : "Update payment", () => run(async () => {
      await send("POST", `/bookings/${b.id}/payment`, { feeCents: cents(fee), tipCents: cents(tip) });
      await reload();
    }, "Payment saved."), "save"));
}

function earnings(bookings) {
  const fees = bookings.reduce((n, b) => n + (b.fee_cents ?? 0), 0);
  const tips = bookings.reduce((n, b) => n + (b.tip_cents ?? 0), 0);
  return h("div", { class: "item totals" },
    [["Service fees", fees], ["Tips", tips], ["Total", fees + tips]].map(([label, v]) =>
      h("div", {}, h("span", { class: "muted" }, label), h("strong", {}, money(v)))));
}

const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? "").join("").toUpperCase();
const avatar = (name) => h("span", { class: "avatar", "aria-hidden": "true" }, initials(name) || "?");

function bookingCard(b, tz, reload, { showDate = false, showClient = true } = {}) {
  const set = (status, question) => () => {
    if (question && !confirm(question)) return;
    run(async () => {
      await send("POST", `/bookings/${b.id}/status`, { status });
      await reload();
    });
  };
  const when = `${day(b.start_at, tz)} at ${time(b.start_at, tz)}`;
  // Cancelling, and putting a cancelled one back, can text the client.
  const change = (status, cancelledBy, heading, detail, confirmLabel, textLabel) => () => {
    const sendText = h("input", { type: "checkbox", checked: true });
    const canText = b.end_at * 1000 > Date.now();
    ask(heading, [
      h("p", {}, `${b.contact_name}, ${when}.${detail}`),
      canText && h("label", { class: "check" }, sendText, textLabel),
    ], confirmLabel, status === "cancelled" ? "primary danger" : "primary", async () => {
      const { texted } = await send("POST", `/bookings/${b.id}/status`, { status, cancelledBy, sendText: canText && sendText.checked });
      await reload();
      return outcome(status === "cancelled" ? "Appointment cancelled." : "Appointment restored.", texted);
    });
  };
  const status = { booked: "Booked", completed: "Completed", no_show: "No show", cancelled: b.cancelled_by === "barber" ? "Cancelled by you" : "Cancelled by client" }[b.status];
  const minutes = (b.end_at - b.start_at) / 60;
  const name = shownName(b, b.contact_name);
  const upcoming = b.start_at * 1000 > Date.now();
  return h("article", { class: `item appt ${b.status}` },
    h("header", {},
      h("div", {},
        showDate && h("small", {}, day(b.start_at, tz)),
        h("h3", {}, `${time(b.start_at, tz)} – ${time(b.end_at, tz)}`),
        h("small", {}, `${minutes} min`)),
      h("span", { class: `pill ${b.status}` }, status)),
    b.late_cancel ? h("p", { class: "warn" }, "Cancelled with less than 24 hours' notice") : null,
    showClient && h("div", { class: "who" },
      avatar(name),
      h("div", { class: "who-text" },
        h("div", {}, button(name, () => { sheet.close(); clientScreen(b.client_id); }, "link"), bookedAs(b, b.contact_name)),
        h("small", {}, phone(b.phone), b.email ? ` · ${b.email}` : ""),
        (b.no_shows > 0 || b.cancels > 0) && h("div", {}, flags(b))),
      h("a", { class: "round", href: `tel:${b.phone}`, "aria-label": `Call ${name}`, title: "Call" }, "📞"),
      h("a", { class: "round", href: `sms:${b.phone}`, "aria-label": `Text ${name}`, title: "Text" }, "💬")),
    h("ul", { class: "lines" }, b.people.map((p) => h("li", {},
      h("div", {}, h("strong", {}, p.services.join(" + ")), h("small", {}, p.name)),
      h("span", {}, `${p.duration} min`)))),
    showClient && b.notes && h("p", { class: "note" }, b.notes),
    (b.status !== "cancelled" || b.fee_cents != null || b.tip_cents != null) && paymentRow(b, reload),
    b.status === "booked" ? h("div", { class: "decide" },
      button("✓ Mark completed", set("completed"), "primary done"),
      button("🗓 Change day or time", () => rescheduleDialog(b, tz, reload), "ghost done"),
      h("div", { class: "status" },
        button("No show", set("no_show", `Mark ${b.contact_name} as a no-show?`)),
        button("Client cancelled", change("cancelled", "client", "Client cancelled?", " This flags them.", "Cancel appointment", "Text them that it's cancelled")),
        button("I cancelled", change("cancelled", "barber", "Cancel this appointment?", "", "Cancel appointment", "Text them that it's cancelled"))),
      upcoming && button("Text confirmation", () => {
        if (confirm(`Text a confirmation to ${b.contact_name}?`)) run(() => send("POST", `/bookings/${b.id}/confirmation`), "Confirmation sent.");
      }, "link quiet"))
      : h("div", { class: "decide" }, button("Undo — back to booked", b.status === "cancelled"
        ? change("booked", null, "Restore this appointment?", "", "Restore appointment", "Text them it's back on")
        : set("booked"), "link quiet")),
  );
}

// A small form over whatever is open, for changes that can text the client.
const prompt_ = h("dialog", { class: "sheet ask" });

function ask(heading, fields, confirmLabel, confirmClass, action) {
  const submit = button(confirmLabel, () => run(async () => {
    submit.disabled = true;
    try {
      const message = await action();
      prompt_.close();
      notify("saved", message);
    } finally {
      submit.disabled = false;
    }
  }), confirmClass);
  render(prompt_,
    h("p", { class: "error", role: "alert", hidden: true }),
    h("h2", {}, heading),
    ...fields,
    h("div", { class: "actions" }, button("Back", () => prompt_.close()), submit));
  document.body.append(prompt_); // last in the page, so messages show here while it's open
  prompt_.showModal();
}

const outcome = (done, texted) =>
  texted === true ? `${done} The client has been texted.`
    : texted === false ? `${done} The text could NOT be sent — check the Texts tab.`
    : `${done} No text was sent.`;

function rescheduleDialog(b, tz, reload) {
  const { date, minutes } = placer(tz)(b.start_at);
  const newDate = h("input", { type: "date", value: date });
  const newTime = h("input", { type: "time", step: 300, value: toClock(minutes) });
  const sendText = h("input", { type: "checkbox", checked: true });
  ask("Change day or time", [
    h("p", {}, `${b.contact_name}, now ${day(b.start_at, tz)} at ${time(b.start_at, tz)}.`),
    h("div", { class: "row" }, h("label", {}, "New date", newDate), h("label", {}, "New time", newTime)),
    h("label", { class: "check" }, sendText, "Text them the new time"),
  ], "Save new time", "primary", async () => {
    if (!newDate.value || !newTime.value) throw new Error("Pick a date and a time.");
    const { texted } = await send("POST", `/bookings/${b.id}/reschedule`, { date: newDate.value, startMin: toMinutes(newTime.value), sendText: sendText.checked });
    calDate = newDate.value; // follow the appointment to its new day
    await reload();
    return outcome("Appointment moved.", texted);
  });
}

/** Search box over all clients, by alias, name or number. */
function clientSearch(onPick) {
  const input = h("input", { type: "search", placeholder: "Search clients by name, alias or number", "aria-label": "Search clients", autocomplete: "off" });
  const results = h("div", { class: "results" });
  let latest = 0;
  input.oninput = () => run(async () => {
    const mine = ++latest;
    const q = input.value.trim();
    if (!q) return render(results);
    const { clients } = await get(`/clients?q=${encodeURIComponent(q)}`);
    if (mine !== latest) return; // a newer keystroke has already answered
    render(results, clients.length ? clients.slice(0, 8).map((c) => h("button", {
      type: "button", class: "result",
      onclick: () => { input.value = ""; render(results); onPick(c); },
    }, h("span", {}, h("strong", {}, shownName(c)), bookedAs(c), flags(c)), h("small", {}, phone(c.phone))))
      : h("p", { class: "muted" }, "No clients found."));
  });
  return h("div", { class: "search" }, input, results);
}

/** Simon adds an appointment himself: phone or walk-in clients. */
async function newAppointmentScreen(client, slot = {}) {
  document.body.classList.remove("wide-page");
  const { services, settings } = await get("/setup");
  const bookable = services.filter((s) => s.active);
  // The name goes in their texts, so never prefill a whole alias: suggest its first word.
  const realName = (c) => c.name || c.alias?.split(" ")[0] || "";
  const name = h("input", { maxLength: 60, value: client ? realName(client) : "" });
  const number = maskPhone(h("input", { type: "tel", value: client ? phone(client.phone) : "", placeholder: "(905) 555-0123" }));
  const date = h("input", { type: "date", value: slot.date ?? calDate ?? todayIn(settings.timezone) });
  const at = h("input", { type: "time", step: 300, value: slot.minutes === undefined ? "" : toClock(slot.minutes) });
  const sendText = h("input", { type: "checkbox", checked: true });
  const list = h("div");
  const people = [];
  const addPerson = () => {
    const who = h("input", { maxLength: 60, placeholder: people.length ? "Their name" : "Same as client" });
    const boxes = bookable.map((s) => [s.id, h("input", { type: "checkbox" })]);
    const el = h("fieldset", { class: "person" },
      h("legend", {}, `Person ${people.length + 1}`),
      h("label", {}, "Name", who),
      h("div", { class: "services" }, bookable.map((s, i) => h("label", { class: "service" }, boxes[i][1],
        h("span", {}, h("strong", {}, s.name), h("small", {}, `${s.duration_min} min${s.price_cents == null ? "" : ` · ${money(s.price_cents)}`}`))))));
    people.push({ who, boxes });
    list.append(el);
  };
  addPerson();

  render(view,
    button("‹ Back", () => open("Appointments")),
    h("div", { class: "item" },
      h("h2", {}, "New appointment"),
      clientSearch((c) => { name.value = realName(c); number.value = phone(c.phone); unsaved = true; }),
      h("p", { class: "muted" }, "Pick an existing client above, or enter someone new."),
      h("label", {}, "Client name", name),
      h("label", {}, "Mobile number", number),
      h("div", { class: "row" }, h("label", {}, "Date", date), h("label", {}, "Time", at)),
      h("p", { class: "muted" }, "You can book outside your set hours. Overlapping appointments are blocked."),
      list,
      button("+ Add another person", addPerson),
      h("label", { class: "check" }, sendText, "Text them a confirmation"),
      h("div", { class: "actions" }, button("Book appointment", () => run(async () => {
        await send("POST", "/bookings", {
          name: name.value, phone: number.value, date: date.value, startMin: toMinutes(at.value), sendText: sendText.checked,
          people: people.map((p) => ({
            name: p.who.value.trim() || name.value,
            serviceIds: p.boxes.filter(([, box]) => box.checked).map(([id]) => id),
          })),
        });
        calDate = date.value;
        calView = "day";
        for (const tab of tabs.children) tab.classList.toggle("selected", tab.textContent === "Appointments");
        await scheduleScreen();
      }, "Appointment booked."), "primary"))));
}

function newClientScreen() {
  const name = h("input", { maxLength: 60 });
  const number = maskPhone(h("input", { type: "tel", placeholder: "(905) 555-0123" }));
  const alias = h("input", { maxLength: 60, placeholder: "e.g. Michael Zero Fades" });
  const email = h("input", { type: "email", maxLength: 120 });
  const notes = h("textarea", { rows: 4, maxLength: 4000 });
  render(view,
    button("‹ All clients", () => run(() => clientsScreen())),
    h("div", { class: "item" },
      h("h2", {}, "New client"),
      h("label", {}, "Name", name),
      h("label", {}, "Alias (optional, only you see it)", alias),
      h("label", {}, "Mobile number", number),
      h("label", {}, "Email (optional)", email),
      h("label", {}, "Private notes (optional)", notes),
      h("div", { class: "actions" }, button("Add client", () => run(async () => {
        const { id } = await send("POST", "/clients", { name: name.value, alias: alias.value, phone: number.value, email: email.value, notes: notes.value });
        await clientScreen(id);
      }, "Client added."), "primary"))));
}

let shopTz = "America/Toronto";
let calDate = null;
let calView = "day";

// One appointment's details and actions, over the calendar.
const sheet = h("dialog", { class: "sheet" });
document.body.append(sheet);
sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });

function showSheet(booking) {
  const reload = async () => {
    const data = await scheduleScreen();
    const fresh = data.bookings.find((b) => b.id === booking.id);
    if (fresh) showSheet(fresh);
    else sheet.close();
  };
  render(sheet,
    h("button", { type: "button", class: "close", "aria-label": "Close", onclick: () => sheet.close() }, "✕"),
    h("p", { class: "error", role: "alert", hidden: true }),
    h("p", { class: "saved", role: "status", hidden: true }),
    bookingCard(booking, shopTz, reload, { showDate: true }));
  if (!sheet.open) sheet.showModal();
}

async function scheduleScreen() {
  calDate ??= todayIn(shopTz);
  // The day view loads its whole week, for the dots above it.
  const range = rangeFor(calView === "day" ? "week" : calView, calDate);
  const data = await get(`/bookings?from=${range.from}&days=${range.days}`);
  shopTz = data.timezone;
  const at = placer(shopTz);
  const today = todayIn(shopTz);
  const events = data.bookings.filter((b) => b.status !== "cancelled").map((b) => {
    const { date, minutes } = at(b.start_at);
    return {
      date, start: minutes, length: (b.end_at - b.start_at) / 60, status: b.status,
      label: shownName(b, b.contact_name),
      detail: b.people.map((p) => p.services.join(" + ")).join(" · "),
      flagged: b.no_shows > 0 || b.cancels > 0,
      open: () => showSheet(b),
    };
  });
  const go = (date, mode = calView) => { calDate = date; calView = mode; run(scheduleScreen); };
  const inView = data.bookings.filter((b) => {
    const { date } = at(b.start_at);
    return calView === "day" ? date === calDate : calView === "week" || date.slice(0, 7) === calDate.slice(0, 7);
  });
  const cancelled = inView.filter((b) => b.status === "cancelled");
  const grid = () => calView === "month"
    ? monthGrid({ date: calDate, from: range.from, events, today, onDay: (d) => go(d, "day") })
    : timeGrid({
      dates: calView === "day" ? [calDate] : Array.from({ length: 7 }, (_, i) => shift(range.from, i)),
      events, hours: data.hours, today, nowMinutes: at(Date.now() / 1000).minutes,
      onDay: (d) => go(d, "day"),
      onSlot: (date, minutes) => run(() => newAppointmentScreen(undefined, { date, minutes })),
    });
  // A tap on "New appointment" or another tab may have replaced the calendar while we were loading.
  if (!tabs.querySelector(".selected")?.textContent.startsWith("Appointments")) return data;
  document.body.classList.add("wide-page");
  render(view,
    h("div", { class: "calbar" },
      h("div", { class: "nav-arrows" },
        button("‹", () => go(step(calView, calDate, -1)), "arrow"),
        button("Today", () => go(todayIn(shopTz)), "small"),
        button("›", () => go(step(calView, calDate, 1)), "arrow")),
      h("label", { class: "caltitle" }, h("h2", {}, title(calView, calDate)),
        h("input", { type: "date", "aria-label": "Jump to date", value: calDate, onchange: (e) => e.target.value && go(e.target.value) })),
      h("div", { class: "segmented" }, [["day", "Day"], ["week", "Week"], ["month", "Month"]].map(([mode, label]) =>
        button(label, () => go(calDate, mode), mode === calView ? "selected" : ""))),
      button("+ New appointment", () => run(() => newAppointmentScreen()), "primary new")),
    clientSearch((c) => clientScreen(c.id)),
    calView === "day" && weekStrip(calDate, today, new Set(events.map((e) => e.date)), (d) => go(d)),
    grid(),
    earnings(inView),
    cancelled.length > 0 && h("details", {},
      h("summary", {}, `${cancelled.length} cancelled`),
      cancelled.map((b) => bookingCard(b, shopTz, scheduleScreen, { showDate: true }))));
  return data;
}

function windowsEditor(initial) {
  const list = h("div");
  const add = (from = 600, to = 1080) => {
    const row = h("div", { class: "window" },
      h("input", { type: "time", step: 300, value: toClock(from), "aria-label": "Opens" }), "to",
      h("input", { type: "time", step: 300, value: toClock(to), "aria-label": "Closes" }),
      button("✕", () => row.remove()));
    list.append(row);
  };
  initial.forEach(([a, b]) => add(a, b));
  return {
    el: h("div", {}, list, button("+ Add hours", () => add())),
    value: () => [...list.children].map((row) => {
      const [a, b] = [...row.querySelectorAll("input")].map((i) => toMinutes(i.value));
      return [a, b === 0 ? 1440 : b];
    }),
  };
}

async function availabilityScreen() {
  const setup = await get("/setup");
  const editors = setup.weekly.map(windowsEditor);

  const date = h("input", { type: "date", min: todayIn(setup.settings.timezone) });
  const label = h("input", { maxLength: 100, placeholder: "e.g. Holiday" });
  const closed = h("input", { type: "checkbox", checked: true });
  const special = windowsEditor([[600, 960]]);
  special.el.hidden = true;
  closed.onchange = () => (special.el.hidden = closed.checked);

  render(view, 
    h("div", { class: "item" },
      h("h2", {}, "Weekly hours"),
      h("p", { class: "muted" }, "Add two sets of hours to leave a break. No hours means closed. Existing appointments are not changed."),
      editors.map((e, i) => h("div", { class: "weekday" }, h("strong", {}, WEEKDAYS[i]), e.el)),
      h("div", { class: "actions" }, button("Save weekly hours", () => run(async () => {
        await send("PUT", "/weekly", { weekly: editors.map((e) => e.value()) });
      }, "Weekly hours saved."), "primary"))),
    h("div", { class: "item" },
      h("h2", {}, "Special hours"),
      h("p", { class: "muted" }, "Different hours on one date: a day off, a holiday, extra hours or a longer break."),
      h("h4", {}, "Add special hours"),
      h("div", { class: "row" }, h("label", {}, "Date", date), h("label", {}, "Label (only you see it)", label)),
      h("label", { class: "check" }, closed, "Closed all day"),
      special.el,
      h("div", { class: "actions" }, button("+ Add special hours", () => run(async () => {
        if (!date.value) throw new Error("Pick a date first.");
        if (setup.specialDays.some((d) => d.date === date.value) && !confirm(`Replace the special hours already set for ${calendarDate(date.value)}?`)) return;
        await send("PUT", "/special-days", { date: date.value, label: label.value, windows: closed.checked ? [] : special.value() });
        await availabilityScreen();
        notify("saved", `Special hours added for ${calendarDate(date.value)}.`);
      }), "primary")),
      h("h4", {}, setup.specialDays.length ? `Upcoming (${setup.specialDays.length})` : "Upcoming"),
      setup.specialDays.length
        ? h("div", { class: "list" }, setup.specialDays.map((d) => h("div", { class: "row-item" },
          h("span", { class: "who-text" },
            h("strong", {}, calendarDate(d.date)),
            h("small", {}, d.windows.length ? d.windows.map(([a, b]) => `${toTime(a)} – ${toTime(b)}`).join(", ") : "Closed", d.label ? ` · ${d.label}` : "")),
          button("Remove", () => run(async () => { await send("DELETE", `/special-days/${d.date}`); await availabilityScreen(); }), "link danger"))))
        : h("p", { class: "muted" }, "None added yet.")),
  );
}

async function clientsScreen(query = "") {
  const search = h("input", { type: "search", value: query, placeholder: "Alias, name or phone digits" });
  const results = h("div");
  const load = async () => {
    const { clients } = await get(`/clients?q=${encodeURIComponent(search.value.trim())}`);
    render(results, clients.length ? h("div", { class: "list" }, clients.map((c) => h("button", { type: "button", class: "row-item", onclick: () => clientScreen(c.id) },
      avatar(shownName(c)),
      h("span", { class: "who-text" },
        h("span", {}, h("strong", {}, shownName(c)), bookedAs(c), flags(c)),
        h("small", {}, phone(c.phone), c.notes ? ` · ${c.notes}` : "")),
      h("span", { class: "chevron", "aria-hidden": "true" }, "›"))))
      : h("p", { class: "muted" }, "No clients found."));
  };
  search.oninput = () => run(load);
  render(view, button("+ Add client", newClientScreen, "primary add"), button("Import contacts", importScreen, "wide add"), h("label", {}, "Find a client", search), results);
  await load();
}

async function clientScreen(id) {
  document.body.classList.remove("wide-page");
  await run(async () => {
    const { client, bookings, timezone } = await get(`/clients/${id}`);
    const notes = h("textarea", { rows: 5, maxLength: 4000, value: client.notes });
    const alias = h("input", { maxLength: 60, value: client.alias ?? "", placeholder: "e.g. Michael Zero Fades" });
    render(view, 
      button("‹ All clients", () => run(() => clientsScreen())),
      h("h2", {}, shownName(client), bookedAs(client), flags(client)),
      h("p", {}, h("a", { href: `tel:${client.phone}` }, phone(client.phone)), client.email ? ` · ${client.email}` : ""),
      button("+ Book appointment", () => run(() => newAppointmentScreen(client)), "primary add"),
      h("label", {}, "Alias (only you see it)", alias),
      h("label", {}, "Private notes", notes),
      button("Save", () => run(async () => {
        await send("PUT", `/clients/${id}`, { notes: notes.value, alias: alias.value });
        await clientScreen(id);
      }, "Saved."), "primary"),
      h("h3", {}, "History"),
      earnings(bookings),
      ...[...bookings].reverse().map((b) => bookingCard(b, timezone, () => clientScreen(id), { showDate: true, showClient: false })),
    );
  });
}

function importScreen() {
  const file = h("input", { type: "file", accept: ".vcf,.csv,text/vcard,text/csv" });
  const results = h("div");
  file.onchange = () => run(async () => {
    if (!file.files[0]) return;
    const { contacts, skipped } = parseContacts(await file.files[0].text());
    if (!contacts.length) return render(results, h("p", {}, "No contacts with a Canadian or US number were found in that file."));
    const boxes = contacts.map(() => h("input", { type: "checkbox", checked: true }));
    const rows = contacts.map((c, i) => h("label", { class: "contact" }, boxes[i], h("span", {}, c.name), h("small", {}, phone(`+1${c.phone}`))));
    const submit = button("", () => run(async () => {
      const chosen = contacts.filter((_, i) => boxes[i].checked);
      const total = { added: 0, updated: 0, kept: 0, skipped: 0 };
      submit.disabled = true;
      for (let i = 0; i < chosen.length; i += 150) {
        const res = await send("POST", "/clients/import", { contacts: chosen.slice(i, i + 150) });
        for (const key in total) total[key] += res[key];
      }
      await clientsScreen();
      notify("saved", `${total.added} added, ${total.updated} got an alias, ${total.kept} already had one.`);
    }), "primary add");
    const count = () => {
      const n = boxes.filter((b) => b.checked).length;
      submit.textContent = `Import ${n} contact${n === 1 ? "" : "s"}`;
      submit.disabled = !n;
    };
    boxes.forEach((b) => (b.onchange = count));
    const setAll = (value) => { boxes.forEach((b, i) => { if (!rows[i].hidden) b.checked = value; }); count(); };
    const filter = h("input", { type: "search", placeholder: "Search this list", oninput: (e) => {
      const q = e.target.value.toLowerCase();
      contacts.forEach((c, i) => (rows[i].hidden = !(c.name.toLowerCase().includes(q) || c.phone.includes(q))));
    } });
    count();
    render(results,
      h("p", {}, `${contacts.length} contacts found.`, skipped ? ` ${skipped} without a usable number were left out.` : ""),
      h("div", { class: "row" }, button("Select all", () => setAll(true)), button("Select none", () => setAll(false))),
      filter,
      h("div", { class: "contacts" }, rows),
      submit);
  });
  render(view,
    button("‹ All clients", () => run(() => clientsScreen())),
    h("div", { class: "item" },
      h("h2", {}, "Import contacts"),
      h("p", { class: "muted" }, "iPhone: Contacts → Lists → press and hold a list → Export, then save to Files. Google Contacts: Export → Google CSV."),
      h("p", { class: "muted" }, "Contact names are saved as your private aliases. Untick anyone who isn't a client."),
      h("label", {}, "Contacts file (.vcf or .csv)", file),
      results));
}

async function noticesScreen() {
  const setup = await get("/setup");
  const message = h("textarea", { rows: 3, maxLength: 500 });
  const starts = h("input", { type: "date" });
  const ends = h("input", { type: "date" });
  render(view, 
    h("div", { class: "item" },
      h("h2", {}, "Post a notice"),
      h("label", {}, "Message shown at the top of the booking page", message),
      h("div", { class: "row" }, h("label", {}, "Show from (optional)", starts), h("label", {}, "Until (optional)", ends)),
      h("div", { class: "actions" }, button("Post notice", () => run(async () => {
        await send("POST", "/notices", { message: message.value, startsOn: starts.value, endsOn: ends.value });
        await noticesScreen();
      }, "Notice posted."), "primary"))),
    ...setup.notices.map((n) => h("article", { class: "item" },
      h("p", { class: "message" }, n.message),
      h("p", { class: "muted" }, `${n.starts_on ? `From ${calendarDate(n.starts_on)}` : "Showing now"}${n.ends_on ? ` until ${calendarDate(n.ends_on)}` : ""}`),
      button("Delete", () => run(async () => { await send("DELETE", `/notices/${n.id}`); await noticesScreen(); })))),
  );
}

async function servicesScreen() {
  const setup = await get("/setup");
  const editor = (s) => {
    const name = h("input", { value: s?.name ?? "", maxLength: 60 });
    const duration = h("input", { type: "number", min: 5, max: 240, step: 5, value: s?.duration_min ?? 30 });
    const cost = h("input", { type: "number", min: 0, step: "0.01", value: s?.price_cents == null ? "" : s.price_cents / 100 });
    const active = h("input", { type: "checkbox", checked: s ? Boolean(s.active) : true });
    return h("div", { class: "item" },
      h("div", { class: "row" }, h("label", {}, s ? "Service" : "New service", name), h("label", {}, "Minutes", duration), h("label", {}, "Price $ (optional)", cost)),
      h("div", { class: "actions" },
        h("label", { class: "check" }, active, "Bookable"),
        button(s ? "Save" : "Add service", () => run(async () => {
          await send("POST", "/services", {
            id: s?.id, name: name.value, durationMin: Number(duration.value), active: active.checked,
            priceCents: cost.value === "" ? null : Math.round(Number(cost.value) * 100),
          });
          await servicesScreen();
        }, "Service saved."), "primary small")));
  };
  render(view, ...setup.services.map(editor), editor(null));
}

async function settingsScreen() {
  const { settings } = await get("/setup");
  const inputs = {};
  const field = (key, label, attrs = {}) => h("label", {}, label, (inputs[key] = h("input", { ...attrs, value: settings[key] })));
  const check = (key, label) => h("label", { class: "check" }, (inputs[key] = h("input", { type: "checkbox", checked: settings[key] === "1" })), label);
  render(view, 
    h("div", { class: "item" },
      h("h2", {}, "Shown on the booking page"),
      field("business_name", "Business name", { maxLength: 60 }),
      field("intersection", "Main intersection", { maxLength: 100, placeholder: "e.g. Main & Bronte" }),
      field("city", "City", { maxLength: 60 }),
      check("show_prices", "Show service prices on the booking page"),
      field("contact_text", "How to cancel or change (also in the confirmation text)", { maxLength: 160, placeholder: "e.g. Text Simon at 905-555-0123" })),
    h("div", { class: "item" },
      h("h2", {}, "Private address"),
      h("p", { class: "muted" }, "Never shown on the website. Sent by text only where you switch it on below."),
      field("full_address", "Full address", { maxLength: 200 }),
      check("address_in_confirmation", "Include in the confirmation text"),
      check("address_in_reminders", "Include in reminder texts")),
    h("div", { class: "item" },
      h("h2", {}, "Booking rules"),
      field("min_notice_min", "Minimum notice (minutes)", { type: "number", min: 0, step: 5 }),
      field("max_days_ahead", "How many days ahead people can book (max 60)", { type: "number", min: 1, max: 60 }),
      h("label", {}, "Time between start times", (inputs.slot_step_min = h("select", {},
        [5, 10, 15, 20, 30, 60].map((n) => h("option", { value: n, selected: String(n) === settings.slot_step_min }, `${n} minutes`))))),
      field("slot_window_min", "Offer times up to this many minutes after the day's first opening (0 = all day)", { type: "number", min: 0, step: 5 }),
      h("label", {}, "Time zone", (inputs.timezone = h("select", {},
        TIMEZONES.map(([value, label]) => h("option", { value, selected: value === settings.timezone }, label)))))),
    h("div", { class: "actions" }, button("Save settings", () => run(async () => {
      const body = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === "checkbox" ? el.checked : el.value]));
      await send("PUT", "/settings", body);
      shopTz = body.timezone;
    }, "Settings saved."), "primary")),
  );
}

async function messagesScreen() {
  const { messages, testMode } = await get("/messages");
  render(view, 
    testMode && h("p", { class: "note" }, "Test mode: no real texts are sent. Messages appear here instead."),
    ...(messages.length ? messages.map((m) => h("article", { class: "item" },
      h("header", {}, h("strong", {}, `${phone(m.phone)} · ${m.kind.replace("_", " ")}`),
        h("span", { class: m.status === "failed" ? "badge flag" : "badge" }, m.status)),
      h("p", { class: "muted" }, `${day(m.created_at, shopTz)} ${time(m.created_at, shopTz)}`),
      m.detail && h("p", { class: "message" }, m.detail))) : [h("p", { class: "muted" }, "No messages yet.")]),
  );
}

const SCREENS = {
  Appointments: scheduleScreen, Availability: availabilityScreen, Clients: () => clientsScreen(),
  Notices: noticesScreen, Services: servicesScreen, Settings: settingsScreen, Texts: messagesScreen,
};

function open(name) {
  document.body.classList.remove("wide-page");
  sheet.close();
  for (const tab of tabs.children) tab.classList.toggle("selected", tab.textContent === name);
  render(view, h("p", {}, "Loading…"));
  run(SCREENS[name]);
}

function signedIn(value) {
  tabs.hidden = !value;
  document.getElementById("logout").hidden = !value;
}

function loginScreen() {
  signedIn(false);
  prompt_.close();
  sheet.close();
  document.body.classList.remove("wide-page");
  const password = h("input", { type: "password", autocomplete: "current-password", required: true });
  render(view, h("form", {
    class: "card",
    onsubmit: (e) => {
      e.preventDefault();
      run(async () => {
        await send("POST", "/login", { password: password.value });
        start();
      });
    },
  }, h("label", {}, "Password", password), h("button", { type: "submit", class: "primary" }, "Sign in")));
}

async function start() {
  try {
    shopTz = (await get("/setup")).settings.timezone;
  } catch (e) {
    loginScreen();
    if (e.status !== 401) notify("error", e.message);
    return;
  }
  signedIn(true);
  open("Appointments");
}

tabs.append(...Object.keys(SCREENS).map((name) => h("button", { type: "button", class: "chip", onclick: () => open(name) }, name)));
document.getElementById("logout").onclick = () => run(async () => { await send("POST", "/logout"); loginScreen(); });
start();

// Keep an installed app current: reload when a new version has been deployed.
navigator.serviceWorker?.register("/sw.js", { scope: "/admin" });
const updateButton = document.getElementById("update");
updateButton.onclick = () => location.reload();
let loadedVersion = null;
let unsaved = false; // don't reload over something being typed
view.addEventListener("input", () => (unsaved = true));
view.addEventListener("click", (e) => { if (e.target.closest("button")) unsaved = false; });
sheet.addEventListener("input", () => (unsaved = true));
sheet.addEventListener("close", () => (unsaved = false));
prompt_.addEventListener("input", () => (unsaved = true));
prompt_.addEventListener("close", () => (unsaved = false));
tabs.addEventListener("click", () => (unsaved = false));

async function checkVersion() {
  try {
    const { version } = await api("/api/version");
    loadedVersion ??= version;
    if (version === loadedVersion) return;
    if (unsaved) updateButton.hidden = false;
    else location.reload();
  } catch { /* offline: try again later */ }
}
checkVersion();
setInterval(checkVersion, 60_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
