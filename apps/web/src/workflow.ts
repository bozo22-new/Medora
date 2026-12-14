import type { SourceReference } from "@medora/contracts";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export type UiProcessingState =
  | "UPLOADED"
  | "EXTRACTING"
  | "NEEDS_REVIEW"
  | "ABSTAINED"
  | "PROCESSING_FAILED";

export function validateUpload(
  file: Pick<File, "type" | "size">,
): string | null {
  if (file.type !== "image/png" && file.type !== "image/jpeg")
    return "Choose a PNG or JPEG image.";
  if (file.size > MAX_UPLOAD_BYTES)
    return "This image is over 8 MB. Choose a smaller image.";
  return null;
}

export function stateFromOutcome(
  outcome: "READY_FOR_REVIEW" | "NEEDS_REVIEW" | "ABSTAINED",
): UiProcessingState {
  return outcome === "ABSTAINED" ? "ABSTAINED" : "NEEDS_REVIEW";
}

export function uploadErrorMessage(code?: string): string {
  const messages: Record<string, string> = {
    SYNTHETIC_PROCESSING_DISABLED:
      "Synthetic processing is disabled in the API. Enable the local synthetic-only settings to continue.",
    SYNTHETIC_GEMINI_NOT_CONFIGURED:
      "The backend needs a Gemini key and synthetic processing enabled. Keys remain on the server.",
    IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET:
      "Only MEDORA's labelled synthetic sample images can be processed in this stage.",
    SYNTHETIC_FIXTURES_NOT_GENERATED:
      "Generate the synthetic fixture set before processing.",
    PRESCRIPTION_PROCESSING_FAILED:
      "Processing failed. The accepted synthetic image was saved; retry is available for this record.",
    IMAGE_TOO_LARGE: "This image exceeds the 8 MB limit.",
    INVALID_IMAGE_UPLOAD:
      "The upload could not be read. Choose a PNG or JPEG image.",
    IMAGE_REQUIRED: "Choose an image before starting extraction.",
    IMAGE_DECODE_FAILED:
      "The image data could not be read. Re-export the synthetic fixture as PNG or JPEG and retry.",
    MIME_FORMAT_MISMATCH:
      "The file content does not match its image type. Choose a valid PNG or JPEG fixture.",
    IMAGE_DIMENSIONS_INVALID:
      "The image has invalid dimensions. Choose another synthetic fixture.",
    IMAGE_PIXEL_LIMIT_EXCEEDED:
      "The image dimensions exceed the processing limit.",
    EMPTY_IMAGE: "The selected image is empty. Choose another fixture.",
  };
  return (
    messages[code ?? ""] ?? "The synthetic processing service is unavailable."
  );
}

export function sourceBoxPercent(
  source: SourceReference,
  image: { width: number; height: number },
) {
  if (!source.region || image.width <= 0 || image.height <= 0) return null;
  return {
    left: `${(source.region.x / image.width) * 100}%`,
    top: `${(source.region.y / image.height) * 100}%`,
    width: `${(source.region.width / image.width) * 100}%`,
    height: `${(source.region.height / image.height) * 100}%`,
  };
}

export function imageAspectRatio(image: {
  width: number;
  height: number;
}): string | null {
  if (image.width <= 0 || image.height <= 0) return null;
  return `${image.width} / ${image.height}`;
}
