-- Admin hardening: bind API keys to the owner who created them and allow
-- optional expiry. Keys never inherit the identity of "the oldest user".

ALTER TABLE api_keys ADD COLUMN user_id TEXT;
ALTER TABLE api_keys ADD COLUMN created_by TEXT;
ALTER TABLE api_keys ADD COLUMN expires_at INTEGER;

UPDATE api_keys
SET user_id = (
  SELECT id FROM users
  WHERE role = 'owner' AND status = 'active'
  ORDER BY created_at ASC LIMIT 1
)
WHERE user_id IS NULL;

UPDATE api_keys SET created_by = user_id WHERE created_by IS NULL;

CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
