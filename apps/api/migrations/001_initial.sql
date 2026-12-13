CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS prescriptions (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('UPLOADED','EXTRACTING','NEEDS_REVIEW','ABSTAINED','PENDING_APPROVAL','APPROVED')),
  created_at TEXT NOT NULL,
  extraction_json TEXT,
  synthetic INTEGER NOT NULL DEFAULT 1 CHECK (synthetic IN (0, 1))
);

INSERT OR IGNORE INTO schema_migrations(version) VALUES (1);
