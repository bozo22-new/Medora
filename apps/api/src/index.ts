import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { env } from "./env.js";
import { openDatabase } from "./database.js";
import { createApiApp } from "./app.js";
import {
  GeminiExtractionProvider,
  TesseractOcrProvider,
} from "@medora/providers";
import { processPrescriptionImage } from "./prescription-pipeline.js";
import { FilesystemImageStorage } from "./image-storage.js";
import { PrescriptionRepository } from "./repositories.js";
import { PrescriptionProcessingService } from "./prescription-processing-service.js";
import { PrescriptionClarificationService } from "./prescription-clarification-service.js";
import { PharmacistReviewService } from "./pharmacist-review-service.js";
import { DispensingVerificationService } from "./dispensing-verification-service.js";

const db = openDatabase(env.DATABASE_PATH);
const repository = new PrescriptionRepository(db);
const imageStorage = new FilesystemImageStorage(
  resolve(dirname(resolve(env.DATABASE_PATH)), "prescription-images"),
);
repository.recoverInterruptedAttempts();
await imageStorage.cleanupOrphans(repository.referencedStorageKeys());
const manifestPath = fileURLToPath(
  new URL(
    "../../../data/synthetic/prescription-intelligence/manifest.json",
    import.meta.url,
  ),
);
const processingService = new PrescriptionProcessingService(
  repository,
  imageStorage,
  ({ image, mimeType, imageQuality }) =>
    processPrescriptionImage({
      image,
      mimeType,
      imageQuality,
      ocrProvider: new TesseractOcrProvider(),
      geminiProvider: new GeminiExtractionProvider({
        apiKey: env.GEMINI_API_KEY ?? "",
        model: env.GEMINI_MODEL,
      }),
    }),
  {
    ocrProvider: "TesseractOcrProvider",
    extractionProvider: "GeminiExtractionProvider",
    model: env.GEMINI_MODEL,
  },
);
const clarificationService = new PrescriptionClarificationService(repository);
const pharmacistReviewService = new PharmacistReviewService(repository);
const dispensingVerificationService = new DispensingVerificationService(
  repository,
);
const app = createApiApp(env, {
  manifestPath,
  repository,
  imageStorage,
  processingService,
  clarificationService,
  pharmacistReviewService,
  dispensingVerificationService,
});
const server = app.listen(env.API_PORT, env.API_HOST, () =>
  console.log(`MEDORA API listening on http://${env.API_HOST}:${env.API_PORT}`),
);
function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
