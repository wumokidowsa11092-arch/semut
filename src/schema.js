// Operator data only. No email, OTP, or chat-transcript columns.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY, nickname TEXT NOT NULL, gender TEXT NOT NULL CHECK(gender IN ('male','female','other')),
    age INTEGER NOT NULL CHECK(age BETWEEN 18 AND 70), region TEXT NOT NULL DEFAULT '', hobbies TEXT NOT NULL DEFAULT '[]',
    language TEXT NOT NULL DEFAULT 'id', created_at INTEGER NOT NULL, last_active INTEGER NOT NULL,
    activity_score INTEGER NOT NULL DEFAULT 0, personal_enabled INTEGER NOT NULL DEFAULT 1,
    personal_token TEXT UNIQUE, personal_regens INTEGER NOT NULL DEFAULT 0, photo_file_id TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS activity_days (user_id INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY(user_id,day))`,
  `CREATE TABLE IF NOT EXISTS preferences (user_id INTEGER PRIMARY KEY, target_gender TEXT NOT NULL DEFAULT 'any', min_age INTEGER NOT NULL DEFAULT 18, max_age INTEGER NOT NULL DEFAULT 70, same_hobby INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS queue (user_id INTEGER PRIMARY KEY, queued_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS queue_time ON queue(queued_at)`,
  `CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_a INTEGER NOT NULL, user_b INTEGER NOT NULL, kind TEXT NOT NULL, thread_id INTEGER, created_at INTEGER NOT NULL, ended_at INTEGER, CHECK(user_a<>user_b))`,
  `CREATE TABLE IF NOT EXISTS active_members (user_id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS bans (user_id INTEGER PRIMARY KEY, admin_id INTEGER NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS blocks (blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(blocker_id,blocked_id))`,
  `CREATE TABLE IF NOT EXISTS threads (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, sender_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'inbox', removed INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, UNIQUE(owner_id,sender_id))`,
  `CREATE INDEX IF NOT EXISTS threads_owner ON threads(owner_id,removed,updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, owner_id INTEGER NOT NULL, sender_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS requests_expiry ON requests(status,expires_at)`,
  `CREATE TABLE IF NOT EXISTS states (user_id INTEGER PRIMARY KEY, step TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS rates (bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, until_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, reported_id INTEGER NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL, evidence_file_id TEXT NOT NULL, evidence_kind TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, user_id INTEGER, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS security_time ON security_events(created_at)`,
  `CREATE TABLE IF NOT EXISTS quizzes (id INTEGER PRIMARY KEY AUTOINCREMENT, mode TEXT NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL, correct_index INTEGER, active INTEGER NOT NULL DEFAULT 1, created_by INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS quiz_answers (quiz_id INTEGER NOT NULL, user_id INTEGER NOT NULL, option_index INTEGER, is_correct INTEGER, PRIMARY KEY(quiz_id,user_id))`,
  `CREATE TABLE IF NOT EXISTS polls (poll_id TEXT PRIMARY KEY, quiz_id INTEGER NOT NULL, user_id INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS updates (update_id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS updates_time ON updates(created_at)`,
  `CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, method TEXT NOT NULL, payload TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', attempts INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS outbox_due ON outbox(due_at,id)`
];
