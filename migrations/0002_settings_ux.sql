-- Metadata surfaced in Settings → Security and stricter recovery-code generations.
ALTER TABLE webauthn_credentials ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE webauthn_credentials ADD COLUMN registered_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE recovery_codes ADD COLUMN generation TEXT NOT NULL DEFAULT '';
ALTER TABLE recovery_codes ADD COLUMN created_ip TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_recovery_generation ON recovery_codes(user_id, generation);
