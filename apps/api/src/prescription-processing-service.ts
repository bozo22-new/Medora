import { randomUUID } from "node:crypto";
import {
  PipelineResponseSchema,
  type PipelineResponse,
  type PersistedProcessingResult,
} from "@medora/contracts";
import {
  ImageInputError,
  inspectPrescriptionImage,
} from "./image-processing.js";
import type { ImageStorage, SupportedImageMime } from "./image-storage.js";
import type { PrescriptionRepository } from "./repositories.js";
import { PrescriptionConflictError } from "./repositories.js";

export type PipelineRunner = (input: {
  image: Uint8Array;
  mimeType: SupportedImageMime;
  imageQuality: Awaited<ReturnType<typeof inspectPrescriptionImage>>;
}) => Promise<unknown>;

export interface ProcessingProviderMetadata {
  ocrProvider: string;
  extractionProvider: string;
  model: string;
}

export class PrescriptionProcessingFailure extends Error {
  constructor(
    readonly prescriptionId: string,
    readonly errorCode: string,
    options?: ErrorOptions,
  ) {
    super("Synthetic prescription processing failed.", options);
    this.name = "PrescriptionProcessingFailure";
  }
}

export class PrescriptionProcessingService {
  constructor(
    private readonly repository: PrescriptionRepository,
    private readonly imageStorage: ImageStorage,
    private readonly runPipeline: PipelineRunner,
    private readonly providerMetadata: ProcessingProviderMetadata,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async createAndProcess(input: {
    image: Uint8Array;
    mimeType: SupportedImageMime;
    expectedSha256: string;
  }): Promise<PersistedProcessingResult> {
    const quality = await inspectPrescriptionImage(input.image, input.mimeType);
    const prescriptionId = randomUUID();
    const imageId = randomUUID();
    const attemptId = randomUUID();
    const stored = await this.imageStorage.store(
      input.image,
      input.mimeType,
      input.expectedSha256,
    );
    const at = this.now();
    try {
      this.repository.createForProcessing({
        id: prescriptionId,
        image: {
          id: imageId,
          prescriptionId,
          storageKey: stored.storageKey,
          sha256: stored.sha256,
          mimeType: stored.mimeType,
          byteLength: stored.byteLength,
          createdAt: at,
        },
        attemptId,
        at,
        providerMetadata: { ...this.providerMetadata },
      });
    } catch (error) {
      await this.imageStorage.remove(stored.storageKey).catch(() => undefined);
      throw error;
    }

    return this.executeAttempt({
      prescriptionId,
      imageId,
      attemptId,
      expectedCurrentVersionId: null,
      image: input.image,
      mimeType: input.mimeType,
      quality,
    });
  }

  async retry(
    prescriptionId: string,
    expectedVersionNumber: number,
  ): Promise<PersistedProcessingResult> {
    const detail = this.repository.detail(prescriptionId);
    if (!detail) throw new PrescriptionConflictError("Prescription not found.");
    if (detail.prescription.state !== "PROCESSING_FAILED") {
      throw new PrescriptionConflictError(
        "Only a technically failed prescription can be retried.",
      );
    }
    const asset = detail.prescription.imageAssets[0];
    if (!asset) throw new Error("PRESCRIPTION_IMAGE_MISSING");
    const stored = this.repository.retrieveImage(asset.id, prescriptionId);
    if (!stored) throw new Error("PRESCRIPTION_IMAGE_MISSING");
    const image = await this.imageStorage.read(
      stored.storageKey,
      stored.sha256,
    );
    const quality = await inspectPrescriptionImage(image, stored.mimeType);
    const attemptId = randomUUID();
    const start = this.repository.startRetry({
      prescriptionId,
      expectedVersionNumber,
      attemptId,
      at: this.now(),
      providerMetadata: { ...this.providerMetadata },
    });
    return this.executeAttempt({
      prescriptionId,
      imageId: asset.id,
      attemptId,
      expectedCurrentVersionId: start.expectedCurrentVersionId,
      image,
      mimeType: stored.mimeType,
      quality,
    });
  }

  private async executeAttempt(input: {
    prescriptionId: string;
    imageId: string;
    attemptId: string;
    expectedCurrentVersionId: string | null;
    image: Uint8Array;
    mimeType: SupportedImageMime;
    quality: Awaited<ReturnType<typeof inspectPrescriptionImage>>;
  }) {
    let snapshot: PipelineResponse;
    try {
      snapshot = PipelineResponseSchema.parse(
        await this.runPipeline({
          image: input.image,
          mimeType: input.mimeType,
          imageQuality: input.quality,
        }),
      );
    } catch (error) {
      const errorCode =
        error instanceof ImageInputError
          ? error.code
          : error instanceof Error &&
              error.message === "PIPELINE_EXTRACTION_MISSING"
            ? "PIPELINE_EXTRACTION_MISSING"
            : "PRESCRIPTION_PROCESSING_FAILED";
      this.repository.failAttempt({
        prescriptionId: input.prescriptionId,
        attemptId: input.attemptId,
        expectedCurrentVersionId: input.expectedCurrentVersionId,
        errorCode,
        at: this.now(),
      });
      throw new PrescriptionProcessingFailure(input.prescriptionId, errorCode, {
        cause: error,
      });
    }

    const versionId = randomUUID();
    try {
      const completed = this.repository.completeAttempt({
        prescriptionId: input.prescriptionId,
        attemptId: input.attemptId,
        expectedCurrentVersionId: input.expectedCurrentVersionId,
        versionId,
        snapshot,
        providerMetadata: {
          ...this.providerMetadata,
          ocrResultProvider: snapshot.ocr.provider,
        },
        engineMetadata: {
          safetyEngine: "@medora/safety-engine",
          safetyEngineVersion: "0.1.0",
        },
        at: this.now(),
      });
      return {
        prescriptionId: input.prescriptionId,
        versionId,
        versionNumber: completed.version.versionNumber,
        imageAssetId: input.imageId,
        state: completed.state,
        result: snapshot,
      } satisfies PersistedProcessingResult;
    } catch (error) {
      if (error instanceof PrescriptionConflictError) throw error;
      try {
        this.repository.failAttempt({
          prescriptionId: input.prescriptionId,
          attemptId: input.attemptId,
          expectedCurrentVersionId: input.expectedCurrentVersionId,
          errorCode: "PERSISTENCE_FAILED",
          at: this.now(),
        });
      } catch {
        // Startup recovery will mark a still-running attempt after a DB outage.
      }
      throw new PrescriptionProcessingFailure(
        input.prescriptionId,
        "PERSISTENCE_FAILED",
        { cause: error },
      );
    }
  }
}
