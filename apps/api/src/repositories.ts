import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  ClarificationRecordSchema,
  type ClarificationRecord,
  PipelineResponseSchema,
  type PipelineResponse,
  type PrescriptionDetail,
  type PrescriptionImageAsset,
  type PrescriptionVersion,
  type ProcessingAttempt,
  type ProcessingState,
  PharmacistReviewRecordSchema,
  DispensingVerificationRecordSchema,
} from "@medora/contracts";

export const SYSTEM_ACTOR_ID = "MEDORA_SYSTEM";

export class PrescriptionConflictError extends Error {
  constructor(message = "The prescription changed during this operation.") {
    super(message);
    this.name = "PrescriptionConflictError";
  }
}

export function withImmediateTransaction<T>(
  db: DatabaseSync,
  operation: () => T,
): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = operation();
    db.exec("COMMIT;");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Keep the error that caused the transaction to fail.
    }
    throw error;
  }
}

export interface StoredImageMetadata {
  id: string;
  prescriptionId: string;
  storageKey: string;
  sha256: string;
  mimeType: "image/png" | "image/jpeg";
  byteLength: number;
  createdAt: string;
}

interface PrescriptionRow {
  id: string;
  state: ProcessingState;
  current_version_id: string | null;
  synthetic: 1;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  id: string;
  prescription_id: string;
  version_number: number;
  parent_version_id: string | null;
  origin: "AI_EXTRACTION" | "PROFESSIONAL_REVISION";
  pipeline_snapshot_json: string;
  provider_metadata_json: string;
  engine_metadata_json: string;
  creator_id: string;
  creator_type: "SYSTEM" | "PRESCRIBER" | "PHARMACIST";
  created_at: string;
}

interface AttemptRow {
  id: string;
  prescription_id: string;
  attempt_number: number;
  started_at: string;
  completed_at: string | null;
  outcome: "RUNNING" | "SUCCEEDED" | "FAILED";
  error_code: string | null;
}

function changes(result: { changes: number | bigint }) {
  return Number(result.changes);
}

function mapVersion(row: VersionRow): PrescriptionVersion {
  const snapshot = PipelineResponseSchema.parse(
    JSON.parse(row.pipeline_snapshot_json) as unknown,
  );
  return {
    id: row.id,
    prescriptionId: row.prescription_id,
    versionNumber: row.version_number,
    parentVersionId: row.parent_version_id,
    origin: row.origin,
    snapshot,
    providerMetadata: JSON.parse(row.provider_metadata_json) as Record<
      string,
      unknown
    >,
    engineMetadata: JSON.parse(row.engine_metadata_json) as Record<
      string,
      unknown
    >,
    creatorId: row.creator_id,
    creatorType: row.creator_type,
    createdAt: row.created_at,
  };
}

function mapImage(row: {
  id: string;
  mime_type: "image/png" | "image/jpeg";
  byte_length: number;
  created_at: string;
}): PrescriptionImageAsset {
  return {
    id: row.id,
    mimeType: row.mime_type,
    byteLength: row.byte_length,
    createdAt: row.created_at,
  };
}

function mapAttempt(row: AttemptRow): ProcessingAttempt {
  return {
    id: row.id,
    prescriptionId: row.prescription_id,
    attemptNumber: row.attempt_number,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    outcome: row.outcome,
    errorCode: row.error_code,
  };
}

export class PrescriptionVersionRepository {
  constructor(private readonly db: DatabaseSync) {}

  insert(input: {
    id: string;
    prescriptionId: string;
    versionNumber: number;
    parentVersionId: string | null;
    snapshot: PipelineResponse;
    providerMetadata: Record<string, unknown>;
    engineMetadata: Record<string, unknown>;
    createdAt: string;
    origin?: "AI_EXTRACTION" | "PROFESSIONAL_REVISION";
    creatorId?: string;
    creatorType?: "SYSTEM" | "PRESCRIBER" | "PHARMACIST";
  }) {
    this.db
      .prepare(
        `INSERT INTO prescription_versions (
          id, prescription_id, version_number, parent_version_id, origin,
          pipeline_snapshot_json, provider_metadata_json, engine_metadata_json,
          creator_id, creator_type, created_at, synthetic
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        input.id,
        input.prescriptionId,
        input.versionNumber,
        input.parentVersionId,
        input.origin ?? "AI_EXTRACTION",
        JSON.stringify(input.snapshot),
        JSON.stringify(input.providerMetadata),
        JSON.stringify(input.engineMetadata),
        input.creatorId ?? SYSTEM_ACTOR_ID,
        input.creatorType ?? "SYSTEM",
        input.createdAt,
      );
  }

  retrieve(id: string, prescriptionId?: string) {
    const row = prescriptionId
      ? (this.db
          .prepare(
            "SELECT * FROM prescription_versions WHERE id=? AND prescription_id=?",
          )
          .get(id, prescriptionId) as VersionRow | undefined)
      : (this.db
          .prepare("SELECT * FROM prescription_versions WHERE id=?")
          .get(id) as VersionRow | undefined);
    return row ? mapVersion(row) : null;
  }

  list(prescriptionId: string) {
    const rows = this.db
      .prepare(
        "SELECT * FROM prescription_versions WHERE prescription_id=? ORDER BY version_number ASC",
      )
      .all(prescriptionId) as unknown as VersionRow[];
    return rows.map(mapVersion);
  }

  nextVersion(prescriptionId: string) {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(version_number), 0) AS current_number, (SELECT id FROM prescription_versions WHERE prescription_id=? ORDER BY version_number DESC LIMIT 1) AS parent_id FROM prescription_versions WHERE prescription_id=?",
      )
      .get(prescriptionId, prescriptionId) as {
      current_number: number;
      parent_id: string | null;
    };
    return {
      versionNumber: row.current_number + 1,
      parentVersionId: row.parent_id,
    };
  }
}

export interface AuditEventInput {
  id: string;
  prescriptionId: string;
  versionId?: string | null;
  eventType:
    | "PRESCRIPTION_CREATED"
    | "PROCESSING_STARTED"
    | "PROCESSING_SUCCEEDED"
    | "PROCESSING_FAILED"
    | "PROCESSING_RETRIED"
    | "INTERRUPTED_ATTEMPT_RECOVERED"
    | "PRESCRIBER_CLARIFICATION_RECORDED"
    | "PHARMACIST_REVIEW_RECORDED"
    | "DISPENSING_VERIFICATION_RECORDED";
  createdAt: string;
  reason: string;
  details: Record<string, unknown>;
  actor?: { id: string; type: "SYSTEM" | "PRESCRIBER" | "PHARMACIST" };
}

export class AuditEventRepository {
  constructor(private readonly db: DatabaseSync) {}

  append(event: AuditEventInput) {
    this.db
      .prepare(
        `INSERT INTO audit_events (
          id, prescription_id, version_id, actor_id, actor_type,
          event_type, created_at, reason, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.prescriptionId,
        event.versionId ?? null,
        event.actor?.id ?? SYSTEM_ACTOR_ID,
        event.actor?.type ?? "SYSTEM",
        event.eventType,
        event.createdAt,
        event.reason,
        JSON.stringify(event.details),
      );
  }

  retrieve(prescriptionId: string) {
    return this.db
      .prepare(
        `SELECT id, prescription_id AS prescriptionId, version_id AS versionId,
          actor_id AS actorId, actor_type AS actorType, event_type AS eventType,
          created_at AS createdAt, reason, details_json AS detailsJson
         FROM audit_events WHERE prescription_id=? ORDER BY created_at, id`,
      )
      .all(prescriptionId)
      .map((row) => {
        const event = row as Record<string, unknown> & { detailsJson: string };
        const { detailsJson, ...metadata } = event;
        return {
          ...metadata,
          details: JSON.parse(detailsJson) as Record<string, unknown>,
        };
      });
  }
}

interface ClarificationRow {
  id: string;
  prescription_id: string;
  base_version_id: string;
  resulting_version_id: string;
  actor_id: string;
  actor_type: "PRESCRIBER";
  operation_type: "EXTRACTION_CORRECTION" | "MISSING_OR_AMBIGUOUS";
  reason: string;
  changes_json: string;
  evidence_type:
    "PRESCRIBER_CONFIRMATION" | "PRESCRIPTION_IMAGE" | "SUPPORTING_DOCUMENT";
  supporting_reference_id: string | null;
  safety_outcome: "READY_FOR_REVIEW" | "NEEDS_REVIEW" | "ABSTAINED";
  created_at: string;
}

function mapClarification(row: ClarificationRow): ClarificationRecord {
  return ClarificationRecordSchema.parse({
    id: row.id,
    prescriptionId: row.prescription_id,
    baseVersionId: row.base_version_id,
    resultingVersionId: row.resulting_version_id,
    actorId: row.actor_id,
    actorType: row.actor_type,
    identityMode: "SIMULATED",
    operationType: row.operation_type,
    reason: row.reason,
    changes: JSON.parse(row.changes_json) as ClarificationRecord["changes"],
    evidenceType: row.evidence_type,
    supportingReferenceId: row.supporting_reference_id,
    safetyOutcome: row.safety_outcome,
    createdAt: row.created_at,
  });
}

export class ClarificationRepository {
  constructor(private readonly db: DatabaseSync) {}

  insert(record: ClarificationRecord) {
    this.db
      .prepare(
        `INSERT INTO clarification_records (
          id, prescription_id, base_version_id, resulting_version_id,
          actor_id, actor_type, operation_type, reason, changes_json,
          evidence_type, supporting_reference_id, safety_outcome, created_at, synthetic
        ) VALUES (?, ?, ?, ?, ?, 'PRESCRIBER', ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        record.id,
        record.prescriptionId,
        record.baseVersionId,
        record.resultingVersionId,
        record.actorId,
        record.operationType,
        record.reason,
        JSON.stringify(record.changes),
        record.evidenceType,
        record.supportingReferenceId,
        record.safetyOutcome,
        record.createdAt,
      );
  }

  list(prescriptionId: string) {
    const rows = this.db
      .prepare(
        "SELECT * FROM clarification_records WHERE prescription_id=? AND synthetic=1 ORDER BY created_at, id",
      )
      .all(prescriptionId) as unknown as ClarificationRow[];
    return rows.map(mapClarification);
  }
}

export class PharmacistReviewRepository {
  constructor(private readonly db: DatabaseSync) {}
  list(prescriptionId: string) {
    return (
      this.db
        .prepare(
          "SELECT * FROM pharmacist_reviews WHERE prescription_id=? ORDER BY created_at,id",
        )
        .all(prescriptionId) as Array<Record<string, unknown>>
    ).map((r) =>
      PharmacistReviewRecordSchema.parse({
        id: r.id,
        prescriptionId: r.prescription_id,
        versionId: r.version_id,
        actorId: r.actor_id,
        identityMode: "SIMULATED",
        outcome: r.outcome,
        reason: r.reason,
        supportingReferenceId: r.supporting_reference_id,
        referenceStatus: "UNVERIFIED_REFERENCE",
        createdAt: r.created_at,
      }),
    );
  }
  submit(input: {
    prescriptionId: string;
    versionId: string;
    actorId: string;
    outcome: "REVIEWED" | "CLARIFICATION_REQUIRED" | "UNABLE_TO_VERIFY";
    reason?: string;
    supportingReferenceId?: string;
    at: string;
  }) {
    return withImmediateTransaction(this.db, () => {
      const p = this.db
        .prepare(
          "SELECT state,current_version_id FROM prescriptions WHERE id=?",
        )
        .get(input.prescriptionId) as
        { state: string; current_version_id: string | null } | undefined;
      if (!p) throw new PrescriptionConflictError("Prescription not found");
      if (p.state !== "NEEDS_REVIEW")
        throw new PrescriptionConflictError(
          "Only NEEDS_REVIEW prescriptions may be reviewed.",
        );
      if (p.current_version_id !== input.versionId)
        throw new PrescriptionConflictError("Stale prescription version.");
      const id = randomUUID();
      try {
        this.db
          .prepare(
            "INSERT INTO pharmacist_reviews(id,prescription_id,version_id,actor_id,outcome,reason,supporting_reference_id,created_at,synthetic) VALUES(?,?,?,?,?,?,?,?,1)",
          )
          .run(
            id,
            input.prescriptionId,
            input.versionId,
            input.actorId,
            input.outcome,
            input.reason ?? null,
            input.supportingReferenceId ?? null,
            input.at,
          );
      } catch (error) {
        if (String(error).includes("UNIQUE"))
          throw new PrescriptionConflictError(
            "A review already exists for this version.",
          );
        throw error;
      }
      this.db
        .prepare(
          "INSERT INTO audit_events(id,prescription_id,version_id,actor_id,actor_type,event_type,created_at,reason,details_json) VALUES(?,?,?,?, 'PHARMACIST','PHARMACIST_REVIEW_RECORDED',?,?,?)",
        )
        .run(
          randomUUID(),
          input.prescriptionId,
          input.versionId,
          input.actorId,
          input.at,
          "Simulated pharmacist review recorded.",
          JSON.stringify({
            reviewId: id,
            outcome: input.outcome,
            referenceStatus: "UNVERIFIED_REFERENCE",
          }),
        );
      return this.list(input.prescriptionId).find((x) => x.id === id)!;
    });
  }
}

export class DispensingVerificationRepository {
  constructor(private readonly db: DatabaseSync) {}
  list(prescriptionId: string) {
    return (
      this.db
        .prepare(
          "SELECT * FROM dispensing_verifications WHERE prescription_id=? ORDER BY created_at,id",
        )
        .all(prescriptionId) as Array<Record<string, unknown>>
    ).map((r) =>
      DispensingVerificationRecordSchema.parse({
        id: r.id,
        prescriptionId: r.prescription_id,
        versionId: r.version_id,
        actorId: r.actor_id,
        identityMode: "SIMULATED",
        outcome: r.outcome,
        product: JSON.parse(String(r.product_json)),
        reason: r.reason,
        supportingReferenceId: r.supporting_reference_id,
        referenceStatus: "UNVERIFIED_REFERENCE",
        createdAt: r.created_at,
      }),
    );
  }
  submit(input: {
    prescriptionId: string;
    versionId: string;
    actorId: string;
    outcome: "MATCH" | "MISMATCH" | "UNABLE_TO_VERIFY";
    product: {
      medicineName: string;
      manufacturer: string;
      strength: string;
      dosageForm: string;
      quantity: string;
    };
    reason?: string;
    supportingReferenceId?: string;
    at: string;
  }) {
    return withImmediateTransaction(this.db, () => {
      const p = this.db
        .prepare(
          "SELECT state,current_version_id FROM prescriptions WHERE id=?",
        )
        .get(input.prescriptionId) as
        { state: string; current_version_id: string | null } | undefined;
      if (
        !p ||
        p.state !== "NEEDS_REVIEW" ||
        p.current_version_id !== input.versionId
      )
        throw new PrescriptionConflictError(
          "Prescription state or version is stale.",
        );
      const review = this.db
        .prepare(
          "SELECT id,outcome FROM pharmacist_reviews WHERE prescription_id=? AND version_id=?",
        )
        .get(input.prescriptionId, input.versionId) as
        { id: string; outcome: string } | undefined;
      if (!review || review.outcome !== "REVIEWED")
        throw new PrescriptionConflictError(
          "A completed REVIEWED action for this version is required.",
        );
      const id = randomUUID();
      try {
        this.db
          .prepare(
            "INSERT INTO dispensing_verifications(id,prescription_id,version_id,review_id,actor_id,outcome,product_json,reason,supporting_reference_id,created_at,synthetic) VALUES(?,?,?,?,?,?,?,?,?,?,1)",
          )
          .run(
            id,
            input.prescriptionId,
            input.versionId,
            review.id,
            input.actorId,
            input.outcome,
            JSON.stringify(input.product),
            input.reason ?? null,
            input.supportingReferenceId ?? null,
            input.at,
          );
      } catch (e) {
        if (String(e).includes("UNIQUE"))
          throw new PrescriptionConflictError(
            "Dispensing verification already exists for this version.",
          );
        throw e;
      }
      this.db
        .prepare(
          "INSERT INTO audit_events(id,prescription_id,version_id,actor_id,actor_type,event_type,created_at,reason,details_json) VALUES(?,?,?,?, 'PHARMACIST','DISPENSING_VERIFICATION_RECORDED',?,?,?)",
        )
        .run(
          randomUUID(),
          input.prescriptionId,
          input.versionId,
          input.actorId,
          input.at,
          "Simulated dispensing verification recorded.",
          JSON.stringify({
            verificationId: id,
            outcome: input.outcome,
            escalated: input.outcome === "MISMATCH",
          }),
        );
      return this.list(input.prescriptionId).find((v) => v.id === id)!;
    });
  }
}

export class PrescriptionRepository {
  readonly versions: PrescriptionVersionRepository;
  readonly auditEvents: AuditEventRepository;
  readonly clarifications: ClarificationRepository;
  readonly pharmacistReviews: PharmacistReviewRepository;
  readonly dispensingVerifications: DispensingVerificationRepository;

  constructor(private readonly db: DatabaseSync) {
    this.versions = new PrescriptionVersionRepository(db);
    this.auditEvents = new AuditEventRepository(db);
    this.clarifications = new ClarificationRepository(db);
    this.pharmacistReviews = new PharmacistReviewRepository(db);
    this.dispensingVerifications = new DispensingVerificationRepository(db);
  }

  createForProcessing(input: {
    id: string;
    image: StoredImageMetadata;
    attemptId: string;
    at: string;
    providerMetadata: Record<string, unknown>;
  }) {
    return withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO prescriptions (
            id, state, current_version_id, synthetic, created_at, updated_at
          ) VALUES (?, 'UPLOADED', NULL, 1, ?, ?)`,
        )
        .run(input.id, input.at, input.at);
      this.insertImage(input.image);
      const attemptNumber = this.insertAttempt({
        id: input.attemptId,
        prescriptionId: input.id,
        startedAt: input.at,
        providerMetadata: input.providerMetadata,
      });
      this.setExtracting(input.id, input.at);
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.id,
        eventType: "PRESCRIPTION_CREATED",
        createdAt: input.at,
        reason: "Synthetic fixture accepted for processing.",
        details: {
          state: "UPLOADED",
          synthetic: true,
          imageId: input.image.id,
        },
      });
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.id,
        eventType: "PROCESSING_STARTED",
        createdAt: input.at,
        reason: "Synthetic extraction attempt started.",
        details: { attemptId: input.attemptId, attemptNumber },
      });
      return { attemptNumber, expectedCurrentVersionId: null };
    });
  }

  startRetry(input: {
    prescriptionId: string;
    expectedVersionNumber: number;
    attemptId: string;
    at: string;
    providerMetadata: Record<string, unknown>;
  }) {
    return withImmediateTransaction(this.db, () => {
      const row = this.getRow(input.prescriptionId);
      if (!row || row.state !== "PROCESSING_FAILED") {
        throw new PrescriptionConflictError(
          "Only a technically failed prescription can be retried.",
        );
      }
      const currentVersion = row.current_version_id
        ? this.versions.retrieve(row.current_version_id, input.prescriptionId)
        : null;
      const actualVersionNumber = currentVersion?.versionNumber ?? 0;
      if (actualVersionNumber !== input.expectedVersionNumber) {
        throw new PrescriptionConflictError(
          "The prescription version changed before retry.",
        );
      }
      const attemptNumber = this.insertAttempt({
        id: input.attemptId,
        prescriptionId: input.prescriptionId,
        startedAt: input.at,
        providerMetadata: input.providerMetadata,
      });
      const updated = changes(
        this.db
          .prepare(
            `UPDATE prescriptions SET state='EXTRACTING', updated_at=?
             WHERE id=? AND state='PROCESSING_FAILED' AND current_version_id IS ?`,
          )
          .run(input.at, input.prescriptionId, row.current_version_id),
      );
      if (updated !== 1) throw new PrescriptionConflictError();
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.prescriptionId,
        eventType: "PROCESSING_RETRIED",
        createdAt: input.at,
        reason: "Explicit synthetic processing retry requested.",
        details: {
          attemptId: input.attemptId,
          attemptNumber,
          expectedVersionNumber: input.expectedVersionNumber,
        },
      });
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.prescriptionId,
        eventType: "PROCESSING_STARTED",
        createdAt: input.at,
        reason: "Synthetic retry attempt started.",
        details: { attemptId: input.attemptId, attemptNumber },
      });
      return {
        attemptNumber,
        expectedCurrentVersionId: row.current_version_id,
      };
    });
  }

  completeAttempt(input: {
    prescriptionId: string;
    attemptId: string;
    expectedCurrentVersionId: string | null;
    versionId: string;
    snapshot: PipelineResponse;
    providerMetadata: Record<string, unknown>;
    engineMetadata: Record<string, unknown>;
    at: string;
  }) {
    return withImmediateTransaction(this.db, () => {
      const row = this.getRow(input.prescriptionId);
      if (
        !row ||
        row.state !== "EXTRACTING" ||
        row.current_version_id !== input.expectedCurrentVersionId
      ) {
        throw new PrescriptionConflictError();
      }
      const { versionNumber, parentVersionId } = this.versions.nextVersion(
        input.prescriptionId,
      );
      this.versions.insert({
        id: input.versionId,
        prescriptionId: input.prescriptionId,
        versionNumber,
        parentVersionId,
        snapshot: input.snapshot,
        providerMetadata: input.providerMetadata,
        engineMetadata: input.engineMetadata,
        createdAt: input.at,
      });
      const nextState: ProcessingState =
        input.snapshot.validation.overallStatus === "ABSTAINED"
          ? "ABSTAINED"
          : "NEEDS_REVIEW";
      const updated = changes(
        this.db
          .prepare(
            `UPDATE prescriptions SET current_version_id=?, state=?, updated_at=?
             WHERE id=? AND state='EXTRACTING' AND current_version_id IS ?`,
          )
          .run(
            input.versionId,
            nextState,
            input.at,
            input.prescriptionId,
            input.expectedCurrentVersionId,
          ),
      );
      if (updated !== 1) throw new PrescriptionConflictError();
      const finished = changes(
        this.db
          .prepare(
            `UPDATE processing_attempts SET completed_at=?, outcome='SUCCEEDED', error_code=NULL
             WHERE id=? AND prescription_id=? AND outcome='RUNNING'`,
          )
          .run(input.at, input.attemptId, input.prescriptionId),
      );
      if (finished !== 1) throw new PrescriptionConflictError();
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.prescriptionId,
        versionId: input.versionId,
        eventType: "PROCESSING_SUCCEEDED",
        createdAt: input.at,
        reason: "Synthetic pipeline response validated and persisted.",
        details: {
          versionId: input.versionId,
          versionNumber,
          state: nextState,
          safetyOutcome: input.snapshot.validation.overallStatus,
        },
      });
      const version = this.versions.retrieve(
        input.versionId,
        input.prescriptionId,
      );
      if (!version) throw new Error("Persisted version could not be retrieved");
      return { version, state: nextState };
    });
  }

  completeClarification(input: {
    prescriptionId: string;
    expectedVersionId: string;
    versionId: string;
    snapshot: PipelineResponse;
    clarification: ClarificationRecord;
    providerMetadata: Record<string, unknown>;
    engineMetadata: Record<string, unknown>;
    at: string;
  }) {
    return withImmediateTransaction(this.db, () => {
      const row = this.getRow(input.prescriptionId);
      if (
        !row ||
        (row.state !== "ABSTAINED" && row.state !== "NEEDS_REVIEW") ||
        row.current_version_id !== input.expectedVersionId
      ) {
        throw new PrescriptionConflictError(
          "The prescription state or version changed before clarification.",
        );
      }
      const currentVersion = this.versions.retrieve(
        row.current_version_id,
        input.prescriptionId,
      );
      if (
        !currentVersion ||
        input.clarification.baseVersionId !== currentVersion.id
      ) {
        throw new PrescriptionConflictError();
      }
      const { versionNumber, parentVersionId } = this.versions.nextVersion(
        input.prescriptionId,
      );
      this.versions.insert({
        id: input.versionId,
        prescriptionId: input.prescriptionId,
        versionNumber,
        parentVersionId,
        snapshot: input.snapshot,
        providerMetadata: input.providerMetadata,
        engineMetadata: input.engineMetadata,
        createdAt: input.at,
        origin: "PROFESSIONAL_REVISION",
        creatorId: input.clarification.actorId,
        creatorType: "PRESCRIBER",
      });
      this.clarifications.insert(input.clarification);
      const nextState: ProcessingState =
        input.snapshot.validation.overallStatus === "ABSTAINED"
          ? "ABSTAINED"
          : "NEEDS_REVIEW";
      const updated = changes(
        this.db
          .prepare(
            `UPDATE prescriptions SET current_version_id=?, state=?, updated_at=?
             WHERE id=? AND current_version_id=? AND state IN ('ABSTAINED','NEEDS_REVIEW')`,
          )
          .run(
            input.versionId,
            nextState,
            input.at,
            input.prescriptionId,
            input.expectedVersionId,
          ),
      );
      if (updated !== 1) throw new PrescriptionConflictError();
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.prescriptionId,
        versionId: input.versionId,
        actor: { id: input.clarification.actorId, type: "PRESCRIBER" },
        eventType: "PRESCRIBER_CLARIFICATION_RECORDED",
        createdAt: input.at,
        reason: "Simulated prescriber clarification recorded.",
        details: {
          clarificationId: input.clarification.id,
          baseVersionId: input.expectedVersionId,
          resultingVersionId: input.versionId,
          changedFields: input.clarification.changes.map(
            ({ medicationIndex, field }) =>
              `medications[${medicationIndex}].${field}`,
          ),
          safetyOutcome: input.snapshot.validation.overallStatus,
          identityMode: "SIMULATED",
        },
      });
      const version = this.versions.retrieve(
        input.versionId,
        input.prescriptionId,
      );
      if (!version)
        throw new Error("Clarification version could not be retrieved");
      return { version, state: nextState, clarification: input.clarification };
    });
  }

  failAttempt(input: {
    prescriptionId: string;
    attemptId: string;
    expectedCurrentVersionId: string | null;
    errorCode: string;
    at: string;
    interrupted?: boolean;
  }) {
    return withImmediateTransaction(this.db, () => {
      const failed = changes(
        this.db
          .prepare(
            `UPDATE processing_attempts SET completed_at=?, outcome='FAILED', error_code=?
             WHERE id=? AND prescription_id=? AND outcome='RUNNING'`,
          )
          .run(
            input.at,
            input.errorCode,
            input.attemptId,
            input.prescriptionId,
          ),
      );
      if (failed !== 1) throw new PrescriptionConflictError();
      const updated = changes(
        this.db
          .prepare(
            `UPDATE prescriptions SET state='PROCESSING_FAILED', updated_at=?
             WHERE id=? AND state='EXTRACTING' AND current_version_id IS ?`,
          )
          .run(input.at, input.prescriptionId, input.expectedCurrentVersionId),
      );
      if (updated !== 1) throw new PrescriptionConflictError();
      this.auditEvents.append({
        id: randomUUID(),
        prescriptionId: input.prescriptionId,
        eventType: input.interrupted
          ? "INTERRUPTED_ATTEMPT_RECOVERED"
          : "PROCESSING_FAILED",
        createdAt: input.at,
        reason: input.interrupted
          ? "An in-progress attempt was recovered after API restart."
          : "Synthetic processing failed before a valid pipeline snapshot was available.",
        details: {
          attemptId: input.attemptId,
          errorCode: input.errorCode,
          state: "PROCESSING_FAILED",
        },
      });
    });
  }

  recoverInterruptedAttempts(at = new Date().toISOString()) {
    const running = this.db
      .prepare(
        `SELECT id, prescription_id, attempt_number FROM processing_attempts
         WHERE outcome='RUNNING' ORDER BY started_at`,
      )
      .all() as Array<{
      id: string;
      prescription_id: string;
      attempt_number: number;
    }>;
    for (const attempt of running) {
      try {
        this.failAttempt({
          prescriptionId: attempt.prescription_id,
          attemptId: attempt.id,
          expectedCurrentVersionId:
            this.getRow(attempt.prescription_id)?.current_version_id ?? null,
          errorCode: "API_RESTART_INTERRUPTED_ATTEMPT",
          at,
          interrupted: true,
        });
      } catch (error) {
        if (!(error instanceof PrescriptionConflictError)) throw error;
      }
    }
    return running.length;
  }

  detail(id: string): PrescriptionDetail | null {
    const row = this.getRow(id);
    if (!row) return null;
    const imageRows = this.db
      .prepare(
        `SELECT id, mime_type, byte_length, created_at
         FROM prescription_images WHERE prescription_id=? ORDER BY created_at, id`,
      )
      .all(id) as Array<{
      id: string;
      mime_type: "image/png" | "image/jpeg";
      byte_length: number;
      created_at: string;
    }>;
    const attemptRows = this.db
      .prepare(
        "SELECT * FROM processing_attempts WHERE prescription_id=? ORDER BY attempt_number",
      )
      .all(id) as unknown as AttemptRow[];
    return {
      prescription: {
        id: row.id,
        state: row.state,
        currentVersionId: row.current_version_id,
        synthetic: true,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        imageAssets: imageRows.map(mapImage),
        attempts: attemptRows.map(mapAttempt),
      },
      currentVersion: row.current_version_id
        ? this.versions.retrieve(row.current_version_id, id)
        : null,
    };
  }

  retrieveImage(id: string, prescriptionId: string) {
    return this.db
      .prepare(
        `SELECT id, prescription_id AS prescriptionId, storage_key AS storageKey,
          sha256, mime_type AS mimeType, byte_length AS byteLength,
          created_at AS createdAt
         FROM prescription_images WHERE id=? AND prescription_id=? AND synthetic=1`,
      )
      .get(id, prescriptionId) as StoredImageMetadata | undefined;
  }

  referencedStorageKeys() {
    return (
      this.db
        .prepare(
          "SELECT storage_key FROM prescription_images WHERE synthetic=1",
        )
        .all() as Array<{ storage_key: string }>
    ).map((row) => row.storage_key);
  }

  private getRow(id: string) {
    return this.db
      .prepare("SELECT * FROM prescriptions WHERE id=? AND synthetic=1")
      .get(id) as PrescriptionRow | undefined;
  }

  private insertImage(image: StoredImageMetadata) {
    this.db
      .prepare(
        `INSERT INTO prescription_images (
          id, prescription_id, storage_key, sha256, mime_type, byte_length,
          synthetic, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        image.id,
        image.prescriptionId,
        image.storageKey,
        image.sha256,
        image.mimeType,
        image.byteLength,
        image.createdAt,
      );
  }

  private insertAttempt(input: {
    id: string;
    prescriptionId: string;
    startedAt: string;
    providerMetadata: Record<string, unknown>;
  }) {
    const current = this.db
      .prepare(
        "SELECT COALESCE(MAX(attempt_number), 0) AS attempt_number FROM processing_attempts WHERE prescription_id=?",
      )
      .get(input.prescriptionId) as { attempt_number: number };
    const attemptNumber = current.attempt_number + 1;
    this.db
      .prepare(
        `INSERT INTO processing_attempts (
          id, prescription_id, attempt_number, started_at, completed_at,
          outcome, error_code, provider_metadata_json
        ) VALUES (?, ?, ?, ?, NULL, 'RUNNING', NULL, ?)`,
      )
      .run(
        input.id,
        input.prescriptionId,
        attemptNumber,
        input.startedAt,
        JSON.stringify(input.providerMetadata),
      );
    return attemptNumber;
  }

  private setExtracting(id: string, at: string) {
    const result = changes(
      this.db
        .prepare(
          "UPDATE prescriptions SET state='EXTRACTING', updated_at=? WHERE id=? AND state='UPLOADED'",
        )
        .run(at, id),
    );
    if (result !== 1) throw new PrescriptionConflictError();
  }
}
