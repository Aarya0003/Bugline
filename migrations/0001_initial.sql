-- TraceMind initial schema (Cloudflare D1 / SQLite)
-- Timestamps are INTEGER milliseconds since the Unix epoch.

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('gateway','service','database','cache')),
  team TEXT NOT NULL,
  tier INTEGER NOT NULL DEFAULT 2,
  description TEXT NOT NULL DEFAULT '',
  runtime TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS service_dependencies (
  source TEXT NOT NULL REFERENCES services(id),
  target TEXT NOT NULL REFERENCES services(id),
  protocol TEXT NOT NULL,
  PRIMARY KEY (source, target)
);

-- One row per simulated replay. ground_truth_json is used ONLY for evaluation, never by the engine.
CREATE TABLE IF NOT EXISTS simulation_runs (
  id TEXT PRIMARY KEY,
  scenario TEXT NOT NULL,
  seed INTEGER NOT NULL,
  anchor_ts INTEGER NOT NULL,
  ground_truth_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low')),
  status TEXT NOT NULL CHECK (status IN ('open','investigating','identified','mitigated','resolved')),
  affected_services_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER NOT NULL,
  detected_at INTEGER NOT NULL,
  resolved_at INTEGER,
  run_id TEXT REFERENCES simulation_runs(id) ON DELETE SET NULL,
  scenario TEXT,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  detection_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
CREATE INDEX IF NOT EXISTS idx_incidents_severity ON incidents(severity);
CREATE INDEX IF NOT EXISTS idx_incidents_detected ON incidents(detected_at);

CREATE TABLE IF NOT EXISTS incident_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  data_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_incident ON incident_events(incident_id, ts);

CREATE TABLE IF NOT EXISTS logs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  service TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  trace_id TEXT,
  attrs_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_logs_run_ts ON logs(run_id, ts);
CREATE INDEX IF NOT EXISTS idx_logs_service ON logs(service, ts);

CREATE TABLE IF NOT EXISTS metric_series (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  service TEXT NOT NULL,
  metric TEXT NOT NULL,
  unit TEXT NOT NULL,
  start_ts INTEGER NOT NULL,
  step_ms INTEGER NOT NULL,
  points_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metrics_run ON metric_series(run_id, service);

CREATE TABLE IF NOT EXISTS spans (
  span_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  parent_id TEXT,
  run_id TEXT NOT NULL,
  service TEXT NOT NULL,
  operation TEXT NOT NULL,
  start_ts INTEGER NOT NULL,
  duration_ms REAL NOT NULL,
  status TEXT NOT NULL,
  attrs_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_spans_trace ON spans(trace_id);
CREATE INDEX IF NOT EXISTS idx_spans_run ON spans(run_id, start_ts);

CREATE TABLE IF NOT EXISTS deployments (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  service TEXT NOT NULL,
  version TEXT NOT NULL,
  previous_version TEXT NOT NULL,
  ts INTEGER NOT NULL,
  author TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  commit_message TEXT NOT NULL,
  change_type TEXT NOT NULL,
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deployments_run ON deployments(run_id, ts);

CREATE TABLE IF NOT EXISTS investigations (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  engine TEXT NOT NULL,
  model TEXT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  top_hypothesis TEXT,
  top_service TEXT,
  top_confidence REAL,
  matched_ground_truth INTEGER,
  report_json TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_investigations_incident ON investigations(incident_id, started_at);

CREATE TABLE IF NOT EXISTS remediation_actions (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  investigation_id TEXT,
  hypothesis_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  service TEXT NOT NULL,
  risk TEXT NOT NULL,
  command_preview TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed','approved','executed','rejected')),
  approved_by TEXT,
  approved_at INTEGER,
  executed_at INTEGER,
  result TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_remediation_incident ON remediation_actions(incident_id);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
