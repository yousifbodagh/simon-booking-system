// Reads contacts exported from a phone (vCard .vcf) or from Google/Outlook (.csv).
// Runs in the browser; only the rows Simon ticks are sent to the server.

const unescapeText = (s) => s.replace(/\\n/gi, " ").replace(/\\([\\,;:])/g, "$1").trim();

function decodeQuotedPrintable(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "=" && /^[0-9A-F]{2}$/i.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(...new TextEncoder().encode(s[i]));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseVcard(text) {
  const unfolded = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").replace(/(ENCODING=QUOTED-PRINTABLE[^\n]*)=\n/gi, "$1");
  const cards = [];
  let card;
  for (const line of unfolded.split("\n")) {
    if (/^BEGIN:VCARD/i.test(line)) card = { name: "", phones: [] };
    else if (/^END:VCARD/i.test(line)) { if (card) cards.push(card); card = null; }
    else if (card) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const [field, ...params] = line.slice(0, colon).replace(/^item\d+\./i, "").toUpperCase().split(";");
      let value = line.slice(colon + 1);
      if (params.some((p) => p.includes("QUOTED-PRINTABLE"))) value = decodeQuotedPrintable(value);
      if (field === "FN") card.name = unescapeText(value);
      else if (field === "N" && !card.name) {
        const [last = "", first = "", middle = ""] = value.split(";");
        card.name = unescapeText([first, middle, last].filter(Boolean).join(" "));
      } else if (field === "TEL") card.phones.push({ number: value.replace(/^tel:/i, ""), mobile: /CELL|IPHONE|MOBILE/.test(params.join(";")) });
    }
  }
  return cards;
}

function csvRows(text) {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], row = rows[rows.length - 1];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
      else if (ch === '"') quoted = false;
      else row[row.length - 1] += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push("");
    else if (ch === "\n") rows.push([""]);
    else if (ch !== "\r") row[row.length - 1] += ch;
  }
  return rows.filter((r) => r.some(Boolean));
}

function parseCsv(text) {
  const [header = [], ...rows] = csvRows(text);
  const keys = header.map((k) => k.trim().toLowerCase());
  const col = (row, name) => (keys.includes(name) ? row[keys.indexOf(name)]?.trim() ?? "" : "");
  return rows.map((row) => {
    const name = col(row, "name") || ["first name", "given name", "middle name", "last name", "family name"]
      .map((k) => col(row, k)).filter(Boolean).join(" ");
    const phones = keys.flatMap((key, i) => {
      if (!/phone|mobile/.test(key) || /type|label|fax/.test(key)) return [];
      const label = key + " " + col(row, key.replace("value", "label")) + col(row, key.replace("value", "type"));
      return (row[i] ?? "").split(":::").filter((n) => n.trim()).map((number) => ({ number, mobile: /mobile|cell/i.test(label) }));
    });
    return { name, phones };
  });
}

function tenDigits(number) {
  let d = number.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  else if (number.trim().startsWith("+")) return null;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : null;
}

/** One entry per phone number: the contact's mobile if marked, otherwise their first usable number. */
export function parseContacts(text) {
  const cards = /BEGIN:VCARD/i.test(text) ? parseVcard(text) : parseCsv(text.replace(/^\uFEFF/, ""));
  const byPhone = new Map();
  let skipped = 0;
  for (const card of cards) {
    const usable = card.phones.map((p) => ({ ...p, phone: tenDigits(p.number) })).filter((p) => p.phone);
    const chosen = usable.find((p) => p.mobile) ?? usable[0];
    if (!card.name || !chosen) skipped++;
    else if (!byPhone.has(chosen.phone)) byPhone.set(chosen.phone, { name: card.name.slice(0, 60), phone: chosen.phone });
  }
  return { contacts: [...byPhone.values()].sort((a, b) => a.name.localeCompare(b.name)), skipped };
}
