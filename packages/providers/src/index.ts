import type { PrescriptionExtraction } from "@medora/contracts";

export interface OcrWord {
  sourceId: string;
  page: number;
  text: string;
  confidence: number | null;
  region: { x: number; y: number; width: number; height: number };
  unreadable: boolean;
}

export interface OcrUnreadableRegion {
  page: number;
  region: { x: number; y: number; width: number; height: number };
  reason: "NO_TEXT_RECOGNIZED" | "ZERO_CONFIDENCE";
}

export interface OcrPage {
  page: number;
  text: string;
  width: number;
  height: number;
  words: OcrWord[];
  unreadableRegions: OcrUnreadableRegion[];
}

export interface OcrResult {
  text: string;
  pages: OcrPage[];
  provider: string;
}

export interface ImageQualityReport {
  width: number;
  height: number;
  format: "png" | "jpeg";
  bytes: number;
  blurVariance: number;
  contrastStandardDeviation: number;
  warnings: Array<"LOW_RESOLUTION" | "BLURRY" | "LOW_CONTRAST">;
}

export interface OcrProvider {
  extractText(input: {
    image: Uint8Array;
    mimeType: string;
    page: number;
    width: number;
    height: number;
  }): Promise<OcrResult>;
}

export interface GeminiProvider {
  extractPrescription(input: {
    ocr: OcrResult;
    imageQuality: ImageQualityReport;
    image: Uint8Array;
    mimeType: string;
  }): Promise<PrescriptionExtraction>;
}

export interface TextToSpeechProvider {
  synthesize(input: {
    text: string;
    language: "en" | "ta";
  }): Promise<{ audio: Uint8Array; mimeType: string }>;
}

/** Deterministic synthetic-only adapter; does not inspect or transmit image content. */
export class MockOcrProvider implements OcrProvider {
  async extractText(input: {
    image: Uint8Array;
    mimeType: string;
    page: number;
    width: number;
    height: number;
  }): Promise<OcrResult> {
    void input;
    return {
      text: "SYNTHETIC FIXTURE: no medication instructions provided.",
      pages: [],
      provider: "mock-ocr",
    };
  }
}

/** Returns a labelled synthetic fixture; never connects to Gemini. */
export class MockGeminiProvider implements GeminiProvider {
  constructor(private readonly fixture: PrescriptionExtraction) {}
  async extractPrescription(input: {
    ocr: OcrResult;
    imageQuality: ImageQualityReport;
    image: Uint8Array;
    mimeType: string;
  }) {
    void input;
    return this.fixture;
  }
}

/** Returns an empty synthetic audio payload; no TTS service is contacted. */
export class MockTextToSpeechProvider implements TextToSpeechProvider {
  async synthesize(input: { text: string; language: "en" | "ta" }) {
    void input;
    return { audio: new Uint8Array(), mimeType: "audio/wav" };
  }
}

export { GeminiExtractionProvider } from "./gemini-extraction.js";
export { TesseractOcrProvider } from "./tesseract-ocr.js";
