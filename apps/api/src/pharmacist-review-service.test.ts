import { describe, expect, it } from "vitest";
import { PharmacistReviewService } from "./pharmacist-review-service.js";

describe("PharmacistReviewService role boundary", () => {
  const service = new PharmacistReviewService({} as never);
  const input = {
    expectedVersionId: "06ebc61f-5567-4b78-a1c8-a5cd9ab23873",
    outcome: "REVIEWED" as const,
  };
  it("rejects caller-supplied prescriber or malformed identities before repository access", () => {
    expect(() =>
      service.submit("c6bff491-3d4a-45ad-80bc-c0b71c648b3a", input, {
        username: "demo",
        role: "PRESCRIBER",
        expiresAt: new Date().toISOString(),
        demo: true,
      }),
    ).toThrow("PHARMACIST_ROLE_REQUIRED");
    expect(() =>
      service.submit("c6bff491-3d4a-45ad-80bc-c0b71c648b3a", input, {
        username: "demo",
        role: "PHARMACIST",
        expiresAt: "bad",
        demo: true,
      }),
    ).toThrow("PHARMACIST_ROLE_REQUIRED");
  });
  it("rejects malformed outcomes and missing required reasons", () => {
    const actor = {
      username: "demo",
      role: "PHARMACIST",
      expiresAt: new Date().toISOString(),
      demo: true,
    };
    expect(() =>
      service.submit(
        "c6bff491-3d4a-45ad-80bc-c0b71c648b3a",
        { ...input, outcome: "UNABLE_TO_VERIFY" } as never,
        actor,
      ),
    ).toThrow("INVALID_PHARMACIST_REVIEW");
  });
});
