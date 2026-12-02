-- Simple CRMS: each record is a CR ID, a name, one completed form and any number of certificates.
-- Removes the full case-management tables. The full version of the code is on git branch "main".

DROP TABLE IF EXISTS audit_log, certificates, case_files, safeguarding_records, outcomes, support_logs,
  cases, yearly_counters, app_settings CASCADE;

-- Two roles only. Former support workers and safeguarding leads become staff.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE users SET role = 'staff' WHERE role <> 'admin';
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'staff'));
ALTER TABLE users DROP COLUMN IF EXISTS name, DROP COLUMN IF EXISTS worker_id, DROP COLUMN IF EXISTS updated_at;

CREATE TABLE records (
  id BIGSERIAL PRIMARY KEY,
  cr_id TEXT NOT NULL UNIQUE CHECK (cr_id ~ '^CR-[0-9]{4}-[0-9]{3,}$'),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE files (
  id BIGSERIAL PRIMARY KEY,
  record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('form', 'certificate')),
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  size INTEGER NOT NULL,
  uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- At most one form per record.
CREATE UNIQUE INDEX files_one_form_per_record ON files(record_id) WHERE type = 'form';
CREATE INDEX files_record_idx ON files(record_id);
