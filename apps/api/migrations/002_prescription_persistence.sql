ALTER TABLE schema_migrations ADD COLUMN checksum TEXT;

ALTER TABLE prescriptions RENAME TO prescriptions_legacy;

CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN (
    'UPLOADED', 'EXTRACTING', 'NEEDS_REVIEW', 'ABSTAINED',
    'PROCESSING_FAILED', 'PENDING_APPROVAL', 'APPROVED'
  )),
  current_version_id TEXT,
  synthetic INTEGER NOT NULL DEFAULT 1 CHECK (synthetic = 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  legacy_extraction_json TEXT
);

INSERT INTO prescriptions (
  id, state, current_version_id, synthetic, created_at, updated_at,
  legacy_extraction_json
)
SELECT id, state, NULL, synthetic, created_at, created_at, extraction_json
FROM prescriptions_legacy;

DROP TABLE prescriptions_legacy;

CREATE TABLE prescription_images (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0 AND byte_length <= 8388608),
  synthetic INTEGER NOT NULL DEFAULT 1 CHECK (synthetic = 1),
  created_at TEXT NOT NULL,
  UNIQUE (id, prescription_id),
  FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT
);

CREATE TABLE prescription_versions (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  parent_version_id TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('AI_EXTRACTION', 'PROFESSIONAL_REVISION')),
  pipeline_snapshot_json TEXT NOT NULL,
  provider_metadata_json TEXT NOT NULL,
  engine_metadata_json TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  creator_type TEXT NOT NULL CHECK (creator_type IN ('SYSTEM', 'PRESCRIBER', 'PHARMACIST')),
  created_at TEXT NOT NULL,
  synthetic INTEGER NOT NULL DEFAULT 1 CHECK (synthetic = 1),
  UNIQUE (prescription_id, version_number),
  UNIQUE (id, prescription_id),
  FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
  FOREIGN KEY (parent_version_id, prescription_id)
    REFERENCES prescription_versions(id, prescription_id)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE processing_attempts (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  error_code TEXT,
  provider_metadata_json TEXT NOT NULL,
  UNIQUE (prescription_id, attempt_number),
  FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
  CHECK (
    (outcome = 'RUNNING' AND completed_at IS NULL) OR
    (outcome IN ('SUCCEEDED', 'FAILED') AND completed_at IS NOT NULL)
  )
);

CREATE TRIGGER prescriptions_current_version_reference_insert
BEFORE INSERT ON prescriptions
WHEN NEW.current_version_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM prescription_versions
  WHERE id=NEW.current_version_id AND prescription_id=NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'current version must belong to prescription');
END;

CREATE TRIGGER prescriptions_current_version_reference
BEFORE UPDATE OF current_version_id ON prescriptions
WHEN NEW.current_version_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM prescription_versions
  WHERE id=NEW.current_version_id AND prescription_id=NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'current version must belong to prescription');
END;

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  version_id TEXT,
  actor_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('SYSTEM', 'PRESCRIBER', 'PHARMACIST')),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'PRESCRIPTION_CREATED', 'PROCESSING_STARTED', 'PROCESSING_SUCCEEDED',
    'PROCESSING_FAILED', 'PROCESSING_RETRIED', 'INTERRUPTED_ATTEMPT_RECOVERED'
  )),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  details_json TEXT NOT NULL,
  FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
  FOREIGN KEY (version_id, prescription_id)
    REFERENCES prescription_versions(id, prescription_id)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX audit_events_by_prescription
  ON audit_events(prescription_id, created_at, id);
CREATE INDEX processing_attempts_by_prescription
  ON processing_attempts(prescription_id, attempt_number);

CREATE TRIGGER prescription_versions_no_update
BEFORE UPDATE ON prescription_versions
BEGIN
  SELECT RAISE(ABORT, 'prescription versions are immutable');
END;

CREATE TRIGGER prescription_versions_no_delete
BEFORE DELETE ON prescription_versions
BEGIN
  SELECT RAISE(ABORT, 'prescription versions are immutable');
END;

CREATE TRIGGER audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit events are append-only');
END;

CREATE TRIGGER audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit events are append-only');
END;
