CREATE TABLE clarification_records (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  base_version_id TEXT NOT NULL,
  resulting_version_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type = 'PRESCRIBER'),
  operation_type TEXT NOT NULL CHECK (
    operation_type IN ('EXTRACTION_CORRECTION', 'MISSING_OR_AMBIGUOUS')
  ),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  changes_json TEXT NOT NULL,
  evidence_type TEXT NOT NULL CHECK (
    evidence_type IN ('PRESCRIBER_CONFIRMATION', 'PRESCRIPTION_IMAGE', 'SUPPORTING_DOCUMENT')
  ),
  supporting_reference_id TEXT,
  safety_outcome TEXT NOT NULL CHECK (
    safety_outcome IN ('READY_FOR_REVIEW', 'NEEDS_REVIEW', 'ABSTAINED')
  ),
  created_at TEXT NOT NULL,
  synthetic INTEGER NOT NULL DEFAULT 1 CHECK (synthetic = 1),
  FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
  FOREIGN KEY (base_version_id, prescription_id)
    REFERENCES prescription_versions(id, prescription_id) ON DELETE RESTRICT,
  FOREIGN KEY (resulting_version_id, prescription_id)
    REFERENCES prescription_versions(id, prescription_id) ON DELETE RESTRICT
);

CREATE INDEX clarification_records_by_prescription
  ON clarification_records(prescription_id, created_at, id);

CREATE TRIGGER clarification_records_no_update
BEFORE UPDATE ON clarification_records
BEGIN
  SELECT RAISE(ABORT, 'clarification records are immutable');
END;

CREATE TRIGGER clarification_records_no_delete
BEFORE DELETE ON clarification_records
BEGIN
  SELECT RAISE(ABORT, 'clarification records are immutable');
END;

DROP TRIGGER audit_events_no_update;
DROP TRIGGER audit_events_no_delete;
ALTER TABLE audit_events RENAME TO audit_events_legacy;

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  version_id TEXT,
  actor_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('SYSTEM', 'PRESCRIBER', 'PHARMACIST')),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'PRESCRIPTION_CREATED', 'PROCESSING_STARTED', 'PROCESSING_SUCCEEDED',
    'PROCESSING_FAILED', 'PROCESSING_RETRIED', 'INTERRUPTED_ATTEMPT_RECOVERED',
    'PRESCRIBER_CLARIFICATION_RECORDED'
  )),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  details_json TEXT NOT NULL,
  FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
  FOREIGN KEY (version_id, prescription_id)
    REFERENCES prescription_versions(id, prescription_id)
    DEFERRABLE INITIALLY DEFERRED
);

INSERT INTO audit_events (
  id, prescription_id, version_id, actor_id, actor_type,
  event_type, created_at, reason, details_json
)
SELECT id, prescription_id, version_id, actor_id, actor_type,
  event_type, created_at, reason, details_json
FROM audit_events_legacy;

DROP TABLE audit_events_legacy;

CREATE INDEX audit_events_by_prescription
  ON audit_events(prescription_id, created_at, id);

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
