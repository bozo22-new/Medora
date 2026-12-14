import { randomUUID } from "node:crypto";
import {
  ClarificationRecordSchema,
  ClarificationSubmissionSchema,
  DemoIdentitySchema,
  type ClarificationSubmission,
  type PipelineResponse,
  type PrescriptionExtraction,
  PipelineResponseSchema,
} from "@medora/contracts";
import { validatePrescription } from "@medora/safety-engine";
import type { DemoIdentity } from "@medora/contracts";
import {
  PrescriptionConflictError,
  type PrescriptionRepository,
} from "./repositories.js";

export class ClarificationValidationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ClarificationValidationError";
  }
}

export class PrescriptionClarificationService {
  constructor(
    private readonly repository: PrescriptionRepository,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  submit(
    prescriptionId: string,
    input: ClarificationSubmission,
    actorInput: DemoIdentity,
  ) {
    const parsedSubmission = ClarificationSubmissionSchema.safeParse(input);
    if (!parsedSubmission.success) {
      throw new ClarificationValidationError("INVALID_CLARIFICATION_REQUEST");
    }
    const parsedActor = DemoIdentitySchema.safeParse(actorInput);
    if (
      !parsedActor.success ||
      parsedActor.data.role !== "PRESCRIBER" ||
      parsedActor.data.demo !== true
    ) {
      throw new ClarificationValidationError("PRESCRIBER_ROLE_REQUIRED");
    }
    const submission = parsedSubmission.data;
    const actor = parsedActor.data;
    const detail = this.repository.detail(prescriptionId);
    if (!detail) throw new PrescriptionConflictError("Prescription not found.");
    if (
      detail.prescription.state === "PROCESSING_FAILED" ||
      (detail.prescription.state !== "ABSTAINED" &&
        detail.prescription.state !== "NEEDS_REVIEW")
    ) {
      throw new ClarificationValidationError("CLARIFICATION_STATE_NOT_ALLOWED");
    }
    const currentVersion = detail.currentVersion;
    if (!currentVersion?.snapshot.validation.extraction) {
      throw new ClarificationValidationError(
        "CLARIFICATION_EXTRACTION_UNAVAILABLE",
      );
    }
    if (currentVersion.id !== submission.expectedVersionId) {
      throw new PrescriptionConflictError("The expected version is stale.");
    }

    const extraction = structuredClone(
      currentVersion.snapshot.validation.extraction,
    ) as PrescriptionExtraction;
    const changePaths = new Set<string>();
    const clarificationId = randomUUID();
    const versionId = randomUUID();
    const createdAt = this.now();
    const actorId = `demo:${actor.username}`;
    const changes = submission.changes.map((change) => {
      const path = `medications[${change.medicationIndex}].${change.field}`;
      if (changePaths.has(path)) {
        throw new ClarificationValidationError("DUPLICATE_CLARIFICATION_FIELD");
      }
      changePaths.add(path);
      const medication = extraction.medications[change.medicationIndex];
      if (!medication) {
        throw new ClarificationValidationError("CLARIFICATION_FIELD_NOT_FOUND");
      }
      const field = medication[change.field];
      const previousValue = field.value;
      const previousUncertainty = field.uncertainty;
      if (
        submission.operationType === "MISSING_OR_AMBIGUOUS" &&
        previousValue !== null &&
        previousUncertainty === "CLEAR"
      ) {
        throw new ClarificationValidationError(
          "CLARIFICATION_OPERATION_MISMATCH",
        );
      }
      if (
        submission.operationType === "EXTRACTION_CORRECTION" &&
        previousValue?.trim() === change.proposedValue.trim()
      ) {
        throw new ClarificationValidationError("CLARIFICATION_NO_CHANGE");
      }

      const provenance =
        submission.operationType === "EXTRACTION_CORRECTION"
          ? "PRESCRIBER_CORRECTED"
          : "PRESCRIBER_CONFIRMED";
      medication[change.field] = {
        ...field,
        value: change.proposedValue,
        confidence: null,
        uncertainty: "CLEAR",
        // Historical OCR citations stay in the immutable parent snapshot.
        // The new value is traced only to the clarification provenance below.
        sources: [],
        alternatives: [],
        provenance: {
          kind: provenance,
          clarificationId,
          actorId,
          identityMode: "SIMULATED",
          referenceStatus: "UNVERIFIED_REFERENCE",
          timestamp: createdAt,
          evidenceType: submission.evidenceType,
          ...(submission.supportingReferenceId
            ? { supportingReferenceId: submission.supportingReferenceId }
            : {}),
        },
      };
      return {
        ...change,
        previousValue,
        previousUncertainty,
        provenance,
      };
    });

    const validation = validatePrescription(extraction, {
      imageQualityWarnings: currentVersion.snapshot.imageQuality.warnings,
    });
    if (!validation.extraction) {
      throw new ClarificationValidationError("CLARIFICATION_VALIDATION_FAILED");
    }
    const snapshot = PipelineResponseSchema.parse({
      ...currentVersion.snapshot,
      validation,
    }) satisfies PipelineResponse;
    const clarification = ClarificationRecordSchema.parse({
      id: clarificationId,
      prescriptionId,
      baseVersionId: currentVersion.id,
      resultingVersionId: versionId,
      actorId,
      actorType: "PRESCRIBER",
      identityMode: "SIMULATED",
      operationType: submission.operationType,
      reason: submission.reason,
      changes,
      evidenceType: submission.evidenceType,
      supportingReferenceId: submission.supportingReferenceId ?? null,
      safetyOutcome: validation.overallStatus,
      createdAt,
    });

    return this.repository.completeClarification({
      prescriptionId,
      expectedVersionId: currentVersion.id,
      versionId,
      snapshot,
      clarification,
      providerMetadata: currentVersion.providerMetadata,
      engineMetadata: {
        ...currentVersion.engineMetadata,
        safetyEngine: "@medora/safety-engine",
        safetyEngineVersion: "0.1.0",
      },
      at: createdAt,
    });
  }
}
