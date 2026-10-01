-- Additive plugin-only schema. Apply as the database owner before release.
-- Rollback: revoke the plugin role, then drop this schema after exporting it.
CREATE SCHEMA IF NOT EXISTS verifycarrier_plugin;
CREATE TABLE IF NOT EXISTS verifycarrier_plugin.subjects (
  subject_hash text PRIMARY KEY CHECK (subject_hash ~ '^[a-f0-9]{64}$'),
  last_success_at timestamptz,
  carrier_hash text,
  public_result jsonb,
  reservation_id uuid,
  reserved_at timestamptz,
  request_window timestamptz,
  requests integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
  CHECK ((reservation_id IS NULL) = (reserved_at IS NULL)),
  CHECK ((last_success_at IS NULL) = (public_result IS NULL))
);
CREATE TABLE IF NOT EXISTS verifycarrier_plugin.monthly_budget (
  period date PRIMARY KEY,
  calls integer NOT NULL DEFAULT 0 CHECK (calls BETWEEN 0 AND 10000),
  burst_window timestamptz,
  burst_calls integer NOT NULL DEFAULT 0 CHECK (burst_calls >= 0),
  alerted_percent integer NOT NULL DEFAULT 0 CHECK (alerted_percent IN (0,50,80,95))
);
