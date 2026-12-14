import { describe, expect, it } from "vitest";
import { DispensingVerificationService } from "./dispensing-verification-service.js";
describe("dispensing verification service", () => {
  const service = new DispensingVerificationService({} as never);
  const input = {
    expectedVersionId: "06ebc61f-5567-4b78-a1c8-a5cd9ab23873",
    outcome: "MATCH" as const,
    product: {
      medicineName: "synthetic medicine",
      manufacturer: "synthetic manufacturer",
      strength: "synthetic strength",
      dosageForm: "synthetic form",
      quantity: "synthetic quantity",
    },
  };
  it("enforces server-supplied simulated pharmacist identity", () => {
    expect(() =>
      service.submit("c6bff491-3d4a-45ad-80bc-c0b71c648b3a", input, {
        username: "x",
        role: "PRESCRIBER",
        expiresAt: new Date().toISOString(),
        demo: true,
      }),
    ).toThrow("PHARMACIST_ROLE_REQUIRED");
  });
  it("rejects incomplete product metadata and reasonless adverse outcomes", () => {
    const actor = {
      username: "x",
      role: "PHARMACIST",
      expiresAt: new Date().toISOString(),
      demo: true,
    };
    expect(() =>
      service.submit(
        "c6bff491-3d4a-45ad-80bc-c0b71c648b3a",
        { ...input, outcome: "MISMATCH", reason: undefined } as never,
        actor,
      ),
    ).toThrow("INVALID_DISPENSING_VERIFICATION");
    expect(() =>
      service.submit(
        "c6bff491-3d4a-45ad-80bc-b0d7a995db8f",
        { ...input, product: { ...input.product, manufacturer: "" } },
        actor,
      ),
    ).toThrow("INVALID_DISPENSING_VERIFICATION");
  });
});
