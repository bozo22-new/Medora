import { z } from "zod";

export const ProcessingStateSchema = z.enum([
  "UPLOADED",
  "EXTRACTING",
  "NEEDS_REVIEW",
  "ABSTAINED",
  "PROCESSING_FAILED",
  "PENDING_APPROVAL",
  "APPROVED",
]);
export type ProcessingState = z.infer<typeof ProcessingStateSchema>;

export const ProfessionalRoleSchema = z.enum(["PRESCRIBER", "PHARMACIST"]);
export const DemoIdentitySchema = z.object({
  username: z.string().min(1),
  role: ProfessionalRoleSchema,
  expiresAt: z.string().datetime(),
  demo: z.literal(true),
});
export type DemoIdentity = z.infer<typeof DemoIdentitySchema>;

export const UncertaintyStatusSchema = z.enum([
  "CLEAR",
  "UNCERTAIN",
  "MISSING",
  "UNREADABLE",
  "AMBIGUOUS",
]);
export type UncertaintyStatus = z.infer<typeof UncertaintyStatusSchema>;

export const ClarificationOperationTypeSchema = z.enum([
  "EXTRACTION_CORRECTION",
  "MISSING_OR_AMBIGUOUS",
]);
export const ClarificationEvidenceTypeSchema = z.enum([
  "PRESCRIBER_CONFIRMATION",
  "PRESCRIPTION_IMAGE",
  "SUPPORTING_DOCUMENT",
]);
export const ClarifiableMedicationFieldSchema = z.enum([
  "name",
  "strength",
  "dose",
  "frequency",
  "duration",
  "route",
  "foodInstructions",
]);

export const FieldProvenanceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("OCR_DERIVED") }),
  z.object({ kind: z.literal("GEMINI_EXTRACTED") }),
  z.object({ kind: z.literal("SYNTHETIC_FIXTURE") }),
  z.object({
    kind: z.enum(["PRESCRIBER_CONFIRMED", "PRESCRIBER_CORRECTED"]),
    clarificationId: z.string().uuid(),
    actorId: z.string().min(1),
    identityMode: z.literal("SIMULATED"),
    referenceStatus: z.literal("UNVERIFIED_REFERENCE"),
    timestamp: z.string().datetime(),
    evidenceType: ClarificationEvidenceTypeSchema,
    supportingReferenceId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
      .optional(),
  }),
]);
export type FieldProvenance = z.infer<typeof FieldProvenanceSchema>;

export const SourceReferenceSchema = z.object({
  sourceId: z.string().min(1).optional(),
  origin: z.enum(["OCR", "GEMINI", "SYNTHETIC"]).optional(),
  page: z.number().int().positive(),
  text: z.string().min(1),
  region: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .optional(),
});
export type SourceReference = z.infer<typeof SourceReferenceSchema>;

export const ExtractedFieldSchema = <T extends z.ZodTypeAny>(valueSchema: T) =>
  z.object({
    value: valueSchema.nullable(),
    confidence: z.number().min(0).max(1).nullable(),
    uncertainty: UncertaintyStatusSchema,
    sources: z.array(SourceReferenceSchema),
    provenance: FieldProvenanceSchema.optional(),
    /** Unresolved OCR/model candidates, retained without choosing among them. */
    alternatives: z.array(z.string().min(1)).optional(),
  });

const textField = ExtractedFieldSchema(z.string());
const optionalTextField = ExtractedFieldSchema(z.string());
const MedicationSchema = z.object({
  name: textField,
  strength: optionalTextField,
  dosageForm: optionalTextField,
  dose: optionalTextField,
  route: optionalTextField,
  frequency: optionalTextField,
  duration: optionalTextField,
  quantity: optionalTextField,
  instructions: optionalTextField,
  foodInstructions: optionalTextField,
});

export const PrescriptionExtractionSchema = z.object({
  patientName: optionalTextField,
  prescriberName: optionalTextField,
  prescriptionDate: optionalTextField,
  medications: z.array(MedicationSchema),
  notes: z.array(textField),
});
export type PrescriptionExtraction = z.infer<
  typeof PrescriptionExtractionSchema
>;

export const ImageQualityReportSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
  format: z.enum(["png", "jpeg"]),
  bytes: z.number().nonnegative(),
  blurVariance: z.number().nonnegative(),
  contrastStandardDeviation: z.number().nonnegative(),
  warnings: z.array(z.enum(["LOW_RESOLUTION", "BLURRY", "LOW_CONTRAST"])),
});
const OcrWordSchema = z.object({
  sourceId: z.string().min(1),
  page: z.number().int().positive(),
  text: z.string(),
  confidence: z.number().min(0).max(1).nullable(),
  region: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  unreadable: z.boolean(),
});
const OcrPageSchema = z.object({
  page: z.number().int().positive(),
  text: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  words: z.array(OcrWordSchema),
  unreadableRegions: z.array(
    z.object({
      page: z.number().int().positive(),
      region: OcrWordSchema.shape.region,
      reason: z.enum(["NO_TEXT_RECOGNIZED", "ZERO_CONFIDENCE"]),
    }),
  ),
});
export const PipelineResponseSchema = z.object({
  imageQuality: ImageQualityReportSchema,
  ocr: z.object({
    provider: z.string().min(1),
    text: z.string(),
    pages: z.array(OcrPageSchema),
  }),
  validation: z.object({
    overallStatus: z.enum(["READY_FOR_REVIEW", "NEEDS_REVIEW", "ABSTAINED"]),
    eligibleForProfessionalReview: z.boolean(),
    flaggedFields: z.array(
      z.object({
        path: z.string(),
        value: z.string().nullable(),
        alternatives: z.array(z.string()),
        reasonCode: z.string(),
        explanation: z.string(),
        critical: z.boolean(),
        sources: z.array(SourceReferenceSchema),
      }),
    ),
    requiredNextAction: z.enum([
      "SEND_TO_PROFESSIONAL_REVIEW",
      "REVIEW_FLAGGED_FIELDS",
      "CORRECT_OR_RECAPTURE_SOURCE",
    ]),
    extraction: PrescriptionExtractionSchema.nullable(),
  }),
});
export type PipelineResponse = z.infer<typeof PipelineResponseSchema>;

export const PrescriptionImageAssetSchema = z.object({
  id: z.string().uuid(),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  byteLength: z.number().int().positive(),
  createdAt: z.string().datetime(),
});
export type PrescriptionImageAsset = z.infer<
  typeof PrescriptionImageAssetSchema
>;

export const ProcessingAttemptSchema = z.object({
  id: z.string().uuid(),
  prescriptionId: z.string().uuid(),
  attemptNumber: z.number().int().positive(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
  outcome: z.enum(["RUNNING", "SUCCEEDED", "FAILED"]),
  errorCode: z.string().nullable(),
});
export type ProcessingAttempt = z.infer<typeof ProcessingAttemptSchema>;

export const PrescriptionVersionSchema = z.object({
  id: z.string().uuid(),
  prescriptionId: z.string().uuid(),
  versionNumber: z.number().int().positive(),
  parentVersionId: z.string().uuid().nullable(),
  origin: z.enum(["AI_EXTRACTION", "PROFESSIONAL_REVISION"]),
  snapshot: PipelineResponseSchema,
  providerMetadata: z.record(z.unknown()),
  engineMetadata: z.record(z.unknown()),
  creatorId: z.string().min(1),
  creatorType: z.enum(["SYSTEM", "PRESCRIBER", "PHARMACIST"]),
  createdAt: z.string().datetime(),
});
export type PrescriptionVersion = z.infer<typeof PrescriptionVersionSchema>;

export const PrescriptionSummarySchema = z.object({
  id: z.string().uuid(),
  state: ProcessingStateSchema,
  currentVersionId: z.string().uuid().nullable(),
  synthetic: z.literal(true),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  imageAssets: z.array(PrescriptionImageAssetSchema),
  attempts: z.array(ProcessingAttemptSchema),
});
export type PrescriptionSummary = z.infer<typeof PrescriptionSummarySchema>;

export const PrescriptionDetailSchema = z.object({
  prescription: PrescriptionSummarySchema,
  currentVersion: PrescriptionVersionSchema.nullable(),
});
export type PrescriptionDetail = z.infer<typeof PrescriptionDetailSchema>;

export const PrescriptionVersionHistorySchema = z.object({
  prescriptionId: z.string().uuid(),
  versions: z.array(PrescriptionVersionSchema),
});
export type PrescriptionVersionHistory = z.infer<
  typeof PrescriptionVersionHistorySchema
>;

export const ClarificationChangeInputSchema = z
  .object({
    medicationIndex: z.number().int().nonnegative(),
    field: ClarifiableMedicationFieldSchema,
    proposedValue: z.string().trim().min(1).max(500),
  })
  .strict();

export const ClarificationSubmissionSchema = z
  .object({
    expectedVersionId: z.string().uuid(),
    operationType: ClarificationOperationTypeSchema,
    reason: z.string().trim().min(3).max(1000),
    evidenceType: ClarificationEvidenceTypeSchema,
    supportingReferenceId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
      .optional(),
    changes: z.array(ClarificationChangeInputSchema).min(1).max(50),
  })
  .strict();
export type ClarificationSubmission = z.infer<
  typeof ClarificationSubmissionSchema
>;

export const ClarificationChangeSchema = ClarificationChangeInputSchema.extend({
  previousValue: z.string().nullable(),
  previousUncertainty: UncertaintyStatusSchema,
  provenance: z.enum(["PRESCRIBER_CONFIRMED", "PRESCRIBER_CORRECTED"]),
});
export const ClarificationRecordSchema = z.object({
  id: z.string().uuid(),
  prescriptionId: z.string().uuid(),
  baseVersionId: z.string().uuid(),
  resultingVersionId: z.string().uuid(),
  actorId: z.string().min(1),
  actorType: z.literal("PRESCRIBER"),
  identityMode: z.literal("SIMULATED"),
  operationType: ClarificationOperationTypeSchema,
  reason: z.string(),
  changes: z.array(ClarificationChangeSchema).min(1),
  evidenceType: ClarificationEvidenceTypeSchema,
  supportingReferenceId: z.string().nullable(),
  safetyOutcome: z.enum(["READY_FOR_REVIEW", "NEEDS_REVIEW", "ABSTAINED"]),
  createdAt: z.string().datetime(),
});
export type ClarificationRecord = z.infer<typeof ClarificationRecordSchema>;
export const ClarificationHistorySchema = z.object({
  prescriptionId: z.string().uuid(),
  clarifications: z.array(ClarificationRecordSchema),
});
export const ClarificationSubmissionResultSchema = z.object({
  prescriptionId: z.string().uuid(),
  state: ProcessingStateSchema,
  clarification: ClarificationRecordSchema,
  version: PrescriptionVersionSchema,
});
export type ClarificationSubmissionResult = z.infer<
  typeof ClarificationSubmissionResultSchema
>;

export const PharmacistReviewOutcomeSchema = z.enum([
  "REVIEWED",
  "CLARIFICATION_REQUIRED",
  "UNABLE_TO_VERIFY",
]);
export const PharmacistReviewInputSchema = z
  .object({
    expectedVersionId: z.string().uuid(),
    outcome: PharmacistReviewOutcomeSchema,
    reason: z.string().trim().max(1000).optional(),
    supportingReferenceId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.outcome !== "REVIEWED" && !value.reason?.trim())
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "Reason required",
      });
  });
export const PharmacistReviewRecordSchema = z.object({
  id: z.string().uuid(),
  prescriptionId: z.string().uuid(),
  versionId: z.string().uuid(),
  actorId: z.string().min(1),
  identityMode: z.literal("SIMULATED"),
  outcome: PharmacistReviewOutcomeSchema,
  reason: z.string().nullable(),
  supportingReferenceId: z.string().nullable(),
  referenceStatus: z.literal("UNVERIFIED_REFERENCE"),
  createdAt: z.string().datetime(),
});
export const PharmacistReviewHistorySchema = z.object({
  prescriptionId: z.string().uuid(),
  reviews: z.array(PharmacistReviewRecordSchema),
});
export type PharmacistReviewInput = z.infer<typeof PharmacistReviewInputSchema>;
export type PharmacistReviewRecord = z.infer<
  typeof PharmacistReviewRecordSchema
>;
export const DispensingOutcomeSchema = z.enum([
  "MATCH",
  "MISMATCH",
  "UNABLE_TO_VERIFY",
]);
export const DispensedProductSchema = z
  .object({
    medicineName: z.string().trim().min(1).max(200),
    manufacturer: z.string().trim().min(1).max(200),
    strength: z.string().trim().min(1).max(100),
    dosageForm: z.string().trim().min(1).max(100),
    quantity: z.string().trim().min(1).max(100),
  })
  .strict();
export const DispensingVerificationInputSchema = z
  .object({
    expectedVersionId: z.string().uuid(),
    outcome: DispensingOutcomeSchema,
    product: DispensedProductSchema,
    reason: z.string().trim().max(1000).optional(),
    supportingReferenceId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.outcome !== "MATCH" && !v.reason?.trim())
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "Reason required",
      });
  });
export const DispensingVerificationRecordSchema = z.object({
  id: z.string().uuid(),
  prescriptionId: z.string().uuid(),
  versionId: z.string().uuid(),
  actorId: z.string().min(1),
  identityMode: z.literal("SIMULATED"),
  outcome: DispensingOutcomeSchema,
  product: DispensedProductSchema,
  reason: z.string().nullable(),
  supportingReferenceId: z.string().nullable(),
  referenceStatus: z.literal("UNVERIFIED_REFERENCE"),
  createdAt: z.string().datetime(),
});
export const DispensingVerificationHistorySchema = z.object({
  prescriptionId: z.string().uuid(),
  verifications: z.array(DispensingVerificationRecordSchema),
});
export type DispensingVerificationInput = z.infer<
  typeof DispensingVerificationInputSchema
>;
export type DispensingVerificationRecord = z.infer<
  typeof DispensingVerificationRecordSchema
>;

export const PersistedProcessingResultSchema = z.object({
  prescriptionId: z.string().uuid(),
  versionId: z.string().uuid(),
  versionNumber: z.number().int().positive(),
  imageAssetId: z.string().uuid(),
  state: ProcessingStateSchema,
  result: PipelineResponseSchema,
});
export type PersistedProcessingResult = z.infer<
  typeof PersistedProcessingResultSchema
>;

export const PrescriptionRecordSchema = z.object({
  id: z.string().uuid(),
  state: ProcessingStateSchema,
  createdAt: z.string().datetime(),
  extraction: PrescriptionExtractionSchema.nullable(),
  synthetic: z.boolean(),
});
export type PrescriptionRecord = z.infer<typeof PrescriptionRecordSchema>;

// Fixture is synthetic and intentionally does not prescribe a real medicine or regimen.
export const SYNTHETIC_EXTRACTION = PrescriptionExtractionSchema.parse({
  patientName: {
    value: null,
    confidence: null,
    uncertainty: "MISSING",
    sources: [],
  },
  prescriberName: {
    value: "Synthetic Clinician",
    confidence: 0.99,
    uncertainty: "CLEAR",
    sources: [{ page: 1, text: "Synthetic Clinician" }],
  },
  prescriptionDate: {
    value: null,
    confidence: null,
    uncertainty: "MISSING",
    sources: [],
  },
  medications: [
    {
      name: {
        value: "SYNTHETIC MEDICATION A",
        confidence: 0.98,
        uncertainty: "CLEAR",
        sources: [{ page: 1, text: "SYNTHETIC MEDICATION A" }],
      },
      strength: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      dosageForm: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      dose: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      route: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      frequency: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      duration: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      quantity: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      instructions: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
      foodInstructions: {
        value: null,
        confidence: null,
        uncertainty: "MISSING",
        sources: [],
      },
    },
  ],
  notes: [],
});

for (const field of [
  SYNTHETIC_EXTRACTION.patientName,
  SYNTHETIC_EXTRACTION.prescriberName,
  SYNTHETIC_EXTRACTION.prescriptionDate,
  ...SYNTHETIC_EXTRACTION.medications.flatMap((medication) =>
    Object.values(medication),
  ),
  ...SYNTHETIC_EXTRACTION.notes,
]) {
  field.provenance = { kind: "SYNTHETIC_FIXTURE" };
}
