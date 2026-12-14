import { randomUUID, createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { SYNTHETIC_EXTRACTION } from "@medora/contracts";
import { openDatabase } from "./database.js";
import { FilesystemImageStorage } from "./image-storage.js";
import { PrescriptionProcessingService } from "./prescription-processing-service.js";
import { PrescriptionRepository } from "./repositories.js";

const databases: ReturnType<typeof openDatabase>[] = [];
const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  return Promise.all(
    temporaryDirectories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function setup(run: (attempt: number) => Promise<unknown>) {
  const db = openDatabase(":memory:");
  databases.push(db);
  const repository = new PrescriptionRepository(db);
  const root = await mkdtemp(join(tmpdir(), "medora-repository-test-"));
  temporaryDirectories.push(root);
  const storage = new FilesystemImageStorage(root);
  const bytes = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  let attempt = 0;
  const service = new PrescriptionProcessingService(
    repository,
    storage,
    async () => run(++attempt),
    {
      ocrProvider: "synthetic-ocr",
      extractionProvider: "synthetic-gemini",
      model: "synthetic-model",
    },
  );
  return {
    db,
    repository,
    storage,
    bytes,
    service,
    process: () =>
      service.createAndProcess({
        image: bytes,
        mimeType: "image/png",
        expectedSha256: createHash("sha256").update(bytes).digest("hex"),
      }),
  };
}

function pipeline() {
  return {
    imageQuality: {
      width: 1200,
      height: 900,
      format: "png",
      bytes: 1,
      blurVariance: 1,
      contrastStandardDeviation: 1,
      warnings: [],
    },
    ocr: {
      provider: "synthetic-ocr",
      text: "synthetic source",
      pages: [
        {
          page: 1,
          text: "synthetic source",
          width: 1200,
          height: 900,
          words: [],
          unreadableRegions: [],
        },
      ],
    },
    validation: {
      overallStatus: "ABSTAINED",
      eligibleForProfessionalReview: false,
      flaggedFields: [],
      requiredNextAction: "CORRECT_OR_RECAPTURE_SOURCE",
      extraction: SYNTHETIC_EXTRACTION,
    },
  };
}

describe("prescription persistence and versioning", () => {
  it("persists an abstention as an immutable version with OCR provenance and system audit", async () => {
    const ctx = await setup(async () => pipeline());
    const result = await ctx.process();
    const detail = ctx.repository.detail(result.prescriptionId)!;
    expect(result.state).toBe("ABSTAINED");
    expect(detail.prescription.state).toBe("ABSTAINED");
    expect(detail.currentVersion?.versionNumber).toBe(1);
    expect(detail.currentVersion?.snapshot.ocr.pages[0]?.page).toBe(1);
    expect(detail.currentVersion?.snapshot.validation.extraction).toEqual(
      SYNTHETIC_EXTRACTION,
    );
    expect(ctx.repository.auditEvents.retrieve(result.prescriptionId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actorId: "MEDORA_SYSTEM",
          eventType: "PROCESSING_SUCCEEDED",
        }),
      ]),
    );
    expect(() =>
      ctx.db
        .prepare("UPDATE prescription_versions SET version_number=9 WHERE id=?")
        .run(result.versionId),
    ).toThrow(/immutable/i);
    expect(() =>
      ctx.db
        .prepare("DELETE FROM audit_events WHERE prescription_id=?")
        .run(result.prescriptionId),
    ).toThrow(/append-only/i);
  });

  it("rolls back version, pointer, success attempt and audit together on a failed commit", async () => {
    const databaseRef: { db?: ReturnType<typeof openDatabase> } = {};
    const ctx = await setup(async () => {
      databaseRef.db!.exec(
        "CREATE TRIGGER reject_success_audit BEFORE INSERT ON audit_events WHEN NEW.event_type='PROCESSING_SUCCEEDED' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;",
      );
      return pipeline();
    });
    databaseRef.db = ctx.db;
    await expect(ctx.process()).rejects.toMatchObject({
      name: "PrescriptionProcessingFailure",
      errorCode: "PERSISTENCE_FAILED",
    });
    const row = ctx.db.prepare("SELECT id FROM prescriptions").get() as {
      id: string;
    };
    const detail = ctx.repository.detail(row.id)!;
    expect(detail.prescription.state).toBe("PROCESSING_FAILED");
    expect(detail.prescription.currentVersionId).toBeNull();
    expect(detail.currentVersion).toBeNull();
    expect(detail.prescription.attempts[0]?.outcome).toBe("FAILED");
    expect(ctx.repository.versions.list(row.id)).toHaveLength(0);
    expect(ctx.repository.auditEvents.retrieve(row.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "PROCESSING_FAILED",
          actorId: "MEDORA_SYSTEM",
        }),
      ]),
    );
  });

  it("stores technical failures without creating a version, and explicit retry reuses the record", async () => {
    const ctx = await setup(async (attempt) => {
      if (attempt < 3) throw new Error("synthetic provider failure");
      return pipeline();
    });
    await expect(ctx.process()).rejects.toMatchObject({
      name: "PrescriptionProcessingFailure",
    });
    const record = ctx.db.prepare("SELECT id FROM prescriptions").get() as {
      id: string;
    };
    const failed = ctx.repository.detail(record.id)!;
    expect(failed.prescription.state).toBe("PROCESSING_FAILED");
    expect(failed.currentVersion).toBeNull();
    expect(failed.prescription.attempts).toHaveLength(1);
    expect(failed.prescription.attempts[0]?.outcome).toBe("FAILED");
    await expect(ctx.service.retry(record.id, 0)).rejects.toMatchObject({
      name: "PrescriptionProcessingFailure",
    });
    expect(
      ctx.repository.detail(record.id)?.prescription.attempts,
    ).toHaveLength(2);
    const retried = await ctx.service.retry(record.id, 0);
    expect(retried.prescriptionId).toBe(record.id);
    expect(retried.versionNumber).toBe(1);
    const detail = ctx.repository.detail(record.id)!;
    expect(detail.prescription.attempts).toHaveLength(3);
    expect(detail.prescription.attempts.map((a) => a.attemptNumber)).toEqual([
      1, 2, 3,
    ]);
    expect(
      ctx.repository.versions.list(record.id).map((v) => v.versionNumber),
    ).toEqual([1]);
  });

  it("allows only one concurrent retry for a failed record", async () => {
    const ctx = await setup(async (attempt) => {
      if (attempt === 1) throw new Error("synthetic provider failure");
      await new Promise((resolve) => setTimeout(resolve, 25));
      return pipeline();
    });
    await expect(ctx.process()).rejects.toThrow();
    const row = ctx.db.prepare("SELECT id FROM prescriptions").get() as {
      id: string;
    };
    const results = await Promise.allSettled([
      ctx.service.retry(row.id, 0),
      ctx.service.retry(row.id, 0),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(ctx.repository.detail(row.id)?.prescription.attempts).toHaveLength(
      2,
    );
    expect(ctx.repository.versions.list(row.id)).toHaveLength(1);
  });

  it("reopens persistent records after an API restart and retries the same image", async () => {
    const directory = await mkdtemp(join(tmpdir(), "medora-restart-test-"));
    temporaryDirectories.push(directory);
    const dbPath = join(directory, "medora.sqlite");
    const db = openDatabase(dbPath);
    databases.push(db);
    const repository = new PrescriptionRepository(db);
    const storage = new FilesystemImageStorage(join(directory, "images"));
    const bytes = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const failedService = new PrescriptionProcessingService(
      repository,
      storage,
      async () => {
        throw new Error("synthetic provider unavailable");
      },
      {
        ocrProvider: "synthetic-ocr",
        extractionProvider: "synthetic-gemini",
        model: "synthetic-model",
      },
    );
    await expect(
      failedService.createAndProcess({
        image: bytes,
        mimeType: "image/png",
        expectedSha256: digest,
      }),
    ).rejects.toThrow();
    const row = db.prepare("SELECT id FROM prescriptions").get() as {
      id: string;
    };
    db.close();
    databases.splice(databases.indexOf(db), 1);
    const reopened = openDatabase(dbPath);
    databases.push(reopened);
    const reopenedRepository = new PrescriptionRepository(reopened);
    const retryService = new PrescriptionProcessingService(
      reopenedRepository,
      storage,
      async () => pipeline(),
      {
        ocrProvider: "synthetic-ocr",
        extractionProvider: "synthetic-gemini",
        model: "synthetic-model",
      },
    );
    const retry = await retryService.retry(row.id, 0);
    expect(retry.prescriptionId).toBe(row.id);
    expect(
      reopenedRepository
        .detail(row.id)
        ?.prescription.attempts.map((attempt) => attempt.outcome),
    ).toEqual(["FAILED", "SUCCEEDED"]);
  });

  it("rejects stale retries and enforces parent and version uniqueness", async () => {
    const ctx = await setup(async () => pipeline());
    const result = await ctx.process();
    await expect(ctx.service.retry(result.prescriptionId, 0)).rejects.toThrow();
    expect(() =>
      ctx.db
        .prepare(
          "INSERT INTO prescription_versions (id,prescription_id,version_number,parent_version_id,origin,pipeline_snapshot_json,provider_metadata_json,engine_metadata_json,creator_id,creator_type,created_at,synthetic) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)",
        )
        .run(
          randomUUID(),
          result.prescriptionId,
          1,
          null,
          "AI_EXTRACTION",
          "{}",
          "{}",
          "{}",
          "MEDORA_SYSTEM",
          "SYSTEM",
          new Date().toISOString(),
        ),
    ).toThrow();
    expect(() =>
      ctx.db
        .prepare("UPDATE prescriptions SET synthetic=0 WHERE id=?")
        .run(result.prescriptionId),
    ).toThrow();
    const otherPrescriptionId = randomUUID();
    const timestamp = new Date().toISOString();
    expect(() =>
      ctx.db
        .prepare(
          "INSERT INTO prescriptions (id,state,current_version_id,synthetic,created_at,updated_at) VALUES (?,'NEEDS_REVIEW',?,1,?,?)",
        )
        .run(otherPrescriptionId, result.versionId, timestamp, timestamp),
    ).toThrow(/current version must belong/i);
    ctx.db
      .prepare(
        "INSERT INTO prescriptions (id,state,current_version_id,synthetic,created_at,updated_at) VALUES (?,'UPLOADED',NULL,1,?,?)",
      )
      .run(otherPrescriptionId, timestamp, timestamp);
    expect(() =>
      ctx.db
        .prepare(
          "INSERT INTO prescription_versions (id,prescription_id,version_number,parent_version_id,origin,pipeline_snapshot_json,provider_metadata_json,engine_metadata_json,creator_id,creator_type,created_at,synthetic) VALUES (?,?,1,?,'AI_EXTRACTION','{}','{}','{}','MEDORA_SYSTEM','SYSTEM',?,1)",
        )
        .run(randomUUID(), otherPrescriptionId, result.versionId, timestamp),
    ).toThrow();
  });
});
