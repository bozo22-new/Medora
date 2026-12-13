import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { SYNTHETIC_EXTRACTION } from "@medora/contracts";
import type { GeminiProvider, OcrProvider, OcrResult } from "@medora/providers";
import { processPrescriptionImage } from "./prescription-pipeline.js";

const ocrFixture: OcrResult = {
  text: "SYNTHETIC OCR TEXT",
  provider: "synthetic-test-ocr",
  pages: [
    {
      page: 1,
      text: "SYNTHETIC OCR TEXT",
      width: 1200,
      height: 900,
      words: [],
      unreadableRegions: [],
    },
  ],
};

describe("prescription intelligence pipeline", () => {
  it("runs image inspection, OCR, Gemini, then deterministic safety", async () => {
    const image = await sharp({
      create: {
        width: 1200,
        height: 900,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();
    const ocrProvider: OcrProvider = {
      extractText: vi.fn(async () => ocrFixture),
    };
    const geminiProvider: GeminiProvider = {
      extractPrescription: vi.fn(async () => SYNTHETIC_EXTRACTION),
    };

    const result = await processPrescriptionImage({
      image,
      mimeType: "image/png",
      ocrProvider,
      geminiProvider,
    });

    expect(ocrProvider.extractText).toHaveBeenCalledOnce();
    expect(geminiProvider.extractPrescription).toHaveBeenCalledWith(
      expect.objectContaining({ ocr: ocrFixture, mimeType: "image/png" }),
    );
    expect(result.ocr).toEqual(ocrFixture);
    expect(result.validation.overallStatus).toBe("ABSTAINED");
    expect(result.validation.requiredNextAction).toBe(
      "CORRECT_OR_RECAPTURE_SOURCE",
    );
  });
});
