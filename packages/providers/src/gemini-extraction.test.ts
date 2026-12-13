import { describe, expect, it } from "vitest";
import {
  GeminiCitationError,
  GeminiExtractionProvider,
} from "./gemini-extraction.js";
import type { OcrResult } from "./index.js";

interface SyntheticDraftField {
  value: string | null;
  confidence: number | null;
  uncertainty: string;
  sourceIds: string[];
  alternatives: string[];
}

const missingField: SyntheticDraftField = {
  value: null,
  confidence: null,
  uncertainty: "MISSING",
  sourceIds: [],
  alternatives: [],
};

function responseDraft() {
  const medication = {
    name: { ...missingField },
    strength: { ...missingField },
    dosageForm: { ...missingField },
    dose: { ...missingField },
    route: { ...missingField },
    frequency: { ...missingField },
    duration: { ...missingField },
    quantity: { ...missingField },
    instructions: { ...missingField },
    foodInstructions: { ...missingField },
  };
  return {
    patientName: { ...missingField },
    prescriberName: { ...missingField },
    prescriptionDate: { ...missingField },
    medications: [medication],
    notes: [],
  };
}

const ocr: OcrResult = {
  provider: "synthetic-ocr-fixture",
  text: "SYNTHETIC MEDICATION ALPHA",
  pages: [
    {
      page: 1,
      text: "SYNTHETIC MEDICATION ALPHA",
      width: 1200,
      height: 900,
      unreadableRegions: [],
      words: [
        {
          sourceId: "p1-w1",
          page: 1,
          text: "SYNTHETIC MEDICATION ALPHA",
          confidence: 0.99,
          region: { x: 20, y: 30, width: 280, height: 28 },
          unreadable: false,
        },
      ],
    },
  ],
};

function providerWithResponse(responseText: string) {
  const fakeClient = {
    models: {
      generateContent: async () => ({ text: responseText }),
    },
  };
  return new GeminiExtractionProvider(
    { apiKey: "synthetic-test-key", model: "gemini-3.8-flash" },
    fakeClient as never,
  );
}

function providerWithGenerator(
  generateContent: () => Promise<unknown>,
  timeoutMs = 30_000,
) {
  const fakeClient = { models: { generateContent } };
  return new GeminiExtractionProvider(
    { apiKey: "synthetic-test-key", model: "gemini-3.8-flash", timeoutMs },
    fakeClient as never,
  );
}

const input = {
  ocr,
  imageQuality: {
    width: 1200,
    height: 900,
    format: "png" as const,
    bytes: 1234,
    blurVariance: 42,
    contrastStandardDeviation: 60,
    warnings: [] as Array<"LOW_RESOLUTION" | "BLURRY" | "LOW_CONTRAST">,
  },
  image: new Uint8Array([1, 2, 3]),
  mimeType: "image/png",
};

describe("Gemini extraction adapter", () => {
  it("resolves source IDs to exact OCR provenance and retains alternatives", async () => {
    const draft = responseDraft();
    draft.medications[0]!.name = {
      value: "SYNTHETIC MEDICATION ALPHA",
      confidence: 0.98,
      uncertainty: "CLEAR",
      sourceIds: ["p1-w1"],
      alternatives: [],
    };
    draft.medications[0]!.strength = {
      value: null,
      confidence: 0.6,
      uncertainty: "AMBIGUOUS",
      sourceIds: ["p1-w1"],
      alternatives: ["50 mg", "500 mg"],
    };
    const provider = providerWithResponse(JSON.stringify(draft));

    const extraction = await provider.extractPrescription({
      ocr,
      imageQuality: {
        width: 1200,
        height: 900,
        format: "png",
        bytes: 1234,
        blurVariance: 42,
        contrastStandardDeviation: 60,
        warnings: [],
      },
      image: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
    });

    expect(extraction.medications[0]?.name.sources).toEqual([
      {
        sourceId: "p1-w1",
        origin: "OCR",
        page: 1,
        text: "SYNTHETIC MEDICATION ALPHA",
        region: { x: 20, y: 30, width: 280, height: 28 },
      },
    ]);
    expect(extraction.medications[0]?.strength.alternatives).toEqual([
      "50 mg",
      "500 mg",
    ]);
    expect(extraction.medications[0]?.frequency.uncertainty).toBe("MISSING");
  });

  it("preserves explicitly unreadable fields and their source region", async () => {
    const draft = responseDraft();
    draft.medications[0]!.name = {
      value: null,
      confidence: null,
      uncertainty: "UNREADABLE",
      sourceIds: ["p1-w1"],
      alternatives: [],
    };
    const extraction = await providerWithResponse(
      JSON.stringify(draft),
    ).extractPrescription(input);
    expect(extraction.medications[0]?.name).toMatchObject({
      value: null,
      uncertainty: "UNREADABLE",
      sources: [
        {
          sourceId: "p1-w1",
          origin: "OCR",
          page: 1,
          text: "SYNTHETIC MEDICATION ALPHA",
          region: { x: 20, y: 30, width: 280, height: 28 },
        },
      ],
    });
  });

  it("rejects model-invented source IDs instead of fabricating references", async () => {
    const draft = responseDraft();
    draft.medications[0]!.name = {
      value: "SYNTHETIC MEDICATION ALPHA",
      confidence: 0.99,
      uncertainty: "CLEAR",
      sourceIds: ["not-in-ocr"],
      alternatives: [],
    };
    const provider = providerWithResponse(JSON.stringify(draft));

    await expect(
      provider.extractPrescription({
        ocr,
        imageQuality: {
          width: 1200,
          height: 900,
          format: "png",
          bytes: 1234,
          blurVariance: 42,
          contrastStandardDeviation: 60,
          warnings: [],
        },
        image: new Uint8Array([1, 2, 3]),
        mimeType: "image/png",
      }),
    ).rejects.toBeInstanceOf(GeminiCitationError);
  });

  it("rejects malformed JSON and malformed structured output", async () => {
    await expect(
      providerWithResponse("{").extractPrescription(input),
    ).rejects.toThrow("malformed JSON");
    await expect(
      providerWithResponse("{}").extractPrescription(input),
    ).rejects.toThrow("incomplete or invalid");
  });

  it("rejects a non-null field marked uncertain instead of normalizing it", async () => {
    const draft = responseDraft();
    draft.medications[0]!.name = {
      value: "SYNTHETIC MEDICATION ALPHA",
      confidence: 1,
      uncertainty: "AMBIGUOUS",
      sourceIds: ["p1-w1"],
      alternatives: ["SYNTHETIC MEDICATION ALPHA", "SYNTHETIC MEDICATION BETA"],
    };
    await expect(
      providerWithResponse(JSON.stringify(draft)).extractPrescription(input),
    ).rejects.toThrow("non-clear uncertainty");
  });

  it("surfaces provider API errors without returning partial extraction", async () => {
    const provider = providerWithGenerator(async () => {
      throw new Error("synthetic API failure");
    });
    await expect(provider.extractPrescription(input)).rejects.toThrow(
      "synthetic API failure",
    );
  });

  it("times out a provider that does not respond", async () => {
    const provider = providerWithGenerator(
      () => new Promise(() => undefined),
      5,
    );
    await expect(provider.extractPrescription(input)).rejects.toThrow(
      "timed out",
    );
  });

  it("rejects incomplete responses with no structured content", async () => {
    const provider = providerWithGenerator(async () => ({ text: "" }));
    await expect(provider.extractPrescription(input)).rejects.toThrow(
      "no structured extraction content",
    );
  });
});
