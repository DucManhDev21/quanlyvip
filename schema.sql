-- Tạo đầy đủ bảng cho D1 (bot-quan-ly). Dùng cho database MỚI.
-- Database đã có sẵn từ trước: dùng migrate_v2.sql thay vì file này.
--   npx wrangler d1 execute bot-quan-ly --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS groups_config (
  chat_id INTEGER PRIMARY KEY,
  title TEXT,
  city TEXT,
  reminders_on INTEGER DEFAULT 0,
  anti_link INTEGER DEFAULT 0,
  anti_spam INTEGER DEFAULT 1,
  anti_badword INTEGER DEFAULT 0,
  badwords TEXT DEFAULT '',
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS chat_stats (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  name TEXT,
  username TEXT,
  messages INTEGER DEFAULT 0,
  window_start INTEGER DEFAULT 0,
  window_count INTEGER DEFAULT 0,
  last_seen INTEGER DEFAULT 0,
  last_hash INTEGER,
  dup_count INTEGER DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_stats_username ON chat_stats (chat_id, username);

CREATE TABLE IF NOT EXISTS warns (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  count INTEGER DEFAULT 0,
  last_reason TEXT,
  updated_at INTEGER,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS mod_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER
);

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
