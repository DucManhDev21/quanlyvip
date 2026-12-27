-- Nâng cấp database ĐÃ CÓ SẴN lên bản 2. Chỉ chạy MỘT LẦN.
-- Nếu chạy lại, lệnh ADD COLUMN sẽ báo lỗi "duplicate column" (có thể bỏ qua).
--   npx wrangler d1 execute bot-quan-ly --remote --file=migrate_v2.sql

ALTER TABLE chat_stats ADD COLUMN last_hash INTEGER;
ALTER TABLE chat_stats ADD COLUMN dup_count INTEGER DEFAULT 0;

CREATE TABLE IF NOT EXISTS msg_log (
  chat_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  count INTEGER DEFAULT 0,
  PRIMARY KEY (chat_id, day, hour, user_id)
);
CREATE INDEX IF NOT EXISTS idx_msg_log_day ON msg_log (chat_id, day);

CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  user_id INTEGER,
  name TEXT,
  due_at INTEGER NOT NULL,
  text TEXT,
  sent INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders (sent, due_at);

CREATE TABLE IF NOT EXISTS birthdays (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  name TEXT,
  day INTEGER NOT NULL,
  month INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_birthdays_date ON birthdays (month, day);

CREATE TABLE IF NOT EXISTS pending_verify (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  message_id INTEGER,
  due_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
