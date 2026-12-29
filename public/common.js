// Small DOM helper. All text is inserted as text nodes, never as HTML.
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** Replaces an element's contents, flattening lists and dropping false/empty entries. */
export function render(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}

export const time = (sec, tz) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(sec * 1000).replace(/\s/g, "\u00a0"); // keep "11:30 AM" on one line

export const day = (sec, tz) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(sec * 1000);

/** Formats a YYYY-MM-DD calendar date without shifting it between time zones. */
export const calendarDate = (date, opts = { weekday: "short", month: "short", day: "numeric" }) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(new Date(`${date}T12:00:00Z`));

export const money = (cents) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** "9055550123" -> "(905) 555-0123", as far as it has been typed. Never more than 10 digits. */
export function formatPhoneInput(value) {
  // North American area codes never start with 0 or 1, so a leading +1 / 1 can be dropped.
  const d = value.replace(/\D/g, "").replace(/^[01]+/, "").slice(0, 10);
  if (d.length <= 3) return d && `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

/** Keeps a phone box formatted while typing or pasting, without the cursor jumping. */
export function maskPhone(input) {
  input.addEventListener("input", () => {
    const digitsBefore = input.value.slice(0, input.selectionStart).replace(/\D/g, "").length;
    const atEnd = input.selectionStart === input.value.length;
    input.value = formatPhoneInput(input.value);
    if (atEnd) return;
    let pos = 0;
    for (let seen = 0; pos < input.value.length && seen < digitsBefore; pos++) if (/\d/.test(input.value[pos])) seen++;
    input.setSelectionRange(pos, pos);
  });
  return input;
}

export const phone = (p) => p.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
