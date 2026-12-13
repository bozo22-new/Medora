import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { SYNTHETIC_EXTRACTION } from "@medora/contracts";
import { validatePrescription } from "@medora/safety-engine";
import {
  ImageInputError,
  inspectPrescriptionImage,
  MAX_IMAGE_BYTES,
} from "./image-processing.js";

async function flatPng(width: number, height: number, gray = 255) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: gray, g: gray, b: gray },
    },
  })
    .png()
    .toBuffer();
}

describe("synthetic image inspection", () => {
  it("rejects an unsupported declared MIME type", async () => {
    await expect(
      inspectPrescriptionImage(await flatPng(1200, 900), "image/webp"),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_MIME_TYPE" });
  });

  it("rejects a MIME type that does not match decoded bytes", async () => {
    await expect(
      inspectPrescriptionImage(await flatPng(1200, 900), "image/jpeg"),
    ).rejects.toMatchObject({ code: "MIME_FORMAT_MISMATCH" });
  });

  it("rejects images above the configured upload size", async () => {
    await expect(
      inspectPrescriptionImage(
        new Uint8Array(MAX_IMAGE_BYTES + 1),
        "image/png",
      ),
    ).rejects.toBeInstanceOf(ImageInputError);
  });

  it("detects low resolution and poor contrast without altering bytes", async () => {
    const image = await flatPng(560, 420, 245);
    const before = Buffer.from(image);
    const quality = await inspectPrescriptionImage(image, "image/png");

    expect(quality.warnings).toContain("LOW_RESOLUTION");
    expect(quality.warnings).toContain("LOW_CONTRAST");
    expect(Buffer.compare(before, image)).toBe(0);
  });

  it("detects a blurred synthetic text sample", async () => {
    const image = await sharp(
      Buffer.from(
        '<svg width="1200" height="900" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><text x="80" y="300" font-size="44" fill="black">SYNTHETIC TEST SAMPLE ONLY</text></svg>',
      ),
    )
      .blur(8)
      .png()
      .toBuffer();
    const quality = await inspectPrescriptionImage(image, "image/png");
    expect(quality.warnings).toContain("BLURRY");
  });

  it("keeps image quality failures as hard blockers in safety output", async () => {
    const image = await flatPng(560, 420, 245);
    const quality = await inspectPrescriptionImage(image, "image/png");
    const result = validatePrescription(SYNTHETIC_EXTRACTION, {
      imageQualityWarnings: quality.warnings,
    });

    expect(result.overallStatus).toBe("ABSTAINED");
    expect(result.eligibleForProfessionalReview).toBe(false);
    expect(result.flaggedFields).toContainEqual(
      expect.objectContaining({
        path: "image",
        reasonCode: "IMAGE_LOW_RESOLUTION",
        critical: true,
      }),
    );
  });
});
