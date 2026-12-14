import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  SYNTHETIC_EXTRACTION,
  type ClarificationSubmissionResult,
} from "@medora/contracts";
import type { OcrProvider } from "@medora/providers";
import { createApiApp } from "./app.js";
import { hashDemoPassword } from "./demo-auth.js";
import { openDatabase } from "./database.js";
import { FilesystemImageStorage } from "./image-storage.js";
import { PrescriptionProcessingService } from "./prescription-processing-service.js";
import { PrescriptionClarificationService } from "./prescription-clarification-service.js";
import { PharmacistReviewService } from "./pharmacist-review-service.js";
import { DispensingVerificationService } from "./dispensing-verification-service.js";
import { PrescriptionRepository } from "./repositories.js";
import { processPrescriptionImage } from "./prescription-pipeline.js";

const servers: Server[] = [];
const dirs: string[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
const testSessionSecret = "synthetic-test-session-secret-32-chars-min";
const testWebOrigin = "http://127.0.0.1:5173";
const testPasswordHash = await hashDemoPassword("synthetic-api-test-password");
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
  for (const db of databases.splice(0)) db.close();
});

const ocr: OcrProvider = {
  extractText: async () => ({
    provider: "synthetic-test",
    text: "synthetic",
    pages: [
      {
        page: 1,
        text: "synthetic",
        width: 1200,
        height: 900,
        words: [],
        unreadableRegions: [],
      },
    ],
  }),
};
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "medora-api-"));
  dirs.push(dir);
  const bytes = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  const manifestPath = join(dir, "manifest.json");
  await writeFile(
    manifestPath,
    JSON.stringify([
      { sha256: createHash("sha256").update(bytes).digest("hex") },
    ]),
  );
  return { bytes, manifestPath };
}
async function request(
  config: Parameters<typeof createApiApp>[0],
  bytes: Buffer,
  options: {
    header?: boolean;
    authenticated?: boolean;
    account?: "PRESCRIBER" | "PHARMACIST";
    csrf?: boolean;
    filename?: string;
    mime?: string;
    injectFailure?: boolean | (() => boolean);
  } = {},
  manifestPath?: string,
) {
  const f = manifestPath ? { bytes, manifestPath } : await fixture();
  const db = openDatabase(":memory:");
  databases.push(db);
  const repository = new PrescriptionRepository(db);
  const imageStorage = new FilesystemImageStorage(
    join(dirname(f.manifestPath), `images-${servers.length}`),
  );
  const processingService = new PrescriptionProcessingService(
    repository,
    imageStorage,
    ({ image, mimeType, imageQuality }) =>
      processPrescriptionImage({
        image,
        mimeType,
        imageQuality,
        ocrProvider: ocr,
        geminiProvider: {
          extractPrescription: async () => {
            if (
              typeof options.injectFailure === "function"
                ? options.injectFailure()
                : options.injectFailure
            )
              throw new Error("mock provider fail");
            return SYNTHETIC_EXTRACTION;
          },
        },
      }),
    {
      ocrProvider: "synthetic-test-ocr",
      extractionProvider: "synthetic-test-gemini",
      model: "synthetic-test-model",
    },
  );
  const app = createApiApp(config, {
    manifestPath: f.manifestPath,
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
    throw new Error("No server address");
  const loginResponse =
    options.authenticated === false
      ? null
      : await fetch(`http://127.0.0.1:${address.port}/auth/demo/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: testWebOrigin,
          },
          body: JSON.stringify({
            account: options.account ?? "PRESCRIBER",
            password: "synthetic-api-test-password",
          }),
        });
  const cookie = loginResponse?.headers.get("set-cookie")?.split(";")[0] ?? "";
  const loginPayload = ((await loginResponse?.json().catch(() => ({}))) ??
    {}) as {
    csrfToken?: string;
  };
  const form = new FormData();
  form.append(
    "image",
    new Blob([new Uint8Array(bytes)], { type: options.mime ?? "image/png" }),
    options.filename ?? "fixture.png",
  );
  const response = await fetch(
    `http://127.0.0.1:${address.port}/synthetic/prescriptions/process`,
    {
      method: "POST",
      headers: {
        origin: testWebOrigin,
        cookie,
        ...(loginPayload.csrfToken && options.csrf !== false
          ? { "X-Medora-CSRF": loginPayload.csrfToken }
          : {}),
        ...(options.header ? { "X-Medora-Synthetic-Data": "true" } : {}),
      },
      body: form,
    },
  );
  return {
    response,
    body: (await response.json()) as Record<string, unknown> & {
      error?: string;
    },
    origin: `http://127.0.0.1:${address.port}`,
    cookie,
    csrfToken: loginPayload.csrfToken,
    repository,
    db,
    imageStorage,
    processingService,
  };
}
const allowed = {
  NODE_ENV: "development",
  ALLOW_SYNTHETIC_PROCESSING: true,
  ENABLE_GEMINI_FOR_SYNTHETIC_DATA: true,
  GEMINI_API_KEY: "synthetic-test",
  GEMINI_MODEL: "test",
  API_HOST: "127.0.0.1",
  WEB_ORIGIN: testWebOrigin,
  API_PORT: 3001,
  DATABASE_PATH: ":memory:",
  MEDORA_DEMO_AUTH_ENABLED: true,
  MEDORA_DEMO_SESSION_SECRET: testSessionSecret,
  MEDORA_DEMO_SESSION_TTL_SECONDS: 28800,
  MEDORA_DEMO_PRESCRIBER_USERNAME: "demo-prescriber",
  MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH: testPasswordHash,
  MEDORA_DEMO_PHARMACIST_USERNAME: "demo-pharmacist",
  MEDORA_DEMO_PHARMACIST_PASSWORD_HASH: testPasswordHash,
} as const;

describe("synthetic API route gates", () => {
  it("integrates upload, version-bound review and dispensing, then starts a clean new-version workflow", async () => {
    const { bytes, manifestPath } = await fixture();
    const p = await request(
      allowed,
      bytes,
      { header: true, account: "PHARMACIST" },
      manifestPath,
    );
    const id = String(p.body.prescriptionId),
      v1 = String(p.body.versionId);
    p.db
      .prepare("UPDATE prescriptions SET state='NEEDS_REVIEW' WHERE id=?")
      .run(id);
    const review = p.repository.pharmacistReviews.submit({
      prescriptionId: id,
      versionId: v1,
      actorId: "demo:demo-pharmacist",
      outcome: "REVIEWED",
      at: new Date().toISOString(),
    });
    expect(review.versionId).toBe(v1);
    const disp = p.repository.dispensingVerifications.submit({
      prescriptionId: id,
      versionId: v1,
      actorId: "demo:demo-pharmacist",
      outcome: "MATCH",
      product: {
        medicineName: "Synthetic item",
        manufacturer: "Synthetic maker",
        strength: "Synthetic strength",
        dosageForm: "Synthetic form",
        quantity: "Synthetic quantity",
      },
      at: new Date().toISOString(),
    });
    expect(disp.versionId).toBe(v1);
    const changed = p.repository.detail(id)!.currentVersion!;
    const extraction = structuredClone(changed.snapshot.validation.extraction!);
    const field = extraction.medications[0]!.strength;
    field.value = "Synthetic prescriber clarification";
    field.uncertainty = "CLEAR";
    field.sources = [];
    field.confidence = null;
    field.alternatives = [];
    field.provenance = {
      kind: "PRESCRIBER_CONFIRMED",
      clarificationId: randomUUID(),
      actorId: "demo:demo-prescriber",
      identityMode: "SIMULATED",
      referenceStatus: "UNVERIFIED_REFERENCE",
      timestamp: new Date().toISOString(),
      evidenceType: "PRESCRIBER_CONFIRMATION",
    };
    const { validatePrescription } = await import("@medora/safety-engine");
    const validation = validatePrescription(extraction);
    const newId = randomUUID();
    const at = new Date().toISOString();
    const clarification = {
      id: randomUUID(),
      prescriptionId: id,
      baseVersionId: v1,
      resultingVersionId: newId,
      actorId: "demo:demo-prescriber",
      actorType: "PRESCRIBER" as const,
      identityMode: "SIMULATED" as const,
      operationType: "MISSING_OR_AMBIGUOUS" as const,
      reason: "Synthetic integration clarification.",
      changes: [
        {
          medicationIndex: 0,
          field: "strength" as const,
          proposedValue: "Synthetic prescriber clarification",
          previousValue: field.value,
          previousUncertainty: "MISSING" as const,
          provenance: "PRESCRIBER_CONFIRMED" as const,
        },
      ],
      evidenceType: "PRESCRIBER_CONFIRMATION" as const,
      supportingReferenceId: null,
      safetyOutcome: validation.overallStatus,
      createdAt: at,
    };
    // The review and dispensing remain attached only to v1; the new snapshot/version gets no inherited professional outcomes.
    p.db
      .prepare("UPDATE prescriptions SET state='NEEDS_REVIEW' WHERE id=?")
      .run(id);
    const result = p.repository.completeClarification({
      prescriptionId: id,
      expectedVersionId: v1,
      versionId: newId,
      snapshot: { ...changed.snapshot, validation },
      clarification,
      providerMetadata: changed.providerMetadata,
      engineMetadata: changed.engineMetadata,
      at,
    });
    expect(result.version.id).toBe(newId);
    expect(
      p.repository.pharmacistReviews
        .list(id)
        .filter((x) => x.versionId === newId),
    ).toHaveLength(0);
    expect(
      p.repository.dispensingVerifications
        .list(id)
        .filter((x) => x.versionId === newId),
    ).toHaveLength(0);
    expect(p.repository.pharmacistReviews.list(id)).toHaveLength(1);
    expect(p.repository.dispensingVerifications.list(id)).toHaveLength(1);
  });
  it("requires same-version REVIEWED status and atomically persists dispensing attestations", async () => {
    const { bytes, manifestPath } = await fixture();
    const pharmacist = await request(
      allowed,
      bytes,
      { header: true, account: "PHARMACIST" },
      manifestPath,
    );
    const id = String(pharmacist.body.prescriptionId),
      version = String(pharmacist.body.versionId);
    pharmacist.db
      .prepare("UPDATE prescriptions SET state='NEEDS_REVIEW' WHERE id=?")
      .run(id);
    const send = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(
        `${pharmacist.origin}/synthetic/prescriptions/${id}/dispensing-verifications`,
        {
          method: "POST",
          headers: {
            origin: testWebOrigin,
            cookie: pharmacist.cookie,
            "X-Medora-CSRF": pharmacist.csrfToken ?? "",
            "X-Medora-Synthetic-Data": "true",
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify(body),
        },
      );
    const payload = {
      expectedVersionId: version,
      outcome: "MISMATCH",
      reason: "Synthetic mismatch for test.",
      product: {
        medicineName: "Synthetic dispensed item",
        manufacturer: "Synthetic maker",
        strength: "Synthetic strength",
        dosageForm: "Synthetic form",
        quantity: "Synthetic quantity",
      },
    };
    expect((await send(payload)).status).toBe(409);
    pharmacist.repository.pharmacistReviews.submit({
      prescriptionId: id,
      versionId: version,
      actorId: "demo:demo-pharmacist",
      outcome: "REVIEWED",
      at: new Date().toISOString(),
    });
    expect((await send({ ...payload, reason: undefined })).status).toBe(400);
    expect(
      (await send(payload, { origin: "https://attacker.invalid" })).status,
    ).toBe(403);
    expect((await send(payload, { "X-Medora-CSRF": "bad" })).status).toBe(403);
    pharmacist.db.exec(
      "CREATE TRIGGER reject_dispense_audit BEFORE INSERT ON audit_events WHEN NEW.event_type='DISPENSING_VERIFICATION_RECORDED' BEGIN SELECT RAISE(ABORT,'audit failure'); END;",
    );
    expect((await send(payload)).status).toBe(500);
    expect(pharmacist.repository.dispensingVerifications.list(id)).toHaveLength(
      0,
    );
    pharmacist.db.exec("DROP TRIGGER reject_dispense_audit;");
    expect((await send(payload)).status).toBe(201);
    expect((await send(payload)).status).toBe(409);
    expect(pharmacist.repository.auditEvents.retrieve(id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "DISPENSING_VERIFICATION_RECORDED",
          actorType: "PHARMACIST",
        }),
      ]),
    );
    expect(() =>
      pharmacist.db
        .prepare(
          "UPDATE dispensing_verifications SET outcome='MATCH' WHERE prescription_id=?",
        )
        .run(id),
    ).toThrow(/immutable/i);
    expect(() =>
      pharmacist.db
        .prepare("DELETE FROM dispensing_verifications WHERE prescription_id=?")
        .run(id),
    ).toThrow(/immutable/i);
    const history = await fetch(
      `${pharmacist.origin}/synthetic/prescriptions/${id}/dispensing-verifications`,
      { headers: { cookie: pharmacist.cookie } },
    );
    expect(
      ((await history.json()) as { verifications: unknown[] }).verifications,
    ).toHaveLength(1);
  });
  it("secures pharmacist review, enforces version/state and records one immutable review", async () => {
    const { bytes, manifestPath } = await fixture();
    const pharmacist = await request(
      allowed,
      bytes,
      { header: true, account: "PHARMACIST" },
      manifestPath,
    );
    const id = String(pharmacist.body.prescriptionId),
      version = String(pharmacist.body.versionId);
    pharmacist.db
      .prepare("UPDATE prescriptions SET state='NEEDS_REVIEW' WHERE id=?")
      .run(id);
    const send = (
      record: typeof pharmacist,
      body: unknown,
      headers: Record<string, string> = {},
    ) =>
      fetch(
        `${record.origin}/synthetic/prescriptions/${id}/pharmacist-reviews`,
        {
          method: "POST",
          headers: {
            origin: testWebOrigin,
            cookie: record.cookie,
            "X-Medora-CSRF": record.csrfToken ?? "",
            "X-Medora-Synthetic-Data": "true",
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify(body),
        },
      );
    const payload = { expectedVersionId: version, outcome: "REVIEWED" };
    const prescriber = await request(
      allowed,
      bytes,
      { header: true, account: "PRESCRIBER" },
      manifestPath,
    );
    expect((await send(prescriber, payload)).status).toBe(403);
    expect(
      (await send(pharmacist, payload, { origin: "https://evil.invalid" }))
        .status,
    ).toBe(403);
    expect(
      (await send(pharmacist, payload, { "X-Medora-CSRF": "bad" })).status,
    ).toBe(403);
    expect(
      (await send(pharmacist, payload, { "X-Medora-Synthetic-Data": "false" }))
        .status,
    ).toBe(403);
    expect(
      (
        await send(pharmacist, {
          ...payload,
          actorId: "forged",
          role: "PHARMACIST",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send(pharmacist, {
          expectedVersionId: version,
          outcome: "UNABLE_TO_VERIFY",
        })
      ).status,
    ).toBe(400);
    expect(
      (await send(pharmacist, { ...payload, expectedVersionId: randomUUID() }))
        .status,
    ).toBe(409);
    expect((await send(pharmacist, payload)).status).toBe(201);
    expect((await send(pharmacist, payload)).status).toBe(409);
    const history = await fetch(
      `${pharmacist.origin}/synthetic/prescriptions/${id}/pharmacist-reviews`,
      { headers: { cookie: pharmacist.cookie } },
    );
    expect(
      ((await history.json()) as { reviews: unknown[] }).reviews,
    ).toHaveLength(1);
    expect(() =>
      pharmacist.db
        .prepare(
          "UPDATE pharmacist_reviews SET outcome='UNABLE_TO_VERIFY' WHERE prescription_id=?",
        )
        .run(id),
    ).toThrow(/immutable/i);
    expect(() =>
      pharmacist.db
        .prepare("DELETE FROM pharmacist_reviews WHERE prescription_id=?")
        .run(id),
    ).toThrow(/immutable/i);
  });
  it("requires a valid demo session and CSRF token in addition to synthetic gates", async () => {
    const { bytes, manifestPath } = await fixture();
    const anonymous = await request(
      allowed,
      bytes,
      { header: true, authenticated: false },
      manifestPath,
    );
    expect(anonymous.response.status).toBe(401);
    expect(anonymous.body.error).toBe("AUTHENTICATION_REQUIRED");
    const missingCsrf = await request(
      allowed,
      bytes,
      { header: true, csrf: false },
      manifestPath,
    );
    expect(missingCsrf.response.status).toBe(403);
    expect(missingCsrf.body.error).toBe("CSRF_VALIDATION_FAILED");
  });
  it("rejects when disabled, in production, or missing synthetic header", async () => {
    const { bytes, manifestPath } = await fixture();
    for (const config of [
      { ...allowed, ALLOW_SYNTHETIC_PROCESSING: false },
      { ...allowed, NODE_ENV: "production" as const },
    ]) {
      const { response } = await request(
        config,
        bytes,
        { header: true },
        manifestPath,
      );
      expect(response.status).toBe(403);
    }
    const { response, body } = await request(allowed, bytes, {}, manifestPath);
    expect(response.status).toBe(403);
    expect(body.error).toBe("SYNTHETIC_PROCESSING_DISABLED");
  });
  it("requires Gemini configuration before accepting an upload", async () => {
    const { bytes, manifestPath } = await fixture();
    const noGeminiKey = { ...allowed };
    Reflect.deleteProperty(noGeminiKey, "GEMINI_API_KEY");
    const { response } = await request(
      noGeminiKey,
      bytes,
      { header: true },
      manifestPath,
    );
    expect(response.status).toBe(503);
  });
  it("accepts only the manifest SHA-256 fixture and returns validated safety output", async () => {
    const { bytes, manifestPath } = await fixture();
    const accepted = await request(
      allowed,
      bytes,
      { header: true },
      manifestPath,
    );
    expect(accepted.response.status).toBe(201);
    expect(
      (accepted.body.result as { validation?: { overallStatus: string } })
        .validation?.overallStatus,
    ).toBe("ABSTAINED");
    const rejected = await request(
      allowed,
      Buffer.from("not allowlisted"),
      { header: true },
      manifestPath,
    );
    expect(rejected.response.status).toBe(400);
    expect(rejected.body.error).toBe("IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET");
  });
  it("rejects a manifest-listed file whose image bytes cannot be decoded", async () => {
    const dir = await mkdtemp(join(tmpdir(), "medora-api-invalid-"));
    dirs.push(dir);
    const bytes = Buffer.from("not really a png");
    const manifestPath = join(dir, "manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify([
        { sha256: createHash("sha256").update(bytes).digest("hex") },
      ]),
    );
    const result = await request(
      allowed,
      bytes,
      { header: true },
      manifestPath,
    );
    expect(result.response.status).toBe(422);
    expect(result.body.error).toBe("IMAGE_DECODE_FAILED");
  });
  it("rejects oversized files and unsupported MIME types", async () => {
    const { bytes, manifestPath } = await fixture();
    const large = Buffer.alloc(8 * 1024 * 1024 + 1);
    const result = await request(
      allowed,
      large,
      { header: true },
      manifestPath,
    );
    expect(result.response.status).toBe(413);
    expect(result.body.error).toBe("IMAGE_TOO_LARGE");
    const invalid = await request(
      allowed,
      bytes,
      { header: true, mime: "application/pdf", filename: "sample.pdf" },
      manifestPath,
    );
    expect(invalid.response.status).toBe(400);
  });
  it("returns a generic processing error when a provider fails", async () => {
    const { bytes, manifestPath } = await fixture();
    const result = await request(
      allowed,
      bytes,
      { header: true, injectFailure: true },
      manifestPath,
    );
    expect(result.response.status).toBe(502);
    expect(result.body.error).toBe("PRESCRIPTION_PROCESSING_FAILED");
    expect(result.body.state).toBe("PROCESSING_FAILED");
  });

  it("retrieves persisted snapshots and original bytes only with a demo session", async () => {
    const { bytes, manifestPath } = await fixture();
    const created = await request(
      allowed,
      bytes,
      { header: true },
      manifestPath,
    );
    const id = String(created.body.prescriptionId);
    const detail = await fetch(
      `${created.origin}/synthetic/prescriptions/${id}`,
      {
        headers: { cookie: created.cookie },
      },
    );
    expect(detail.status).toBe(200);
    expect(
      (
        (await detail.json()) as {
          currentVersion: {
            snapshot: { validation: { overallStatus: string } };
          };
        }
      ).currentVersion.snapshot.validation.overallStatus,
    ).toBe("ABSTAINED");
    const versionHistory = await fetch(
      `${created.origin}/synthetic/prescriptions/${id}/versions`,
      {
        headers: { cookie: created.cookie },
      },
    );
    expect(versionHistory.status).toBe(200);
    const versions = (await versionHistory.json()) as {
      versions: Array<{ versionNumber: number }>;
    };
    expect(versions.versions.map((version) => version.versionNumber)).toEqual([
      1,
    ]);
    const imageResponse = await fetch(
      `${created.origin}/synthetic/prescriptions/${id}/images/${created.body.imageAssetId}`,
      {
        headers: { cookie: created.cookie },
      },
    );
    expect(imageResponse.status).toBe(200);
    expect(Buffer.from(await imageResponse.arrayBuffer())).toEqual(bytes);
    expect(
      (await fetch(`${created.origin}/synthetic/prescriptions/${id}`)).status,
    ).toBe(401);
  });

  it("retries a failed synthetic record in place and preserves failed attempt history", async () => {
    const { bytes, manifestPath } = await fixture();
    let calls = 0;
    const failed = await request(
      allowed,
      bytes,
      {
        header: true,
        injectFailure: () => ++calls === 1,
      },
      manifestPath,
    );
    expect(failed.response.status).toBe(502);
    const id = String(failed.body.prescriptionId);
    const missingSyntheticHeader = await fetch(
      `${failed.origin}/synthetic/prescriptions/${id}/retry`,
      {
        method: "POST",
        headers: {
          origin: testWebOrigin,
          cookie: failed.cookie,
          "X-Medora-CSRF": failed.csrfToken ?? "",
          "content-type": "application/json",
        },
        body: JSON.stringify({ expectedVersionNumber: 0 }),
      },
    );
    expect(missingSyntheticHeader.status).toBe(403);
    const retry = await fetch(
      `${failed.origin}/synthetic/prescriptions/${id}/retry`,
      {
        method: "POST",
        headers: {
          origin: testWebOrigin,
          cookie: failed.cookie,
          "X-Medora-CSRF": failed.csrfToken ?? "",
          "X-Medora-Synthetic-Data": "true",
          "content-type": "application/json",
        },
        body: JSON.stringify({ expectedVersionNumber: 0 }),
      },
    );
    expect(retry.status).toBe(200);
    const result = (await retry.json()) as {
      prescriptionId: string;
      versionNumber: number;
    };
    expect(result.prescriptionId).toBe(id);
    expect(result.versionNumber).toBe(1);
    const detail = await fetch(
      `${failed.origin}/synthetic/prescriptions/${id}`,
      {
        headers: { cookie: failed.cookie },
      },
    );
    const persisted = (await detail.json()) as {
      prescription: { attempts: Array<{ outcome: string }> };
    };
    expect(
      persisted.prescription.attempts.map((attempt) => attempt.outcome),
    ).toEqual(["FAILED", "SUCCEEDED"]);
  });

  it("persists prescriber clarification as a new provenance-aware version and retains abstention", async () => {
    const { bytes, manifestPath } = await fixture();
    const created = await request(
      allowed,
      bytes,
      { header: true },
      manifestPath,
    );
    const id = String(created.body.prescriptionId);
    const baseVersionId = String(created.body.versionId);
    const response = await fetch(
      `${created.origin}/synthetic/prescriptions/${id}/clarifications`,
      {
        method: "POST",
        headers: {
          origin: testWebOrigin,
          cookie: created.cookie,
          "X-Medora-CSRF": created.csrfToken ?? "",
          "X-Medora-Synthetic-Data": "true",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          expectedVersionId: baseVersionId,
          operationType: "MISSING_OR_AMBIGUOUS",
          reason: "Synthetic prescriber confirmation for fixture testing.",
          evidenceType: "PRESCRIBER_CONFIRMATION",
          supportingReferenceId: "synthetic-evidence-1",
          changes: ["strength", "dose", "frequency", "duration"].map(
            (field) => ({
              medicationIndex: 0,
              field,
              proposedValue: `SYNTHETIC ${field.toUpperCase()}`,
            }),
          ),
        }),
      },
    );
    expect(response.status).toBe(201);
    const result = (await response.json()) as ClarificationSubmissionResult;
    expect(result.state).toBe("ABSTAINED");
    expect(result.version).toMatchObject({
      origin: "PROFESSIONAL_REVISION",
      creatorId: "demo:demo-prescriber",
      creatorType: "PRESCRIBER",
      versionNumber: 2,
      parentVersionId: baseVersionId,
    });
    expect(
      result.version.snapshot.validation.extraction?.medications[0]?.strength,
    ).toMatchObject({
      value: "SYNTHETIC STRENGTH",
      confidence: null,
      sources: [],
      provenance: { kind: "PRESCRIBER_CONFIRMED", identityMode: "SIMULATED" },
    });
    expect(result.clarification.actorId).toBe("demo:demo-prescriber");
    expect(result.clarification.changes[0]?.previousValue).toBeNull();
    expect(
      created.repository.versions.list(id)[0]?.snapshot.validation.extraction
        ?.medications[0]?.strength.value,
    ).toBeNull();
    expect(created.repository.auditEvents.retrieve(id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actorId: "demo:demo-prescriber",
          actorType: "PRESCRIBER",
          eventType: "PRESCRIBER_CLARIFICATION_RECORDED",
        }),
      ]),
    );
    const history = await fetch(
      `${created.origin}/synthetic/prescriptions/${id}/clarifications`,
      { headers: { cookie: created.cookie } },
    );
    expect(history.status).toBe(200);
    expect(
      ((await history.json()) as { clarifications: unknown[] }).clarifications,
    ).toHaveLength(1);
  });

  it("enforces prescriber role, authentication, Origin, CSRF, synthetic gates and strict payloads", async () => {
    const { bytes, manifestPath } = await fixture();
    const prescriber = await request(
      allowed,
      bytes,
      { header: true },
      manifestPath,
    );
    const id = String(prescriber.body.prescriptionId);
    const payload = {
      expectedVersionId: String(prescriber.body.versionId),
      operationType: "MISSING_OR_AMBIGUOUS",
      reason: "Synthetic test reason.",
      evidenceType: "PRESCRIBER_CONFIRMATION",
      changes: [
        {
          medicationIndex: 0,
          field: "strength",
          proposedValue: "SYNTHETIC VALUE",
        },
      ],
    };
    const post = (
      record: Awaited<ReturnType<typeof request>>,
      headers: Record<string, string> = {},
      body: unknown = payload,
    ) =>
      fetch(`${record.origin}/synthetic/prescriptions/${id}/clarifications`, {
        method: "POST",
        headers: {
          origin: testWebOrigin,
          cookie: record.cookie,
          "X-Medora-CSRF": record.csrfToken ?? "",
          "X-Medora-Synthetic-Data": "true",
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const pharmacist = await request(
      allowed,
      bytes,
      { header: true, account: "PHARMACIST" },
      manifestPath,
    );
    expect((await post(pharmacist)).status).toBe(403);
    const anonymous = await request(
      allowed,
      bytes,
      { header: true, authenticated: false },
      manifestPath,
    );
    expect((await post(anonymous)).status).toBe(401);
    expect(
      (await post(prescriber, { origin: "https://attacker.example" })).status,
    ).toBe(403);
    expect((await post(prescriber, { origin: "" })).status).toBe(403);
    expect(
      (await post(prescriber, { "X-Medora-CSRF": "invalid" })).status,
    ).toBe(403);
    expect(
      (await post(prescriber, { "X-Medora-Synthetic-Data": "false" })).status,
    ).toBe(403);
    expect(
      (
        await post(
          prescriber,
          {},
          { ...payload, role: "PRESCRIBER", actorId: "spoofed" },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await post(
          prescriber,
          {},
          {
            ...payload,
            changes: [
              { medicationIndex: 0, field: "patientName", proposedValue: "x" },
            ],
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (await post(prescriber, {}, { ...payload, reason: "" })).status,
    ).toBe(400);
    expect(
      (await post(prescriber, {}, { ...payload, evidenceType: undefined }))
        .status,
    ).toBe(400);
    expect(
      (
        await post(
          prescriber,
          {},
          {
            ...payload,
            supportingReferenceId: "https://attacker.example/document",
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await post(
          prescriber,
          {},
          {
            ...payload,
            state: "APPROVED",
            versionNumber: 99,
            safetyOutcome: "READY_FOR_REVIEW",
            actorId: "forged",
            role: "PRESCRIBER",
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await post(
          prescriber,
          {},
          {
            ...payload,
            expectedVersionId: "d8b563d1-2d38-43fe-aeb0-df3f17c7a8f5",
          },
        )
      ).status,
    ).toBe(409);
    const concurrent = await Promise.all([post(prescriber), post(prescriber)]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
  });
});
