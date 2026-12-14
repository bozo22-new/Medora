CREATE TABLE pharmacist_reviews (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('REVIEWED','CLARIFICATION_REQUIRED','UNABLE_TO_VERIFY')),
  reason TEXT,
  supporting_reference_id TEXT,
  created_at TEXT NOT NULL,
  synthetic INTEGER NOT NULL DEFAULT 1 CHECK (synthetic=1),
  UNIQUE(prescription_id, version_id),
  FOREIGN KEY(version_id,prescription_id) REFERENCES prescription_versions(id,prescription_id) ON DELETE RESTRICT,
  CHECK (outcome='REVIEWED' OR length(trim(reason))>0)
);
CREATE INDEX pharmacist_reviews_by_prescription ON pharmacist_reviews(prescription_id,created_at,id);
CREATE TRIGGER pharmacist_reviews_no_update BEFORE UPDATE ON pharmacist_reviews BEGIN SELECT RAISE(ABORT,'pharmacist reviews are immutable'); END;
CREATE TRIGGER pharmacist_reviews_no_delete BEFORE DELETE ON pharmacist_reviews BEGIN SELECT RAISE(ABORT,'pharmacist reviews are immutable'); END;
DROP TRIGGER audit_events_no_update;
DROP TRIGGER audit_events_no_delete;
ALTER TABLE audit_events RENAME TO audit_events_previous;
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY, prescription_id TEXT NOT NULL, version_id TEXT,
  actor_id TEXT NOT NULL, actor_type TEXT NOT NULL CHECK(actor_type IN ('SYSTEM','PRESCRIBER','PHARMACIST')),
  event_type TEXT NOT NULL CHECK(event_type IN ('PRESCRIPTION_CREATED','PROCESSING_STARTED','PROCESSING_SUCCEEDED','PROCESSING_FAILED','PROCESSING_RETRIED','INTERRUPTED_ATTEMPT_RECOVERED','PRESCRIBER_CLARIFICATION_RECORDED','PHARMACIST_REVIEW_RECORDED')),
  created_at TEXT NOT NULL, reason TEXT NOT NULL, details_json TEXT NOT NULL,
  FOREIGN KEY(prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
  FOREIGN KEY(version_id,prescription_id) REFERENCES prescription_versions(id,prescription_id) DEFERRABLE INITIALLY DEFERRED
);
INSERT INTO audit_events SELECT * FROM audit_events_previous;
DROP TABLE audit_events_previous;
CREATE INDEX audit_events_by_prescription ON audit_events(prescription_id,created_at,id);
CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'audit events are append-only'); END;
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT,'audit events are append-only'); END;
