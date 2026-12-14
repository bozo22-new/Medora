import type {
  GeminiProvider,
  OcrProvider,
  OcrResult,
  ImageQualityReport,
} from "@medora/providers";
import { validatePrescription } from "@medora/safety-engine";
import { inspectPrescriptionImage } from "./image-processing.js";

export interface PrescriptionPipelineResult {
  imageQuality: ImageQualityReport;
  ocr: OcrResult;
  validation: ReturnType<typeof validatePrescription>;
}

export async function processPrescriptionImage(input: {
  image: Uint8Array;
  mimeType: string;
  imageQuality?: ImageQualityReport;
  ocrProvider: OcrProvider;
  geminiProvider: GeminiProvider;
}): Promise<PrescriptionPipelineResult> {
  const imageQuality =
    input.imageQuality ??
    (await inspectPrescriptionImage(input.image, input.mimeType));
  const ocr = await input.ocrProvider.extractText({
    image: input.image,
    mimeType: input.mimeType,
    page: 1,
    width: imageQuality.width,
    height: imageQuality.height,
  });
  const extraction = await input.geminiProvider.extractPrescription({
    image: input.image,
    mimeType: input.mimeType,
    ocr,
    imageQuality,
  });
  const validation = validatePrescription(extraction, {
    imageQualityWarnings: imageQuality.warnings,
  });

  return { imageQuality, ocr, validation };
}
