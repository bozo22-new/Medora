import { describe, expect, it } from "vitest";
import {
  ProcessingStateSchema,
  PrescriptionExtractionSchema,
  SYNTHETIC_EXTRACTION,
} from "./index.js";

describe("shared contracts", () => {
  it("accepts the explicit processing states", () => {
    expect(ProcessingStateSchema.options).toEqual([
      "UPLOADED",
      "EXTRACTING",
      "NEEDS_REVIEW",
      "ABSTAINED",
      "PROCESSING_FAILED",
      "PENDING_APPROVAL",
      "APPROVED",
    ]);
  });
  it("validates a synthetic extraction with field provenance", () => {
    expect(PrescriptionExtractionSchema.parse(SYNTHETIC_EXTRACTION)).toEqual(
      SYNTHETIC_EXTRACTION,
    );
  });
  it("rejects out-of-range confidence", () => {
    expect(() =>
      PrescriptionExtractionSchema.parse({
        ...SYNTHETIC_EXTRACTION,
        notes: [
          { value: "x", confidence: 2, uncertainty: "CLEAR", sources: [] },
        ],
      }),
    ).toThrow();
  });

  it("preserves multiple unresolved field alternatives", () => {
    const parsed = PrescriptionExtractionSchema.parse({
      ...SYNTHETIC_EXTRACTION,
      medications: [
        {
          ...SYNTHETIC_EXTRACTION.medications[0],
          strength: {
            value: null,
            confidence: 0.4,
            uncertainty: "AMBIGUOUS",
            sources: [{ page: 1, text: "50 mg / 500 mg" }],
            alternatives: ["50 mg", "500 mg"],
          },
        },
      ],
    });

    expect(parsed.medications[0]?.strength.alternatives).toEqual([
      "50 mg",
      "500 mg",
    ]);
  });
});
