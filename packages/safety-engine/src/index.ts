import {
  PrescriptionExtractionSchema,
  type PrescriptionExtraction,
  type SourceReference,
} from "@medora/contracts";

export const ValidationStatusSchema = [
  "READY_FOR_REVIEW",
  "NEEDS_REVIEW",
  "ABSTAINED",
] as const;
export type ValidationStatus = (typeof ValidationStatusSchema)[number];

export const ReasonCodeSchema = [
  "INVALID_EXTRACTION_SCHEMA",
  "NO_MEDICATIONS_FOUND",
  "REQUIRED_FIELD_MISSING",
  "FIELD_UNCERTAIN",
  "FIELD_UNREADABLE",
  "FIELD_AMBIGUOUS",
  "FIELD_STATUS_CONFLICT",
  "CONFLICTING_VALUES",
  "SOURCE_REFERENCE_MISSING",
  "IMAGE_LOW_RESOLUTION",
  "IMAGE_BLURRY",
  "IMAGE_LOW_CONTRAST",
] as const;
export type ReasonCode = (typeof ReasonCodeSchema)[number];

export const NextActionSchema = [
  "SEND_TO_PROFESSIONAL_REVIEW",
  "REVIEW_FLAGGED_FIELDS",
  "CORRECT_OR_RECAPTURE_SOURCE",
] as const;
export type NextAction = (typeof NextActionSchema)[number];

export interface FlaggedField {
  path: string;
  value: string | null;
  alternatives: string[];
  reasonCode: ReasonCode;
  explanation: string;
  critical: boolean;
  sources: SourceReference[];
}

export interface ValidationResult {
  overallStatus: ValidationStatus;
  eligibleForProfessionalReview: boolean;
  flaggedFields: FlaggedField[];
  requiredNextAction: NextAction;
  /** Original, schema-validated extraction, including all source references. */
  extraction: PrescriptionExtraction | null;
}

const requiredMedicationFields = [
  "name",
  "strength",
  "dose",
  "frequency",
  "duration",
] as const;
type RequiredMedicationField = (typeof requiredMedicationFields)[number];

const nonCriticalExplanations: Record<ReasonCode, string> = {
  INVALID_EXTRACTION_SCHEMA:
    "The extracted prescription does not match the required data structure.",
  NO_MEDICATIONS_FOUND: "No medication entries were extracted.",
  REQUIRED_FIELD_MISSING:
    "A structurally required medication field is missing.",
  FIELD_UNCERTAIN: "The extraction marks this field as uncertain.",
  FIELD_UNREADABLE: "The extraction marks this field as unreadable.",
  FIELD_AMBIGUOUS: "The extraction marks this field as ambiguous.",
  FIELD_STATUS_CONFLICT:
    "The field value contradicts its CLEAR or MISSING uncertainty status.",
  CONFLICTING_VALUES:
    "The extraction contains more than one unresolved value for this field.",
  SOURCE_REFERENCE_MISSING:
    "This extracted value has no source reference for reviewer traceability.",
  IMAGE_LOW_RESOLUTION:
    "The source image is below the configured resolution threshold.",
  IMAGE_BLURRY: "The source image failed the configured blur quality check.",
  IMAGE_LOW_CONTRAST:
    "The source image failed the configured contrast quality check.",
};

export interface ValidationOptions {
  imageQualityWarnings?: readonly (
    "LOW_RESOLUTION" | "BLURRY" | "LOW_CONTRAST"
  )[];
}

function isPresent(value: string | null): value is string {
  return value !== null && value.trim().length > 0;
}

function isRequiredField(field: string): field is RequiredMedicationField {
  return requiredMedicationFields.some((required) => required === field);
}

/**
 * Deterministic structural validation only. It does not apply clinical rules,
 * infer values, choose candidates, generate schedules, or approve records.
 */
export function validatePrescription(
  input: unknown,
  options: ValidationOptions = {},
): ValidationResult {
  const qualityFlags: FlaggedField[] = (options.imageQualityWarnings ?? []).map(
    (warning) => {
      const reasonCode: ReasonCode =
        warning === "LOW_RESOLUTION"
          ? "IMAGE_LOW_RESOLUTION"
          : warning === "BLURRY"
            ? "IMAGE_BLURRY"
            : "IMAGE_LOW_CONTRAST";
      return {
        path: "image",
        value: null,
        alternatives: [],
        reasonCode,
        explanation: nonCriticalExplanations[reasonCode],
        critical: true,
        sources: [],
      };
    },
  );

  const parsed = PrescriptionExtractionSchema.safeParse(input);
  if (!parsed.success) {
    const invalidShapeFlags: FlaggedField[] = parsed.error.issues.map(
      (issue) => {
        const path = issue.path.length ? issue.path.map(String).join(".") : "$";
        return {
          path,
          value: null,
          alternatives: [],
          reasonCode: "INVALID_EXTRACTION_SCHEMA",
          explanation: `${path}: ${issue.message}`,
          critical: true,
          sources: [],
        };
      },
    );
    return {
      overallStatus: "ABSTAINED",
      eligibleForProfessionalReview: false,
      flaggedFields: [...invalidShapeFlags, ...qualityFlags],
      requiredNextAction: "CORRECT_OR_RECAPTURE_SOURCE",
      extraction: null,
    };
  }

  const extraction = parsed.data;
  const flaggedFields: FlaggedField[] = [...qualityFlags];

  if (extraction.medications.length === 0) {
    flaggedFields.push({
      path: "medications",
      value: null,
      alternatives: [],
      reasonCode: "NO_MEDICATIONS_FOUND",
      explanation: nonCriticalExplanations.NO_MEDICATIONS_FOUND,
      critical: true,
      sources: [],
    });
  }

  const addFlag = (
    path: string,
    field: {
      value: string | null;
      confidence: number | null;
      uncertainty: string;
      sources: SourceReference[];
      alternatives?: string[] | undefined;
      provenance?: PrescriptionExtraction["medications"][number]["name"]["provenance"];
    },
    reasonCode: ReasonCode,
    critical: boolean,
  ) => {
    flaggedFields.push({
      path,
      value: field.value,
      alternatives: field.alternatives ?? [],
      reasonCode,
      explanation: nonCriticalExplanations[reasonCode],
      critical,
      sources: field.sources,
    });
  };

  const validateField = (
    path: string,
    field: {
      value: string | null;
      confidence: number | null;
      uncertainty: string;
      sources: SourceReference[];
      alternatives?: string[] | undefined;
      provenance?: PrescriptionExtraction["medications"][number]["name"]["provenance"];
    },
    required: boolean,
  ) => {
    const critical = required;

    if (field.uncertainty === "UNREADABLE") {
      addFlag(path, field, "FIELD_UNREADABLE", critical);
    } else if (field.uncertainty === "AMBIGUOUS") {
      addFlag(path, field, "FIELD_AMBIGUOUS", critical);
    } else if (field.uncertainty === "UNCERTAIN") {
      addFlag(path, field, "FIELD_UNCERTAIN", critical);
    } else if (required && !isPresent(field.value)) {
      addFlag(path, field, "REQUIRED_FIELD_MISSING", true);
    }

    if (
      (field.uncertainty === "MISSING" && isPresent(field.value)) ||
      (field.uncertainty === "CLEAR" && !isPresent(field.value))
    ) {
      addFlag(path, field, "FIELD_STATUS_CONFLICT", critical);
    }

    const alternativeValues = (field.alternatives ?? [])
      .map((candidate) => candidate.trim())
      .filter((candidate) => candidate.length > 0);
    const distinctAlternatives = new Set(
      alternativeValues.map((candidate) => candidate.toLocaleLowerCase()),
    );
    const presentValue = isPresent(field.value) ? field.value : null;
    const valueConflictsWithAlternative =
      presentValue !== null &&
      alternativeValues.some(
        (candidate) =>
          candidate.toLocaleLowerCase() !==
          presentValue.trim().toLocaleLowerCase(),
      );
    if (distinctAlternatives.size > 1 || valueConflictsWithAlternative) {
      addFlag(path, field, "CONFLICTING_VALUES", critical);
    }

    if (
      (isPresent(field.value) || alternativeValues.length > 0) &&
      field.sources.length === 0 &&
      field.provenance?.kind !== "PRESCRIBER_CONFIRMED" &&
      field.provenance?.kind !== "PRESCRIBER_CORRECTED"
    ) {
      addFlag(path, field, "SOURCE_REFERENCE_MISSING", critical);
    }
  };

  for (const [
    medicationIndex,
    medication,
  ] of extraction.medications.entries()) {
    for (const [fieldName, field] of Object.entries(medication)) {
      validateField(
        `medications[${medicationIndex}].${fieldName}`,
        field,
        isRequiredField(fieldName),
      );
    }
  }

  for (const fieldName of [
    "patientName",
    "prescriberName",
    "prescriptionDate",
  ] as const) {
    validateField(fieldName, extraction[fieldName], false);
  }
  extraction.notes.forEach((field, noteIndex) =>
    validateField(`notes[${noteIndex}]`, field, false),
  );

  const hasCriticalFlag = flaggedFields.some((flag) => flag.critical);
  const overallStatus: ValidationStatus = hasCriticalFlag
    ? "ABSTAINED"
    : flaggedFields.length > 0
      ? "NEEDS_REVIEW"
      : "READY_FOR_REVIEW";

  const requiredNextAction: NextAction =
    overallStatus === "ABSTAINED"
      ? "CORRECT_OR_RECAPTURE_SOURCE"
      : overallStatus === "NEEDS_REVIEW"
        ? "REVIEW_FLAGGED_FIELDS"
        : "SEND_TO_PROFESSIONAL_REVIEW";

  return {
    overallStatus,
    eligibleForProfessionalReview: overallStatus !== "ABSTAINED",
    flaggedFields,
    requiredNextAction,
    extraction,
  };
}
