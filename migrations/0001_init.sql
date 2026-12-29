CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min > 0 AND duration_min % 5 = 0),
  price_cents INTEGER,
  active INTEGER NOT NULL DEFAULT 1
);

-- Weekly opening windows. Several rows per weekday allow for breaks.
CREATE TABLE weekly_hours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL
);

-- Overrides the weekly hours for one date. windows is JSON [[start_min,end_min],...]; [] = closed.
CREATE TABLE special_days (
  date TEXT PRIMARY KEY,
  windows TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT ''
);

CREATE TABLE notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message TEXT NOT NULL,
  starts_on TEXT,
  ends_on TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  alias TEXT, -- Simon's private name for them; never shown or texted to the client
  email TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- Times are Unix seconds (UTC).
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  contact_name TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','completed','no_show','cancelled')),
  cancelled_by TEXT CHECK (cancelled_by IN ('client','barber')),
  late_cancel INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  -- What Simon actually charged and was tipped, entered after the visit.
  fee_cents INTEGER,
  tip_cents INTEGER,
  reminder_24_at INTEGER,
  reminder_24_tries INTEGER NOT NULL DEFAULT 0,
  reminder_1_at INTEGER,
  reminder_1_tries INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX bookings_start ON bookings(start_at);
CREATE INDEX bookings_client ON bookings(client_id);

CREATE TABLE booking_people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  name TEXT NOT NULL,
  services TEXT NOT NULL,
  duration_min INTEGER NOT NULL
);
CREATE INDEX booking_people_booking ON booking_people(booking_id);

-- One row per occupied 5-minute block. The primary key makes double-booking impossible.
CREATE TABLE booking_slots (
  slot_at INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id)
);
CREATE INDEX booking_slots_booking ON booking_slots(booking_id);

CREATE TABLE pending_bookings (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  payload TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);

CREATE TABLE sms_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  phone TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);

CREATE TABLE rate_events (key TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX rate_events_key ON rate_events(key, created_at);

-- Starting values. All editable in the admin screen.
INSERT INTO settings (key, value) VALUES
  ('business_name', 'Simon''s Snips'),
  ('intersection', 'Main & Bronte'),
  ('city', 'Milton'),
  ('show_prices', '1'),
  ('full_address', ''),
  ('address_in_confirmation', '0'),
  ('address_in_reminders', '0'),
  ('contact_text', ''),
  ('timezone', 'America/Toronto'),
  ('min_notice_min', '60'),
  ('max_days_ahead', '30'),
  ('slot_window_min', '90'),
  ('slot_step_min', '5');

INSERT INTO services (name, duration_min) VALUES
  ('Haircut', 30), ('Beard trim', 15), ('Haircut + beard', 45), ('Kids cut', 25);

INSERT INTO weekly_hours (weekday, start_min, end_min) VALUES
  (2, 600, 1080), (3, 600, 1080), (4, 600, 1080), (5, 600, 1080), (6, 600, 960);
