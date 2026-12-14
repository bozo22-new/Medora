import { describe, expect, it } from "vitest";
import {
  SYNTHETIC_EXTRACTION,
  type PrescriptionExtraction,
} from "@medora/contracts";
import { validatePrescription } from "./index.js";

function completeSyntheticExtraction(): PrescriptionExtraction {
  const extraction = structuredClone(SYNTHETIC_EXTRACTION);
  const medication = extraction.medications[0];
  if (!medication) throw new Error("Synthetic medication fixture is missing");

  medication.strength = {
    value: "SYNTHETIC STRENGTH",
    confidence: 0.95,
    uncertainty: "CLEAR",
    sources: [{ page: 1, text: "SYNTHETIC STRENGTH" }],
  };
  medication.dose = {
    value: "SYNTHETIC DOSE",
    confidence: 0.95,
    uncertainty: "CLEAR",
    sources: [{ page: 1, text: "SYNTHETIC DOSE" }],
  };
  medication.frequency = {
    value: "SYNTHETIC FREQUENCY",
    confidence: 0.95,
    uncertainty: "CLEAR",
    sources: [{ page: 1, text: "SYNTHETIC FREQUENCY" }],
  };
  medication.duration = {
    value: "SYNTHETIC DURATION",
    confidence: 0.95,
    uncertainty: "CLEAR",
    sources: [{ page: 1, text: "SYNTHETIC DURATION" }],
  };
  return extraction;
}

function firstMedication(extraction: PrescriptionExtraction) {
  const medication = extraction.medications[0];
  if (!medication) throw new Error("Synthetic medication fixture is missing");
  return medication;
}

describe("MEDORA deterministic safety engine", () => {
  it("passes a complete synthetic extraction to professional review only", () => {
    const extraction = completeSyntheticExtraction();
    const result = validatePrescription(extraction);

    expect(result.overallStatus).toBe("READY_FOR_REVIEW");
    expect(result.eligibleForProfessionalReview).toBe(true);
    expect(result.requiredNextAction).toBe("SEND_TO_PROFESSIONAL_REVIEW");
    expect(result.flaggedFields).toEqual([]);
    expect(result.extraction).toEqual(extraction);
    expect(result.requiredNextAction).not.toContain("APPROVE");
    expect(result.overallStatus).not.toBe("SCHEDULE_READY");
    for (const field of [
      "name",
      "strength",
      "dose",
      "frequency",
      "duration",
    ] as const) {
      expect(firstMedication(extraction)[field].sources.length).toBeGreaterThan(
        0,
      );
      expect(
        firstMedication(extraction)[field].sources.every(
          (source) => source.page > 0 && source.text.length > 0,
        ),
      ).toBe(true);
    }
  });

  it("accepts explicit prescriber provenance as traceability without inventing OCR sources", () => {
    const extraction = completeSyntheticExtraction();
    const strength = firstMedication(extraction).strength;
    strength.sources = [];
    strength.provenance = {
      kind: "PRESCRIBER_CONFIRMED",
      clarificationId: "5f074f55-9de5-4c1c-97b0-2d26b03e58a5",
      actorId: "demo:synthetic-prescriber",
      identityMode: "SIMULATED",
      referenceStatus: "UNVERIFIED_REFERENCE",
      timestamp: new Date(0).toISOString(),
      evidenceType: "PRESCRIBER_CONFIRMATION",
    };

    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("READY_FOR_REVIEW");
    expect(result.flaggedFields).toEqual([]);
    expect(result.extraction?.medications[0]?.strength.sources).toEqual([]);
    expect(result.extraction?.medications[0]?.strength.provenance?.kind).toBe(
      "PRESCRIBER_CONFIRMED",
    );
  });

  it.each(["UNCERTAIN", "UNREADABLE", "AMBIGUOUS"] as const)(
    "never allows critical %s uncertainty to become schedule-ready",
    (uncertainty) => {
      const extraction = completeSyntheticExtraction();
      firstMedication(extraction).strength = {
        value: null,
        confidence: 1,
        uncertainty,
        sources: [{ page: 1, text: "SYNTHETIC unclear strength" }],
        ...(uncertainty === "AMBIGUOUS"
          ? { alternatives: ["50 mg", "500 mg"] }
          : {}),
      };
      const result = validatePrescription(extraction);
      expect(result.overallStatus).toBe("ABSTAINED");
      expect(result.eligibleForProfessionalReview).toBe(false);
      expect(result.overallStatus).not.toBe("SCHEDULE_READY");
    },
  );

  it("abstains when the medicine name is missing", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).name = {
      value: null,
      confidence: 1,
      uncertainty: "MISSING",
      sources: [],
    };

    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.eligibleForProfessionalReview).toBe(false);
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "medications[0].name",
        reasonCode: "REQUIRED_FIELD_MISSING",
      }),
    );
  });

  it("abstains when strength is missing", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).strength = {
      value: null,
      confidence: null,
      uncertainty: "MISSING",
      sources: [],
    };
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "medications[0].strength",
        reasonCode: "REQUIRED_FIELD_MISSING",
      }),
    );
  });

  it("abstains when frequency is missing", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).frequency.value = null;
    firstMedication(extraction).frequency.uncertainty = "MISSING";
    firstMedication(extraction).frequency.sources = [];
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "medications[0].frequency",
        reasonCode: "REQUIRED_FIELD_MISSING",
      }),
    );
  });

  it("abstains for an unreadable medicine name despite high confidence", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).name = {
      value: null,
      confidence: 0.99,
      uncertainty: "UNREADABLE",
      sources: [{ page: 1, text: "[unreadable synthetic mark]" }],
    };
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        reasonCode: "FIELD_UNREADABLE",
        critical: true,
      }),
    );
  });

  it("abstains for ambiguous synthetic strength candidates and preserves them", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).strength = {
      value: null,
      confidence: 0.99,
      uncertainty: "AMBIGUOUS",
      sources: [{ page: 1, text: "50 mg / 500 mg" }],
      alternatives: ["50 mg", "500 mg"],
    };
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        reasonCode: "FIELD_AMBIGUOUS",
        alternatives: ["50 mg", "500 mg"],
        sources: [{ page: 1, text: "50 mg / 500 mg" }],
      }),
    );
    expect(firstMedication(result.extraction!).strength.alternatives).toEqual([
      "50 mg",
      "500 mg",
    ]);
  });

  it("abstains on contradictory frequency candidates without selecting one", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).frequency.alternatives = [
      "SYNTHETIC FREQUENCY A",
      "SYNTHETIC FREQUENCY B",
    ];
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "medications[0].frequency",
        reasonCode: "CONFLICTING_VALUES",
        alternatives: ["SYNTHETIC FREQUENCY A", "SYNTHETIC FREQUENCY B"],
      }),
    );
    expect(firstMedication(result.extraction!).frequency.value).toBe(
      "SYNTHETIC FREQUENCY",
    );
  });

  it("abstains when a required extracted value lacks a source reference", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).name.sources = [];
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "medications[0].name",
        reasonCode: "SOURCE_REFERENCE_MISSING",
      }),
    );
  });

  it("abstains on invalid extraction schema", () => {
    const result = validatePrescription({ medications: "not-an-array" });
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.extraction).toBeNull();
    expect(result.flaggedFields[0]?.reasonCode).toBe(
      "INVALID_EXTRACTION_SCHEMA",
    );
  });

  it("keeps critical uncertainty blocking even when numeric confidence is high", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).name.uncertainty = "UNCERTAIN";
    firstMedication(extraction).name.confidence = 1;
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.eligibleForProfessionalReview).toBe(false);
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        reasonCode: "FIELD_UNCERTAIN",
        critical: true,
      }),
    );
  });

  it("flags a value that contradicts its CLEAR status", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).strength.value = null;
    firstMedication(extraction).strength.uncertainty = "CLEAR";
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "medications[0].strength",
        reasonCode: "FIELD_STATUS_CONFLICT",
      }),
    );
  });

  it("does not let low confidence conceal another failed required-field check", () => {
    const extraction = completeSyntheticExtraction();
    firstMedication(extraction).name.value = "";
    firstMedication(extraction).name.confidence = 0.01;
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({ reasonCode: "REQUIRED_FIELD_MISSING" }),
    );
  });

  it("routes non-critical uncertainty to NEEDS_REVIEW without filling it", () => {
    const extraction = completeSyntheticExtraction();
    extraction.prescriberName = {
      value: "Synthetic Clinician",
      confidence: 0.99,
      uncertainty: "UNCERTAIN",
      sources: [{ page: 1, text: "Synthetic Clinician" }],
    };
    const result = validatePrescription(extraction);
    expect(result.overallStatus).toBe("NEEDS_REVIEW");
    expect(result.requiredNextAction).toBe("REVIEW_FLAGGED_FIELDS");
    expect(result.extraction?.prescriberName.uncertainty).toBe("UNCERTAIN");
  });

  it("abstains on deterministic image-quality blockers even for a complete extraction", () => {
    const result = validatePrescription(completeSyntheticExtraction(), {
      imageQualityWarnings: ["BLURRY"],
    });
    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.eligibleForProfessionalReview).toBe(false);
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        reasonCode: "IMAGE_BLURRY",
        critical: true,
      }),
    );
  });
});
