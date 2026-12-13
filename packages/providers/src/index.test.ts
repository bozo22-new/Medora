import { describe, expect, it } from "vitest";
import { MockOcrProvider, MockTextToSpeechProvider } from "./index.js";

describe("mock providers", () => {
  it("labels OCR output as synthetic", async () => {
    await expect(
      new MockOcrProvider().extractText({
        image: new Uint8Array(),
        mimeType: "image/png",
        page: 1,
        width: 640,
        height: 480,
      }),
    ).resolves.toMatchObject({
      provider: "mock-ocr",
      text: expect.stringContaining("SYNTHETIC"),
    });
  });
  it("does not create real speech", async () => {
    const result = await new MockTextToSpeechProvider().synthesize({
      text: "synthetic",
      language: "ta",
    });
    expect(result.audio).toHaveLength(0);
  });
});
