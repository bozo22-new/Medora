import { z } from "zod";

export const ProcessingStateSchema = z.enum([
  "UPLOADED",
  "EXTRACTING",
  "NEEDS_REVIEW",
  "ABSTAINED",
  "PENDING_APPROVAL",
  "APPROVED",
]);
export type ProcessingState = z.infer<typeof ProcessingStateSchema>;

export const UncertaintyStatusSchema = z.enum([
  "CLEAR",
  "UNCERTAIN",
  "MISSING",
  "UNREADABLE",
  "AMBIGUOUS",
]);
export type UncertaintyStatus = z.infer<typeof UncertaintyStatusSchema>;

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
