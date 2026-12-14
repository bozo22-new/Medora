import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request } from "express";
import { createApiApp } from "./app.js";
import { openDatabase } from "./database.js";
import { FilesystemImageStorage } from "./image-storage.js";
import { PrescriptionProcessingService } from "./prescription-processing-service.js";
import { PrescriptionClarificationService } from "./prescription-clarification-service.js";
import { PharmacistReviewService } from "./pharmacist-review-service.js";
import { DispensingVerificationService } from "./dispensing-verification-service.js";
import { PrescriptionRepository } from "./repositories.js";
import {
  DemoAuthService,
  DemoLoginRateLimiter,
  hashDemoPassword,
  verifyDemoPassword,
} from "./demo-auth.js";

const servers: Server[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(async () =>
  Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  ).then(() => {
    for (const db of databases.splice(0)) db.close();
  }),
);
const prescriberPassword = "test-only-prescriber-password";
const pharmacistPassword = "test-only-pharmacist-password";
const sessionSecret = "synthetic-test-session-secret-32-chars-min";
const webOrigin = "http://127.0.0.1:5173";
const [prescriberHash, pharmacistHash] = await Promise.all([
  hashDemoPassword(prescriberPassword, "0123456789abcdef0123456789abcdef"),
  hashDemoPassword(pharmacistPassword, "abcdef0123456789abcdef0123456789"),
]);
const base = {
  NODE_ENV: "development" as const,
  API_HOST: "127.0.0.1",
  WEB_ORIGIN: webOrigin,
  API_PORT: 3001,
  DATABASE_PATH: ":memory:",
  GEMINI_MODEL: "test",
  ALLOW_SYNTHETIC_PROCESSING: false,
  ENABLE_GEMINI_FOR_SYNTHETIC_DATA: false,
  MEDORA_DEMO_AUTH_ENABLED: true,
  MEDORA_DEMO_SESSION_SECRET: sessionSecret,
  MEDORA_DEMO_SESSION_TTL_SECONDS: 3600,
  MEDORA_DEMO_PRESCRIBER_USERNAME: "demo-prescriber",
  MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH: prescriberHash,
  MEDORA_DEMO_PHARMACIST_USERNAME: "demo-pharmacist",
  MEDORA_DEMO_PHARMACIST_PASSWORD_HASH: pharmacistHash,
} as const;
async function api(config: Parameters<typeof createApiApp>[0] = base) {
  const db = openDatabase(":memory:");
  databases.push(db);
  const repository = new PrescriptionRepository(db);
  const imageStorage = new FilesystemImageStorage(
    join(tmpdir(), "medora-auth-unused-images"),
  );
  const processingService = new PrescriptionProcessingService(
    repository,
    imageStorage,
    async () => {
      throw new Error("not used in auth tests");
    },
    {
      ocrProvider: "synthetic-test",
      extractionProvider: "synthetic-test",
      model: "synthetic-test",
    },
  );
  const app = createApiApp(config, {
    manifestPath: "missing-manifest.json",
    repository,
    imageStorage,
    processingService,
    clarificationService: new PrescriptionClarificationService(repository),
    pharmacistReviewService: new PharmacistReviewService(repository),
    dispensingVerificationService: new DispensingVerificationService(
      repository,
    ),
  });
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No test server address");
  return `http://127.0.0.1:${address.port}`;
}
const login = (origin: string, account: string, password: string) =>
  fetch(`${origin}/auth/demo/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: webOrigin },
    body: JSON.stringify({ account, password }),
  });
function sessionCookie(response: Response) {
  return response.headers.get("set-cookie")?.split(";")[0] ?? "";
}

describe("development simulated authentication", () => {
  it("verifies passwords asynchronously with scrypt", async () => {
    const verification = verifyDemoPassword(
      prescriberPassword,
      base.MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH,
    );
    expect(verification).toBeInstanceOf(Promise);
    await expect(verification).resolves.toBe(true);
    await expect(
      verifyDemoPassword("wrong", base.MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH),
    ).resolves.toBe(false);
  });
  it.each([
    [
      "PRESCRIBER",
      prescriberPassword,
      "demo-prescriber",
      "/auth/demo/prescriber-only",
      "/auth/demo/pharmacist-only",
    ],
    [
      "PHARMACIST",
      pharmacistPassword,
      "demo-pharmacist",
      "/auth/demo/pharmacist-only",
      "/auth/demo/prescriber-only",
    ],
  ] as const)(
    "authenticates %s and enforces only its server-assigned role",
    async (role, password, username, allowedRoute, deniedRoute) => {
      const origin = await api();
      const response = await login(origin, role, password);
      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        identity: { username: string; role: string; demo: boolean };
        csrfToken: string;
      };
      expect(payload.identity).toEqual(
        expect.objectContaining({ username, role, demo: true }),
      );
      const cookie = sessionCookie(response);
      expect(payload.csrfToken).toHaveLength(43);
      expect(cookie).toContain("medora_demo_session=");
      expect(response.headers.get("set-cookie")).toMatch(/HttpOnly/i);
      expect(response.headers.get("set-cookie")).toMatch(/SameSite=Strict/i);
      expect(response.headers.get("set-cookie")).toMatch(/Path=\//i);
      expect(response.headers.get("set-cookie")).toMatch(/Max-Age=/i);
      expect(response.headers.get("set-cookie")).not.toMatch(/Secure/i);
      expect(
        (await fetch(`${origin}${allowedRoute}`, { headers: { cookie } }))
          .status,
      ).toBe(200);
      expect(
        (await fetch(`${origin}${deniedRoute}`, { headers: { cookie } }))
          .status,
      ).toBe(403);
    },
  );
  it("rejects invalid, missing and malformed credentials", async () => {
    const origin = await api();
    expect(
      (await login(origin, "PRESCRIBER", "incorrect-password")).status,
    ).toBe(401);
    const missing = await fetch(`${origin}/auth/demo/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webOrigin },
      body: JSON.stringify({ account: "PRESCRIBER" }),
    });
    expect(missing.status).toBe(400);
    const invalid = await fetch(`${origin}/auth/demo/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webOrigin },
      body: JSON.stringify({
        account: "ADMIN",
        password: "x",
        role: "PRESCRIBER",
      }),
    });
    expect(invalid.status).toBe(400);
    expect((await login(origin, "PHARMACIST", prescriberPassword)).status).toBe(
      401,
    );
  });
  it("denies missing sessions and ignores body, query and header role spoofing", async () => {
    const origin = await api();
    expect((await fetch(`${origin}/auth/demo/prescriber-only`)).status).toBe(
      401,
    );
    const prescriber = await login(origin, "PRESCRIBER", prescriberPassword);
    const cookie = sessionCookie(prescriber);
    const { csrfToken } = (await prescriber.json()) as { csrfToken: string };
    const spoofedPost = await fetch(
      `${origin}/auth/demo/pharmacist-only?role=PHARMACIST`,
      {
        method: "POST",
        headers: {
          cookie,
          origin: webOrigin,
          "x-medora-csrf": csrfToken,
          "x-medora-role": "PHARMACIST",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          role: "PHARMACIST",
          username: "demo-pharmacist",
        }),
      },
    );
    expect(spoofedPost.status).toBe(403);
    expect(
      (
        await fetch(`${origin}/auth/demo/pharmacist-only?role=PHARMACIST`, {
          headers: { "x-medora-role": "PHARMACIST" },
        })
      ).status,
    ).toBe(401);
  });
  it("invalidates sessions on logout and reports expired sessions", async () => {
    const origin = await api();
    const loginResponse = await login(origin, "PRESCRIBER", prescriberPassword);
    const cookie = sessionCookie(loginResponse);
    const { csrfToken } = (await loginResponse.json()) as { csrfToken: string };
    const logout = await fetch(`${origin}/auth/demo/logout`, {
      method: "POST",
      headers: { cookie, origin: webOrigin, "x-medora-csrf": csrfToken },
    });
    expect(logout.status).toBe(204);
    expect(
      (await fetch(`${origin}/auth/demo/session`, { headers: { cookie } }))
        .status,
    ).toBe(401);
    let now = 1_700_000_000_000;
    const service = new DemoAuthService(
      {
        nodeEnv: "development",
        enabled: true,
        sessionSecret,
        sessionTtlSeconds: 60,
        prescriberUsername: "demo-prescriber",
        prescriberPasswordHash: base.MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH,
        pharmacistUsername: "demo-pharmacist",
        pharmacistPasswordHash: base.MEDORA_DEMO_PHARMACIST_PASSWORD_HASH,
      },
      () => now,
    );
    const session = (await service.login("PRESCRIBER", prescriberPassword))!;
    const request = {
      headers: { cookie: session.cookie.split(";")[0] },
    } as Request;
    expect(service.identityFromRequest(request)?.role).toBe("PRESCRIBER");
    now += 61_000;
    expect(service.identityFromRequest(request)).toBeNull();
  });
  it("rejects missing or incorrect Origin and CSRF values on state-changing routes", async () => {
    const origin = await api();
    const response = await login(origin, "PRESCRIBER", prescriberPassword);
    const cookie = sessionCookie(response);
    const { csrfToken } = (await response.json()) as { csrfToken: string };
    const missingOrigin = await fetch(`${origin}/auth/demo/prescriber-only`, {
      method: "POST",
      headers: { cookie, "x-medora-csrf": csrfToken },
    });
    expect(missingOrigin.status).toBe(403);
    const invalidCsrf = await fetch(`${origin}/auth/demo/prescriber-only`, {
      method: "POST",
      headers: { cookie, origin: webOrigin, "x-medora-csrf": "forged" },
    });
    expect(invalidCsrf.status).toBe(403);
    const invalidOrigin = await fetch(`${origin}/auth/demo/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://attacker.example",
      },
      body: JSON.stringify({
        account: "PRESCRIBER",
        password: prescriberPassword,
      }),
    });
    expect(invalidOrigin.status).toBe(403);
  });
  it("limits attempts independently by account and client and expires limits", () => {
    let now = 10_000;
    const accountLimiter = new DemoLoginRateLimiter(() => now, 1_000, 2, 100);
    expect(accountLimiter.consume("PRESCRIBER", "client-a")).toBeNull();
    expect(accountLimiter.consume("PRESCRIBER", "client-b")).toBeNull();
    expect(accountLimiter.consume("PRESCRIBER", "client-c")).toBeGreaterThan(0);
    const clientLimiter = new DemoLoginRateLimiter(() => now, 1_000, 100, 2);
    expect(clientLimiter.consume("PRESCRIBER", "client-a")).toBeNull();
    expect(clientLimiter.consume("PHARMACIST", "client-a")).toBeNull();
    expect(clientLimiter.consume("PRESCRIBER", "client-a")).toBeGreaterThan(0);
    now += 1_001;
    expect(clientLimiter.consume("PRESCRIBER", "client-a")).toBeNull();
  });
  it("returns a generic rate-limit response after repeated credential failures", async () => {
    const origin = await api();
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await login(origin, "PRESCRIBER", "wrong-password");
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "INVALID_CREDENTIALS" });
    }
    const limited = await login(origin, "PRESCRIBER", prescriberPassword);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(await limited.json()).toEqual({
      error: "LOGIN_TEMPORARILY_BLOCKED",
    });
  });
  it("rejects malformed, forged and duplicate-name invalid session cookies", async () => {
    const origin = await api();
    const loginResponse = await login(origin, "PRESCRIBER", prescriberPassword);
    const validCookie = sessionCookie(loginResponse);
    const malformed = await fetch(`${origin}/auth/demo/session`, {
      headers: { cookie: "medora_demo_session=%ZZ" },
    });
    expect(malformed.status).toBe(401);
    const tokenValue = validCookie.slice(validCookie.indexOf("=") + 1);
    const [rawToken, signature] = tokenValue.split(".");
    const forgedSignature = `${signature?.[0] === "a" ? "b" : "a"}${signature?.slice(1)}`;
    const forgedValue = `${rawToken}.${forgedSignature}`;
    const forged = await fetch(`${origin}/auth/demo/session`, {
      headers: { cookie: `medora_demo_session=${forgedValue}` },
    });
    expect(forged.status).toBe(401);
    const duplicateInvalidLast = await fetch(`${origin}/auth/demo/session`, {
      headers: { cookie: `${validCookie}; medora_demo_session=forged.invalid` },
    });
    expect(duplicateInvalidLast.status).toBe(401);
    const duplicateValidLast = await fetch(`${origin}/auth/demo/session`, {
      headers: { cookie: `medora_demo_session=forged.invalid; ${validCookie}` },
    });
    expect(duplicateValidLast.status).toBe(401);
    const malformedThenValid = await fetch(`${origin}/auth/demo/session`, {
      headers: {
        cookie: `medora_demo_session=%ZZ; ${validCookie}`,
      },
    });
    expect(malformedThenValid.status).toBe(401);
  });
  it.each([
    {
      config: { ...base, NODE_ENV: "production" as const },
      label: "production",
    },
    {
      config: { ...base, MEDORA_DEMO_AUTH_ENABLED: false },
      label: "disabled flag",
    },
  ])(
    "fails closed when simulated authentication is unavailable ($label)",
    async ({ config }) => {
      const origin = await api(config);
      expect(
        (await login(origin, "PRESCRIBER", prescriberPassword)).status,
      ).toBe(404);
      expect((await fetch(`${origin}/auth/demo/session`)).status).toBe(404);
    },
  );
  it("fails closed when the explicit enable flag is absent", () => {
    const service = new DemoAuthService({
      nodeEnv: "development",
      enabled: false,
      sessionSecret,
      prescriberUsername: "demo-prescriber",
      prescriberPasswordHash: base.MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH,
      pharmacistUsername: "demo-pharmacist",
      pharmacistPasswordHash: base.MEDORA_DEMO_PHARMACIST_PASSWORD_HASH,
    });
    expect(service.isEnabled()).toBe(false);
  });
  it("fails closed when enabled but session secret or credential hashes are missing", () => {
    expect(
      new DemoAuthService({
        nodeEnv: "development",
        enabled: true,
      }).isEnabled(),
    ).toBe(false);
  });
  it("fails closed without explicit development mode or on a non-loopback host", () => {
    expect(
      new DemoAuthService({
        nodeEnv: undefined,
        enabled: true,
        apiHost: "127.0.0.1",
        sessionSecret,
        prescriberUsername: "demo-prescriber",
        prescriberPasswordHash: prescriberHash,
        pharmacistUsername: "demo-pharmacist",
        pharmacistPasswordHash: pharmacistHash,
      }).isEnabled(),
    ).toBe(false);
    expect(
      new DemoAuthService({
        nodeEnv: "development",
        enabled: true,
        apiHost: "0.0.0.0",
        sessionSecret,
        prescriberUsername: "demo-prescriber",
        prescriberPasswordHash: prescriberHash,
        pharmacistUsername: "demo-pharmacist",
        pharmacistPasswordHash: pharmacistHash,
      }).isEnabled(),
    ).toBe(false);
  });
});
