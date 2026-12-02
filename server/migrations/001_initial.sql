CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'support_worker', 'safeguarding_lead')),
  worker_id TEXT UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users(lower(email));

CREATE TABLE IF NOT EXISTS yearly_counters (
  kind TEXT NOT NULL CHECK (kind IN ('case', 'certificate')),
  year INTEGER NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  PRIMARY KEY (kind, year)
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
INSERT INTO app_settings(key, value) VALUES ('retention_years', '6'), ('privacy_notice_version', '"1.0"')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS cases (
  id BIGSERIAL PRIMARY KEY,
  case_id TEXT NOT NULL UNIQUE,
  worker_id BIGINT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'referred', 'closed', 'paused', 'paper_reserved')),
  source TEXT NOT NULL DEFAULT 'online' CHECK (source IN ('online', 'paper')),
  form_data_enc TEXT NOT NULL,
  safeguarding_reference TEXT,
  alerted_who TEXT,
  alerted_when DATE,
  created_by BIGINT REFERENCES users(id),
  recorded_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at DATE,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS cases_worker_status_idx ON cases(worker_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS cases_case_id_idx ON cases(case_id);

CREATE TABLE IF NOT EXISTS support_logs (
  id BIGSERIAL PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(id),
  payload_enc TEXT NOT NULL,
  contact_date DATE NOT NULL,
  created_by BIGINT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_logs_case_date_idx ON support_logs(case_id, contact_date);

CREATE TABLE IF NOT EXISTS outcomes (
  id BIGSERIAL PRIMARY KEY,
  case_id BIGINT NOT NULL UNIQUE REFERENCES cases(id),
  payload_enc TEXT NOT NULL,
  review_date DATE,
  completed_by BIGINT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS safeguarding_records (
  id BIGSERIAL PRIMARY KEY,
  case_id BIGINT NOT NULL UNIQUE REFERENCES cases(id),
  payload_enc TEXT NOT NULL,
  updated_by BIGINT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS case_files (
  id BIGSERIAL PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(id),
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS certificates (
  id BIGSERIAL PRIMARY KEY,
  certificate_id TEXT NOT NULL UNIQUE,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('client', 'worker')),
  case_id BIGINT REFERENCES cases(id),
  worker_user_id BIGINT REFERENCES users(id),
  details_enc TEXT NOT NULL,
  issued_by BIGINT REFERENCES users(id),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_by BIGINT REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  case_id BIGINT REFERENCES cases(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}',
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_case_time_idx ON audit_log(case_id, occurred_at DESC);
