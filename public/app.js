import { api, calendarDate, day, h, maskPhone, money, render, time } from "/common.js";

const view = document.getElementById("view");
const errorBox = document.getElementById("error");
const STEPS = ["Services", "Time", "Details", "Confirm"];

let info;
const state = {
  people: [{ name: "", serviceIds: [] }],
  days: [], date: null, startAt: null,
  name: "", phone: "", email: "",
  pendingId: null,
};

function showError(message) {
  errorBox.textContent = message || "";
  errorBox.hidden = !message;
  if (message) errorBox.scrollIntoView({ block: "nearest" });
}

// Each step is a history entry, so the phone's back gesture goes back a step instead of leaving.
let current = 0;
let renders = 0; // lets slow requests notice that the customer has moved on
let booked = false;
let flash = ""; // message to show once we've stepped back
history.replaceState({ step: 0 }, "");

const goBackTo = (step) => history.go(step - current);

function show(step, ...content) {
  showError("");
  renders++;
  if (step > current && step < 4) history.pushState({ step }, "");
  current = step;
  document.getElementById("steps").replaceChildren(
    ...STEPS.map((label, i) => h("li", { class: i < step ? "done" : i === step ? "current" : "" },
      // Earlier steps can be tapped until the booking is made.
      i < step && step < 4 ? h("button", { type: "button", class: "step", onclick: () => goBackTo(i) }, label) : label)),
  );
  // One Back button, always in the same place at the top, saying where it goes.
  render(view,
    step > 0 && step < 4 && h("button", { type: "button", class: "ghost back", onclick: () => goBackTo(step - 1) }, `‹ Back to ${STEPS[step - 1].toLowerCase()}`),
    ...content);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

window.addEventListener("popstate", (e) => {
  if (booked) return location.reload(); // start a fresh booking
  current = e.state?.step ?? 0;
  const message = flash;
  flash = "";
  if (current === 0) servicesStep();
  else if (current === 1 || !state.startAt) loadTimes(message);
  else detailsStep();
});

/** The chosen time was taken: go back to the list of times and say why. */
function timeTaken(message) {
  flash = message;
  goBackTo(1);
}

const service = (id) => info.services.find((s) => s.id === id);
const minutesFor = (p) => p.serviceIds.reduce((n, id) => n + service(id).duration_min, 0);
const totalMinutes = () => state.people.reduce((n, p) => n + minutesFor(p), 0);
const price = (cents) => (cents === null ? "" : ` · ${money(cents)}`);
// Null when any chosen service has no price (or prices are hidden), so we never show a partial total.
const priceOf = (ids) => ids.reduce((n, id) => (n === null || service(id).price_cents === null ? null : n + service(id).price_cents), 0);
const totalPrice = () => priceOf(state.people.flatMap((p) => p.serviceIds));

// The first person is whoever is booking, unless they type another name.
const personName = (p, i) => p.name.trim() || (i === 0 ? state.name.trim() : "");

function servicesStep() {
  const total = h("p", { class: "total" });
  const updateTotal = () => (total.textContent = totalMinutes() ? `Total: ${totalMinutes()} minutes${price(totalPrice())}` : "");

  // Booking just for yourself needs no name here: it's asked once, with your details.
  const group = state.people.length > 1;
  const people = state.people.map((person, i) =>
    h("fieldset", { class: "person" },
      group && h("legend", {}, i === 0 ? "You" : `Person ${i + 1}`),
      i > 0 && h("button", { type: "button", class: "link remove", onclick: () => { state.people.splice(i, 1); servicesStep(); } }, "Remove"),
      group && h("label", {}, i === 0 ? "Your name" : "Their name",
        h("input", {
          value: i === 0 ? state.name : person.name, maxLength: 60, autocomplete: i === 0 ? "name" : "off",
          oninput: (e) => (i === 0 ? (state.name = e.target.value) : (person.name = e.target.value)),
        })),
      h("div", { class: "services" }, info.services.map((s) =>
        h("label", { class: "service" },
          h("input", {
            type: "checkbox", checked: person.serviceIds.includes(s.id),
            onchange: (e) => {
              person.serviceIds = e.target.checked ? [...person.serviceIds, s.id] : person.serviceIds.filter((x) => x !== s.id);
              updateTotal();
            },
          }),
          h("span", {}, h("strong", {}, s.name), h("small", {}, `${s.duration_min} min${price(s.price_cents)}`))))),
    ));

  updateTotal();
  show(0,
    h("h2", {}, "Select your services"),
    people,
    state.people.length < info.maxPeople &&
      h("button", { type: "button", class: "ghost wide", onclick: () => { state.people.push({ name: "", serviceIds: [] }); servicesStep(); } }, "+ Add another person"),
    total,
    h("div", { class: "actions" },
      h("button", {
        type: "button", class: "primary",
        onclick: () => {
          if (state.people.length > 1 && state.people.some((p, i) => !personName(p, i))) return showError("Add a name for each person.");
          if (state.people.some((p) => !p.serviceIds.length)) return showError("Choose at least one service for each person.");
          if (totalMinutes() > info.maxMinutes) return showError("That's too long for one booking. Please split it up.");
          loadTimes();
        },
      }, "Choose a time")),
  );
}

async function loadTimes(message) {
  show(1, h("p", {}, "Finding open times…"));
  const mine = renders;
  try {
    const { days } = await api(`/api/availability?duration=${totalMinutes()}`);
    if (mine !== renders) return;
    state.days = days;
  } catch (e) {
    if (mine !== renders) return;
    return showError(e.message);
  }
  if (!state.days.some((d) => d.date === state.date)) state.date = state.days[0]?.date ?? null;
  state.startAt = null;
  timeStep();
  if (message) showError(message);
}

function timeStep() {
  const current = state.days.find((d) => d.date === state.date);
  const hours = new Map();
  for (const start of current?.slots ?? []) {
    const label = time(start, info.timezone).replace(/:\d\d/, "");
    hours.set(label, [...(hours.get(label) ?? []), start]);
  }
  show(1,
    h("h2", {}, "Select a time"),
    !current && h("p", {}, "There are no open times right now. Please check back soon."),
    h("div", { class: "dates" }, state.days.map((d) =>
      h("button", {
        type: "button", class: d.date === state.date ? "chip selected" : "chip",
        onclick: () => { state.date = d.date; state.startAt = null; timeStep(); },
      }, calendarDate(d.date)))),
    [...hours].map(([label, starts]) =>
      h("div", { class: "hour" },
        h("h3", {}, label),
        h("div", { class: "times" }, starts.map((start) =>
          h("button", {
            type: "button", class: start === state.startAt ? "chip selected" : "chip",
            onclick: () => { state.startAt = start; detailsStep(); },
          }, time(start, info.timezone)))))),
  );
}

function summary() {
  return h("div", { class: "summary" },
    h("strong", {}, `${day(state.startAt, info.timezone)} at ${time(state.startAt, info.timezone)}`),
    h("ul", {}, state.people.map((p, i) =>
      h("li", {}, `${state.people.length > 1 ? `${personName(p, i)} — ` : ""}${p.serviceIds.map((id) => service(id).name).join(" + ")}${price(priceOf(p.serviceIds))}`))),
    totalLine());
}

function totalLine() {
  const total = totalPrice();
  return total === null ? null : h("p", { class: "price-total" }, h("span", {}, "Total, paid in person"), h("strong", {}, money(total)));
}

function detailsStep() {
  const field = (key, label, attrs) => {
    const input = h("input", { ...attrs, value: state[key] });
    if (attrs.type === "tel") maskPhone(input); // formats first, so the saved value is formatted
    input.addEventListener("input", () => (state[key] = input.value));
    return h("label", {}, label, input);
  };
  show(2,
    h("h2", {}, "Your details"),
    summary(),
    h("form", { onsubmit: (e) => { e.preventDefault(); askPolicy(); } },
      field("name", "Name", { required: true, maxLength: 60, autocomplete: "name" }),
      field("phone", "Mobile number", { required: true, type: "tel", inputMode: "tel", autocomplete: "tel", placeholder: "(905) 555-0123" }),
      field("email", "Email (optional)", { type: "email", maxLength: 120, autocomplete: "email" }),
      h("p", { class: "muted" }, "We'll text a code to confirm it's you, then send your confirmation and reminders to this number."),
      h("div", { class: "actions" }, h("button", { type: "submit", class: "primary" }, "Book"))),
  );
}

function askPolicy() {
  const dialog = document.getElementById("policy");
  dialog.querySelector(".policy-text").textContent = info.policy;
  dialog.querySelector(".contact").textContent = info.contactText;
  for (const button of dialog.querySelectorAll("button")) {
    button.onclick = () => {
      dialog.close();
      if (button.value === "agree") requestCode();
    };
  }
  dialog.showModal();
}

let sending = false;
async function requestCode() {
  if (sending) return;
  sending = true;
  showError("");
  const mine = renders;
  try {
    const res = await api("/api/bookings", {
      method: "POST",
      body: {
        name: state.name, phone: state.phone, email: state.email, startAt: state.startAt, acceptedPolicy: true,
        people: state.people.map((p, i) => ({ name: personName(p, i), serviceIds: p.serviceIds })),
      },
    });
    if (mine !== renders) return;
    state.pendingId = res.pendingId;
    codeStep();
  } catch (e) {
    if (mine !== renders) return;
    if (e.status === 409) timeTaken(e.message);
    else showError(e.message);
  } finally {
    sending = false;
  }
}

function codeStep() {
  const input = h("input", { class: "code", inputMode: "numeric", autocomplete: "one-time-code", maxLength: 6, required: true, pattern: "\\d{6}" });
  const submit = h("button", { type: "submit", class: "primary" }, "Confirm booking");
  show(3,
    h("h2", {}, "Enter your code"),
    h("p", {}, `We texted a 6-digit code to ${state.phone.replace(/ /g, "\u00a0").replace(/-/g, "\u2011")}. Your time isn't held until you confirm.`),
    summary(),
    h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        submit.disabled = true;
        showError("");
        try {
          const result = await api("/api/bookings/verify", { method: "POST", body: { pendingId: state.pendingId, code: input.value } });
          doneStep(result);
        } catch (err) {
          if (err.status === 409) timeTaken(err.message);
          else showError(err.message);
          submit.disabled = false;
        }
      },
    },
      h("label", {}, "Verification code", input),
      h("div", { class: "actions" }, submit)),
    h("button", { type: "button", class: "link", onclick: requestCode }, "Send a new code"),
  );
  input.focus();
}

function doneStep(result) {
  booked = true;
  show(4,
    h("div", { class: "success", "aria-hidden": "true" }, "✓"),
    h("h2", {}, "Booking confirmed"),
    h("div", { class: "summary" },
      h("strong", {}, `${day(result.startAt, info.timezone)} at ${time(result.startAt, info.timezone)}`),
      h("ul", {}, result.people.map((p) => h("li", {}, `${p.name} — ${p.services.join(" + ")}`))),
      totalLine()),
    h("p", {}, "A confirmation text is on its way. We'll remind you 24 hours and 1 hour before."),
    h("p", { class: "policy" }, info.policy),
    h("p", { class: "muted" }, info.contactText),
    h("button", { type: "button", class: "ghost", onclick: () => location.reload() }, "Make another booking"),
  );
}

try {
  info = await api("/api/info");
  document.title = `${info.businessName} — Book a cut`;
  document.getElementById("business").textContent = info.businessName;
  document.getElementById("location").textContent = [info.intersection, info.city].filter(Boolean).join(" · ");
  document.getElementById("notices").replaceChildren(...info.notices.map((n) => h("p", { class: "notice" }, n)));
  servicesStep();
} catch {
  render(view, h("p", {}, "Booking is unavailable right now. Please try again shortly."));
}
