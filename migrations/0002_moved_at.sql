-- When Simon last changed an appointment's time. Reminders count from this instead of created_at.
ALTER TABLE bookings ADD COLUMN moved_at INTEGER;
