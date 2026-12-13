import express from "express";
import multer from "multer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  GeminiExtractionProvider,
  TesseractOcrProvider,
} from "@medora/providers";
import type { GeminiProvider, OcrProvider } from "@medora/providers";
import { PipelineResponseSchema } from "@medora/contracts";
import { ImageInputError, MAX_IMAGE_BYTES } from "./image-processing.js";
import { processPrescriptionImage } from "./prescription-pipeline.js";
import type { env } from "./env.js";

type Configuration = typeof env;
export function createApiApp(
  config: Configuration,
  dependencies: {
    manifestPath: string;
    ocr?: () => OcrProvider;
    gemini?: (key: string, model: string) => GeminiProvider;
  },
): express.Express {
  const app = express();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      if (file.mimetype === "image/png" || file.mimetype === "image/jpeg")
        callback(null, true);
      else callback(new Error("UNSUPPORTED_MIME_TYPE"));
    },
  });
  app.get("/health", (_req, res) =>
    res.json({ status: "ok", project: "MEDORA", mode: "synthetic-pipeline" }),
  );
  app.post("/synthetic/prescriptions/process", (req, res) => {
    if (
      config.NODE_ENV === "production" ||
      !config.ALLOW_SYNTHETIC_PROCESSING ||
      req.header("x-medora-synthetic-data") !== "true"
    ) {
      res.status(403).json({ error: "SYNTHETIC_PROCESSING_DISABLED" });
      return;
    }
    const apiKey = config.GEMINI_API_KEY;
    if (!apiKey || !config.ENABLE_GEMINI_FOR_SYNTHETIC_DATA) {
      res.status(503).json({ error: "SYNTHETIC_GEMINI_NOT_CONFIGURED" });
      return;
    }
    upload.single("image")(req, res, async (uploadError) => {
      if (uploadError) {
        const large =
          uploadError instanceof multer.MulterError &&
          uploadError.code === "LIMIT_FILE_SIZE";
        res
          .status(large ? 413 : 400)
          .json({ error: large ? "IMAGE_TOO_LARGE" : "INVALID_IMAGE_UPLOAD" });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: "IMAGE_REQUIRED" });
        return;
      }
      let hashes: string[];
      try {
        const manifest = JSON.parse(
          readFileSync(dependencies.manifestPath, "utf8"),
        ) as Array<{ sha256?: string }>;
        hashes = manifest.flatMap((fixture) =>
          fixture.sha256 ? [fixture.sha256] : [],
        );
      } catch {
        res.status(503).json({ error: "SYNTHETIC_FIXTURES_NOT_GENERATED" });
        return;
      }
      if (
        !hashes.includes(
          createHash("sha256").update(req.file.buffer).digest("hex"),
        )
      ) {
        res.status(400).json({ error: "IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET" });
        return;
      }
      try {
        const output = await processPrescriptionImage({
          image: req.file.buffer,
          mimeType: req.file.mimetype,
          ocrProvider: dependencies.ocr?.() ?? new TesseractOcrProvider(),
          geminiProvider:
            dependencies.gemini?.(apiKey, config.GEMINI_MODEL) ??
            new GeminiExtractionProvider({
              apiKey,
              model: config.GEMINI_MODEL,
            }),
        });
        const parsed = PipelineResponseSchema.safeParse(output);
        if (!parsed.success) {
          res.status(502).json({ error: "PRESCRIPTION_PROCESSING_FAILED" });
          return;
        }
        res.json(parsed.data);
      } catch (error) {
        if (error instanceof ImageInputError) {
          res.status(422).json({ error: error.code });
          return;
        }
        res.status(502).json({ error: "PRESCRIPTION_PROCESSING_FAILED" });
      }
    });
  });
  return app;
}
