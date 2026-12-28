import { api, calendarDate, day, h, phone, render, time } from "/common.js";

const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const todayIn = (tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const shift = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const toClock = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toMinutes = (clock) => (clock ? Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5)) : NaN);

function notify(id, message) {
  for (const other of ["error", "saved"]) document.getElementById(other).hidden = true;
  if (!message) return;
  const el = document.getElementById(id);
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

const flags = (c) => [
  c.no_shows > 0 && h("span", { class: "badge flag" }, `⚑ ${c.no_shows} no-show${c.no_shows > 1 ? "s" : ""}`),
  c.cancels > 0 && h("span", { class: "badge flag" }, `⚑ ${c.cancels} cancelled`),
];

function bookingCard(b, tz, reload, { showDate = false, showClient = true } = {}) {
  const set = (status, cancelledBy, question) => () => {
    if (question && !confirm(question)) return;
    run(async () => {
      await send("POST", `/bookings/${b.id}/status`, { status, cancelledBy });
      await reload();
    });
  };
  const label = { booked: "", completed: "Completed", no_show: "No show", cancelled: b.cancelled_by === "barber" ? "Cancelled by you" : "Cancelled by client" }[b.status];
  return h("article", { class: `item ${b.status}` },
    h("header", {},
      h("strong", {}, `${showDate ? `${day(b.start_at, tz)}, ` : ""}${time(b.start_at, tz)} – ${time(b.end_at, tz)}`),
      h("span", {},
        label && h("span", { class: `badge ${b.status === "completed" ? "completed" : "flag"}` }, label),
        b.late_cancel ? h("span", { class: "badge flag" }, "Less than 24h notice") : null)),
    showClient && h("p", {},
      button(b.contact_name, () => clientScreen(b.client_id), "link"), " ",
      h("a", { href: `tel:${b.phone}` }, phone(b.phone)), b.email ? ` · ${b.email}` : "", flags(b)),
    b.people.map((p) => h("p", {}, `${p.name} — ${p.services.join(" + ")} (${p.duration} min)`)),
    showClient && b.notes && h("p", { class: "note" }, b.notes),
    h("div", { class: "row" },
      b.status === "booked" ? [
        button("Completed", set("completed")),
        button("No show", set("no_show", null, `Mark ${b.contact_name} as a no-show?`)),
        button("Client cancelled", set("cancelled", "client", `Cancel for ${b.contact_name}? This flags them.`)),
        button("I cancelled", set("cancelled", "barber", `Cancel this appointment? ${b.contact_name} is NOT texted automatically.`)),
      ] : button("Undo — back to booked", set("booked"))),
  );
}

let shopTz = "America/Toronto";
let scheduleFrom = null;
let scheduleDays = 1;

async function scheduleScreen() {
  scheduleFrom ??= todayIn(shopTz);
  const data = await get(`/bookings?from=${scheduleFrom}&days=${scheduleDays}`);
  shopTz = data.timezone;
  const move = (n) => { scheduleFrom = shift(scheduleFrom, n); run(scheduleScreen); };
  render(view, 
    h("div", { class: "row" },
      button("‹ Earlier", () => move(-scheduleDays)),
      h("label", {}, "From", h("input", { type: "date", value: scheduleFrom, onchange: (e) => { if (e.target.value) { scheduleFrom = e.target.value; run(scheduleScreen); } } })),
      h("label", {}, "Show", h("select", { onchange: (e) => { scheduleDays = Number(e.target.value); run(scheduleScreen); } },
        [[1, "One day"], [7, "Week"], [31, "Month"]].map(([v, t]) => h("option", { value: v, selected: v === scheduleDays }, t)))),
      button("Today", () => { scheduleFrom = todayIn(shopTz); run(scheduleScreen); }),
      button("Later ›", () => move(scheduleDays))),
    h("h2", {}, scheduleDays === 1 ? calendarDate(scheduleFrom, { weekday: "long", month: "long", day: "numeric" }) : `${calendarDate(scheduleFrom)} – ${calendarDate(shift(scheduleFrom, scheduleDays - 1))}`),
    data.bookings.length
      ? h("div", {}, data.bookings.map((b) => bookingCard(b, shopTz, scheduleScreen, { showDate: scheduleDays > 1 })))
      : h("p", { class: "muted" }, "No appointments."),
  );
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
      h("h2", {}, "Special days"),
      h("p", { class: "muted" }, "Replaces the weekly hours on one date: a day off, a holiday, extra hours or a longer break."),
      h("div", { class: "row" }, h("label", {}, "Date", date), h("label", {}, "Label (only you see it)", label)),
      h("label", { class: "check" }, closed, "Closed all day"),
      special.el,
      h("div", { class: "actions" }, button("Save special day", () => run(async () => {
        await send("PUT", "/special-days", { date: date.value, label: label.value, windows: closed.checked ? [] : special.value() });
        await availabilityScreen();
      }, "Special day saved."), "primary")),
      setup.specialDays.map((d) => h("p", {},
        h("strong", {}, calendarDate(d.date)), ` — ${d.windows.length ? d.windows.map(([a, b]) => `${toClock(a)}–${toClock(b)}`).join(", ") : "Closed"} ${d.label} `,
        button("Remove", () => run(async () => { await send("DELETE", `/special-days/${d.date}`); await availabilityScreen(); }))))),
  );
}

async function clientsScreen(query = "") {
  const search = h("input", { type: "search", value: query, placeholder: "Name or phone digits" });
  const results = h("div");
  const load = async () => {
    const { clients } = await get(`/clients?q=${encodeURIComponent(search.value.trim())}`);
    render(results, ...(clients.length ? clients.map((c) => h("article", { class: "item" },
      button(c.name, () => clientScreen(c.id), "link"), ` ${phone(c.phone)}`, flags(c),
      c.notes && h("p", { class: "note" }, c.notes))) : [h("p", { class: "muted" }, "No clients found.")]));
  };
  search.oninput = () => run(load);
  render(view, h("label", {}, "Find a client", search), results);
  await load();
}

async function clientScreen(id) {
  await run(async () => {
    const { client, bookings, timezone } = await get(`/clients/${id}`);
    const notes = h("textarea", { rows: 5, maxLength: 4000, value: client.notes });
    render(view, 
      button("‹ All clients", () => run(() => clientsScreen())),
      h("h2", {}, client.name, flags(client)),
      h("p", {}, h("a", { href: `tel:${client.phone}` }, phone(client.phone)), client.email ? ` · ${client.email}` : ""),
      h("label", {}, "Private notes", notes),
      button("Save notes", () => run(() => send("PUT", `/clients/${id}/notes`, { notes: notes.value }), "Notes saved."), "primary"),
      h("h3", {}, "History"),
      ...[...bookings].reverse().map((b) => bookingCard(b, timezone, () => clientScreen(id), { showDate: true, showClient: false })),
    );
  });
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
      field("intersection", "Main intersection", { maxLength: 100, placeholder: "e.g. Main St & King St" }),
      field("city", "City", { maxLength: 60 }),
      field("contact_text", "How to cancel or change (also in the confirmation text)", { maxLength: 160, placeholder: "e.g. Text Simon at 416-555-0123" })),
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
      field("timezone", "Time zone", { placeholder: "America/Toronto" })),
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
