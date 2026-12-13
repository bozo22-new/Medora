import sharp from "sharp";
import type { ImageQualityReport } from "@medora/providers";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 20_000_000;
const MIN_WIDTH = 800;
const MIN_HEIGHT = 600;

export type ImageInputErrorCode =
  | "EMPTY_IMAGE"
  | "IMAGE_TOO_LARGE"
  | "UNSUPPORTED_MIME_TYPE"
  | "MIME_FORMAT_MISMATCH"
  | "IMAGE_DIMENSIONS_INVALID"
  | "IMAGE_PIXEL_LIMIT_EXCEEDED"
  | "IMAGE_DECODE_FAILED";

export class ImageInputError extends Error {
  constructor(readonly code: ImageInputErrorCode) {
    super(code);
    this.name = "ImageInputError";
  }
}

function sampleStep(pixelCount: number) {
  return Math.max(1, Math.ceil(Math.sqrt(pixelCount / 100_000)));
}

/** Reads source pixels for quality metrics; does not write or enhance the image. */
export async function inspectPrescriptionImage(
  bytes: Uint8Array,
  mimeType: string,
): Promise<ImageQualityReport> {
  if (bytes.length === 0) throw new ImageInputError("EMPTY_IMAGE");
  if (bytes.length > MAX_IMAGE_BYTES)
    throw new ImageInputError("IMAGE_TOO_LARGE");
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") {
    throw new ImageInputError("UNSUPPORTED_MIME_TYPE");
  }

  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(Buffer.from(bytes), {
      failOn: "error",
      limitInputPixels: MAX_IMAGE_PIXELS,
    }).metadata();
  } catch {
    throw new ImageInputError("IMAGE_DECODE_FAILED");
  }

  const expectedFormat = mimeType === "image/png" ? "png" : "jpeg";
  if (metadata.format !== expectedFormat) {
    throw new ImageInputError("MIME_FORMAT_MISMATCH");
  }
  if (!metadata.width || !metadata.height) {
    throw new ImageInputError("IMAGE_DIMENSIONS_INVALID");
  }
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw new ImageInputError("IMAGE_PIXEL_LIMIT_EXCEEDED");
  }

  let grayscale: { data: Buffer; info: sharp.OutputInfo };
  try {
    grayscale = await sharp(Buffer.from(bytes), {
      failOn: "error",
      limitInputPixels: MAX_IMAGE_PIXELS,
    })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new ImageInputError("IMAGE_DECODE_FAILED");
  }

  const { data, info } = grayscale;
  const step = sampleStep(info.width * info.height);
  const samples: number[] = [];
  const laplacian: number[] = [];
  for (let y = 1; y < info.height - 1; y += step) {
    const row = y * info.width;
    for (let x = 1; x < info.width - 1; x += step) {
      const index = row + x;
      const value = data[index] ?? 0;
      samples.push(value);
      laplacian.push(
        4 * value -
          (data[index - 1] ?? 0) -
          (data[index + 1] ?? 0) -
          (data[index - info.width] ?? 0) -
          (data[index + info.width] ?? 0),
      );
    }
  }

  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const contrastStandardDeviation = Math.sqrt(
    samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
      samples.length,
  );
  const laplacianMean =
    laplacian.reduce((sum, value) => sum + value, 0) / laplacian.length;
  const blurVariance =
    laplacian.reduce((sum, value) => sum + (value - laplacianMean) ** 2, 0) /
    laplacian.length;

  const warnings: ImageQualityReport["warnings"] = [];
  if (metadata.width < MIN_WIDTH || metadata.height < MIN_HEIGHT) {
    warnings.push("LOW_RESOLUTION");
  }
  if (blurVariance < 100) warnings.push("BLURRY");
  if (contrastStandardDeviation < 20) warnings.push("LOW_CONTRAST");

  return {
    width: metadata.width,
    height: metadata.height,
    format: expectedFormat,
    bytes: bytes.length,
    blurVariance,
    contrastStandardDeviation,
    warnings,
  };
}
