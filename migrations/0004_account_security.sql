-- Account email management: recovery address, verification state, and
-- short-lived requests that prove control of both the old and new address
-- before either email is changed.

ALTER TABLE users ADD COLUMN recovery_email TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
ALTER TABLE users ADD COLUMN recovery_email_verified_at INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_recovery_email
  ON users(recovery_email) WHERE recovery_email <> '';

CREATE TABLE IF NOT EXISTS email_change_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email_type TEXT NOT NULL CHECK (email_type IN ('primary', 'recovery')),
  action TEXT NOT NULL CHECK (action IN ('change', 'verify')),
  previous_email TEXT NOT NULL DEFAULT '',
  new_email TEXT NOT NULL DEFAULT '',
  previous_code_hash TEXT,
  new_code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_change_user
  ON email_change_requests(user_id, email_type, created_at DESC);
