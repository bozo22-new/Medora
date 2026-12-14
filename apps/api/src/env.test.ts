import { describe, expect, it } from "vitest";
import { EnvSchema } from "./env.js";

describe("API environment safeguards", () => {
  it("does not assume development when NODE_ENV is absent", () => {
    const parsed = EnvSchema.safeParse({ NODE_ENV: undefined });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.NODE_ENV).toBeUndefined();
  });

  it("rejects enabled demo authentication without explicit development mode", () => {
    const parsed = EnvSchema.safeParse({
      MEDORA_DEMO_AUTH_ENABLED: "true",
      MEDORA_DEMO_SESSION_SECRET: "a-secure-test-secret-that-is-32-chars-long",
      MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH:
        "scrypt$0123456789abcdef$" + "a".repeat(128),
      MEDORA_DEMO_PHARMACIST_PASSWORD_HASH:
        "scrypt$abcdef0123456789$" + "b".repeat(128),
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects non-loopback API binding with demo auth and non-local web origins", () => {
    const common = {
      NODE_ENV: "development",
      MEDORA_DEMO_AUTH_ENABLED: "true",
      MEDORA_DEMO_SESSION_SECRET: "a-secure-test-secret-that-is-32-chars-long",
      MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH:
        "scrypt$0123456789abcdef$" + "a".repeat(128),
      MEDORA_DEMO_PHARMACIST_PASSWORD_HASH:
        "scrypt$abcdef0123456789$" + "b".repeat(128),
    };
    expect(
      EnvSchema.safeParse({ ...common, API_HOST: "0.0.0.0" }).success,
    ).toBe(false);
    expect(
      EnvSchema.safeParse({ ...common, WEB_ORIGIN: "https://example.com" })
        .success,
    ).toBe(false);
  });

  it("fails closed when production is explicitly selected", () => {
    const parsed = EnvSchema.safeParse({
      NODE_ENV: "production",
      MEDORA_DEMO_AUTH_ENABLED: "false",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success)
      expect(parsed.data.MEDORA_DEMO_AUTH_ENABLED).toBe(false);
  });
});
