import { describe, expect, it } from "vitest";
import {
  imageAspectRatio,
  sourceBoxPercent,
  stateFromOutcome,
  uploadErrorMessage,
  validateUpload,
} from "./workflow.js";

describe("prescription upload and review workflow", () => {
  it("accepts PNG/JPEG within the size limit and rejects other types or oversized files", () => {
    expect(validateUpload({ type: "image/png", size: 3000 })).toBeNull();
    expect(validateUpload({ type: "image/jpeg", size: 3000 })).toBeNull();
    expect(validateUpload({ type: "application/pdf", size: 3000 })).toContain(
      "PNG or JPEG",
    );
    expect(
      validateUpload({ type: "image/png", size: 8 * 1024 * 1024 + 1 }),
    ).toContain("8 MB");
  });

  it("maps all API safety outcomes to visible human review states, never approval", () => {
    expect(stateFromOutcome("READY_FOR_REVIEW")).toBe("NEEDS_REVIEW");
    expect(stateFromOutcome("NEEDS_REVIEW")).toBe("NEEDS_REVIEW");
    expect(stateFromOutcome("ABSTAINED")).toBe("ABSTAINED");
  });

  it("maps a safety-engine abstention to a visibly blocked state", () => {
    expect(stateFromOutcome("ABSTAINED")).toBe("ABSTAINED");
  });

  it("maps a cited source region onto the original image preview", () => {
    expect(
      sourceBoxPercent(
        {
          page: 1,
          text: "sample",
          region: { x: 10, y: 20, width: 30, height: 40 },
        },
        { width: 100, height: 200 },
      ),
    ).toEqual({ left: "10%", top: "10%", width: "30%", height: "20%" });
    expect(
      sourceBoxPercent({ page: 1, text: "no region" }, { width: 0, height: 0 }),
    ).toBeNull();
  });

  it.each([
    [{ width: 1200, height: 800 }, 320, "1200 / 800"],
    [{ width: 800, height: 1200 }, 320, "800 / 1200"],
    [{ width: 1600, height: 900 }, 390, "1600 / 900"],
  ])(
    "preserves source coordinate frame for aspect ratio %j at %ipx preview width",
    (image, _width, ratio) => {
      expect(imageAspectRatio(image)).toBe(ratio);
      expect(
        sourceBoxPercent(
          {
            page: 1,
            text: "region",
            region: {
              x: image.width / 4,
              y: image.height / 4,
              width: image.width / 2,
              height: image.height / 2,
            },
          },
          image,
        ),
      ).toEqual({ left: "25%", top: "25%", width: "50%", height: "50%" });
    },
  );

  it("gives actionable errors for restricted uploads and backend failures", () => {
    expect(uploadErrorMessage("IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET")).toContain(
      "synthetic sample",
    );
    expect(uploadErrorMessage("SYNTHETIC_GEMINI_NOT_CONFIGURED")).toContain(
      "server",
    );
    expect(uploadErrorMessage("PRESCRIPTION_PROCESSING_FAILED")).toContain(
      "retry is available",
    );
    expect(uploadErrorMessage("unknown")).toContain("unavailable");
  });
});
