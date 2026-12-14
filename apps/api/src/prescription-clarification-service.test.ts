import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  SYNTHETIC_EXTRACTION,
  type DemoIdentity,
  type PipelineResponse,
  type ClarificationSubmission,
} from "@medora/contracts";
import { validatePrescription } from "@medora/safety-engine";
import { openDatabase } from "./database.js";
import { FilesystemImageStorage } from "./image-storage.js";
import { PrescriptionProcessingService } from "./prescription-processing-service.js";
import { PrescriptionClarificationService } from "./prescription-clarification-service.js";
import { PrescriptionRepository } from "./repositories.js";

const databases: ReturnType<typeof openDatabase>[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const actor: DemoIdentity = {
  username: "demo-prescriber",
  role: "PRESCRIBER",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  demo: true,
};

function initialSnapshot(): PipelineResponse {
  const extraction = structuredClone(SYNTHETIC_EXTRACTION);
  return {
    imageQuality: {
      width: 1200,
      height: 900,
      format: "png",
      bytes: 1,
      blurVariance: 500,
      contrastStandardDeviation: 40,
      warnings: [],
    },
    ocr: {
      provider: "synthetic-ocr",
      text: "SYNTHETIC FIXTURE",
      pages: [
        {
          page: 1,
          text: "SYNTHETIC FIXTURE",
          width: 1200,
          height: 900,
          words: [],
          unreadableRegions: [],
        },
      ],
    },
    validation: validatePrescription(extraction),
  };
}

const submission = (
  expectedVersionId: string,
  changes: ClarificationSubmission["changes"],
): ClarificationSubmission => ({
  expectedVersionId,
  operationType: "MISSING_OR_AMBIGUOUS",
  reason: "Synthetic evidence-backed clarification used by automated tests.",
  evidenceType: "PRESCRIBER_CONFIRMATION",
  changes,
});

async function setup(
  pipeline: () => Promise<unknown> = async () => initialSnapshot(),
) {
  const directory = await mkdtemp(join(tmpdir(), "medora-clarification-test-"));
  directories.push(directory);
  const db = openDatabase(join(directory, "medora.sqlite"));
  databases.push(db);
  const repository = new PrescriptionRepository(db);
  const storage = new FilesystemImageStorage(join(directory, "images"));
  const processor = new PrescriptionProcessingService(
    repository,
    storage,
    async () => pipeline(),
    {
      ocrProvider: "synthetic-ocr",
      extractionProvider: "synthetic-model",
      model: "synthetic-model",
    },
  );
  const bytes = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  let result: { prescriptionId: string; versionId: string };
  try {
    result = await processor.createAndProcess({
      image: bytes,
      mimeType: "image/png",
      expectedSha256: createHash("sha256").update(bytes).digest("hex"),
    });
  } catch {
    const row = db.prepare("SELECT id FROM prescriptions").get() as {
      id: string;
    };
    result = { prescriptionId: row.id, versionId: randomUUID() };
  }
  return {
    db,
    repository,
    result,
    service: new PrescriptionClarificationService(repository),
  };
}

describe("prescriber clarification service", () => {
  it("creates a professional revision, preserves its parent, and reaches review only after deterministic revalidation", async () => {
    const context = await setup();
    const parent = context.repository.versions.retrieve(
      context.result.versionId,
    )!;
    const first = context.service.submit(
      context.result.prescriptionId,
      submission(parent.id, [
        {
          medicationIndex: 0,
          field: "strength",
          proposedValue: "SYNTHETIC STRENGTH CONFIRMATION",
        },
      ]),
      actor,
    );
    expect(first.state).toBe("ABSTAINED");
    expect(first.version.parentVersionId).toBe(parent.id);
    const firstField =
      first.version.snapshot.validation.extraction?.medications[0]?.strength;
    expect(firstField).toMatchObject({
      value: "SYNTHETIC STRENGTH CONFIRMATION",
      confidence: null,
      uncertainty: "CLEAR",
      sources: [],
      provenance: {
        kind: "PRESCRIBER_CONFIRMED",
        identityMode: "SIMULATED",
        referenceStatus: "UNVERIFIED_REFERENCE",
      },
    });
    expect(context.repository.versions.retrieve(parent.id)).toEqual(parent);
    expect(
      first.version.snapshot.validation.extraction?.medications[0]?.name,
    ).toEqual(parent.snapshot.validation.extraction?.medications[0]?.name);
    const second = context.service.submit(
      context.result.prescriptionId,
      submission(first.version.id, [
        {
          medicationIndex: 0,
          field: "dose",
          proposedValue: "SYNTHETIC DOSE CONFIRMATION",
        },
        {
          medicationIndex: 0,
          field: "frequency",
          proposedValue: "SYNTHETIC FREQUENCY CONFIRMATION",
        },
        {
          medicationIndex: 0,
          field: "duration",
          proposedValue: "SYNTHETIC DURATION CONFIRMATION",
        },
      ]),
      actor,
    );
    expect(second.state).toBe("NEEDS_REVIEW");
    expect(second.version.origin).toBe("PROFESSIONAL_REVISION");
    expect(second.version.creatorType).toBe("PRESCRIBER");
    expect(second.version.parentVersionId).toBe(first.version.id);
    expect(second.version.snapshot.validation.overallStatus).toBe(
      "READY_FOR_REVIEW",
    );
    expect(
      context.repository.detail(context.result.prescriptionId)?.prescription
        .state,
    ).toBe("NEEDS_REVIEW");
    const records = context.repository.clarifications.list(
      context.result.prescriptionId,
    );
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.resultingVersionId)).toEqual([
      first.version.id,
      second.version.id,
    ]);
    expect(records[0]?.changes[0]?.previousValue).toBeNull();
    expect(
      context.repository.auditEvents.retrieve(context.result.prescriptionId),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actorId: "demo:demo-prescriber",
          eventType: "PRESCRIBER_CLARIFICATION_RECORDED",
        }),
      ]),
    );
    expect(() =>
      context.db
        .prepare("UPDATE clarification_records SET reason='altered' WHERE id=?")
        .run(records[0]!.id),
    ).toThrow(/immutable/i);
    expect(() =>
      context.db
        .prepare("DELETE FROM clarification_records WHERE id=?")
        .run(records[0]!.id),
    ).toThrow(/immutable/i);
    expect(() =>
      context.db
        .prepare(
          "UPDATE audit_events SET reason='altered' WHERE prescription_id=?",
        )
        .run(context.result.prescriptionId),
    ).toThrow(/append-only/i);
  });

  it("service-enforces prescriber role and removes prior OCR citations from corrected values", async () => {
    const context = await setup();
    const base = context.repository.versions.retrieve(
      context.result.versionId,
    )!;
    const pharmacist: DemoIdentity = { ...actor, role: "PHARMACIST" };
    expect(() =>
      context.service.submit(
        context.result.prescriptionId,
        {
          ...submission(base.id, [
            {
              medicationIndex: 0,
              field: "name",
              proposedValue: "SYNTHETIC CORRECTED NAME",
            },
          ]),
          operationType: "EXTRACTION_CORRECTION",
        },
        pharmacist,
      ),
    ).toThrow("PRESCRIBER_ROLE_REQUIRED");
    expect(
      context.repository.clarifications.list(context.result.prescriptionId),
    ).toHaveLength(0);
    const corrected = context.service.submit(
      context.result.prescriptionId,
      {
        ...submission(base.id, [
          {
            medicationIndex: 0,
            field: "name",
            proposedValue: "SYNTHETIC CORRECTED NAME",
          },
        ]),
        operationType: "EXTRACTION_CORRECTION",
      },
      actor,
    );
    const correctedName =
      corrected.version.snapshot.validation.extraction?.medications[0]?.name;
    expect(correctedName).toMatchObject({
      value: "SYNTHETIC CORRECTED NAME",
      sources: [],
      confidence: null,
      provenance: { kind: "PRESCRIBER_CORRECTED" },
    });
    expect(
      base.snapshot.validation.extraction?.medications[0]?.name.sources.length,
    ).toBeGreaterThan(0);
  });

  it("rejects stale versions and does not write clarification data", async () => {
    const context = await setup();
    const currentVersion = context.result.versionId;
    expect(() =>
      context.service.submit(
        context.result.prescriptionId,
        submission(randomUUID(), [
          {
            medicationIndex: 0,
            field: "strength",
            proposedValue: "SYNTHETIC VALUE",
          },
        ]),
        actor,
      ),
    ).toThrow(/stale/i);
    expect(
      context.repository.clarifications.list(context.result.prescriptionId),
    ).toHaveLength(0);
    expect(
      context.repository.versions.list(context.result.prescriptionId),
    ).toHaveLength(1);
    expect(
      context.repository.detail(context.result.prescriptionId)?.prescription
        .currentVersionId,
    ).toBe(currentVersion);
  });

  it("rolls back the version, clarification, pointer and audit event if the audit insert fails", async () => {
    const context = await setup();
    const baseVersionId = context.result.versionId;
    context.db.exec(
      "CREATE TRIGGER reject_clarification_audit BEFORE INSERT ON audit_events WHEN NEW.event_type='PRESCRIBER_CLARIFICATION_RECORDED' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;",
    );
    const priorAudit = context.repository.auditEvents.retrieve(
      context.result.prescriptionId,
    );
    expect(() =>
      context.service.submit(
        context.result.prescriptionId,
        submission(baseVersionId, [
          {
            medicationIndex: 0,
            field: "strength",
            proposedValue: "SYNTHETIC VALUE",
          },
        ]),
        actor,
      ),
    ).toThrow(/synthetic audit failure/i);
    expect(
      context.repository.versions.list(context.result.prescriptionId),
    ).toHaveLength(1);
    expect(
      context.repository.clarifications.list(context.result.prescriptionId),
    ).toHaveLength(0);
    expect(
      context.repository.detail(context.result.prescriptionId)?.prescription
        .currentVersionId,
    ).toBe(baseVersionId);
    expect(
      context.repository.auditEvents.retrieve(context.result.prescriptionId),
    ).toEqual(priorAudit);
  });

  it("allows only one concurrent submission against a version", async () => {
    const context = await setup();
    const expectedVersionId = context.result.versionId;
    const request = () =>
      context.service.submit(
        context.result.prescriptionId,
        submission(expectedVersionId, [
          {
            medicationIndex: 0,
            field: "strength",
            proposedValue: "SYNTHETIC VALUE",
          },
        ]),
        actor,
      );
    const results = await Promise.allSettled([
      Promise.resolve().then(request),
      Promise.resolve().then(request),
    ]);
    expect(
      results.filter((entry) => entry.status === "fulfilled"),
    ).toHaveLength(1);
    expect(results.filter((entry) => entry.status === "rejected")).toHaveLength(
      1,
    );
    expect(
      context.repository.versions.list(context.result.prescriptionId),
    ).toHaveLength(2);
    expect(
      context.repository.clarifications.list(context.result.prescriptionId),
    ).toHaveLength(1);
  });

  it("does not allow clarifications to bypass technical retry state", async () => {
    const context = await setup(async () => {
      throw new Error("synthetic provider failure");
    });
    expect(
      context.repository.detail(context.result.prescriptionId)?.prescription
        .state,
    ).toBe("PROCESSING_FAILED");
    expect(() =>
      context.service.submit(
        context.result.prescriptionId,
        submission(context.result.versionId, [
          {
            medicationIndex: 0,
            field: "strength",
            proposedValue: "SYNTHETIC VALUE",
          },
        ]),
        actor,
      ),
    ).toThrow(/CLARIFICATION_STATE_NOT_ALLOWED/);
    expect(
      context.repository.clarifications.list(context.result.prescriptionId),
    ).toHaveLength(0);
    expect(
      context.repository.versions.list(context.result.prescriptionId),
    ).toHaveLength(0);
  });
});
