CREATE TABLE dispensing_verifications (
 id TEXT PRIMARY KEY, prescription_id TEXT NOT NULL, version_id TEXT NOT NULL, review_id TEXT NOT NULL,
 actor_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('MATCH','MISMATCH','UNABLE_TO_VERIFY')),
 product_json TEXT NOT NULL, reason TEXT, supporting_reference_id TEXT, created_at TEXT NOT NULL,
 synthetic INTEGER NOT NULL DEFAULT 1 CHECK(synthetic=1), UNIQUE(prescription_id,version_id),
 FOREIGN KEY(version_id,prescription_id) REFERENCES prescription_versions(id,prescription_id) ON DELETE RESTRICT,
 FOREIGN KEY(review_id) REFERENCES pharmacist_reviews(id) ON DELETE RESTRICT,
 CHECK(outcome='MATCH' OR length(trim(reason))>0)
);
CREATE INDEX dispensing_verifications_by_prescription ON dispensing_verifications(prescription_id,created_at,id);
CREATE TRIGGER dispensing_verifications_no_update BEFORE UPDATE ON dispensing_verifications BEGIN SELECT RAISE(ABORT,'dispensing verifications are immutable'); END;
CREATE TRIGGER dispensing_verifications_no_delete BEFORE DELETE ON dispensing_verifications BEGIN SELECT RAISE(ABORT,'dispensing verifications are immutable'); END;
DROP TRIGGER audit_events_no_update; DROP TRIGGER audit_events_no_delete;
ALTER TABLE audit_events RENAME TO audit_events_previous;
CREATE TABLE audit_events (
 id TEXT PRIMARY KEY,prescription_id TEXT NOT NULL,version_id TEXT,actor_id TEXT NOT NULL,
 actor_type TEXT NOT NULL CHECK(actor_type IN ('SYSTEM','PRESCRIBER','PHARMACIST')),
 event_type TEXT NOT NULL CHECK(event_type IN ('PRESCRIPTION_CREATED','PROCESSING_STARTED','PROCESSING_SUCCEEDED','PROCESSING_FAILED','PROCESSING_RETRIED','INTERRUPTED_ATTEMPT_RECOVERED','PRESCRIBER_CLARIFICATION_RECORDED','PHARMACIST_REVIEW_RECORDED','DISPENSING_VERIFICATION_RECORDED')),
 created_at TEXT NOT NULL,reason TEXT NOT NULL,details_json TEXT NOT NULL,
 FOREIGN KEY(prescription_id) REFERENCES prescriptions(id) ON DELETE RESTRICT,
 FOREIGN KEY(version_id,prescription_id) REFERENCES prescription_versions(id,prescription_id) DEFERRABLE INITIALLY DEFERRED);
INSERT INTO audit_events SELECT * FROM audit_events_previous; DROP TABLE audit_events_previous;
CREATE INDEX audit_events_by_prescription ON audit_events(prescription_id,created_at,id);
CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'audit events are append-only'); END;
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT,'audit events are append-only'); END;
