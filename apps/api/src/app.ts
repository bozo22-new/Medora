import express from "express";
import multer from "multer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClarificationHistorySchema,
  ClarificationSubmissionResultSchema,
  ClarificationSubmissionSchema,
  PharmacistReviewHistorySchema,
  PharmacistReviewInputSchema,
  DispensingVerificationHistorySchema,
  DispensingVerificationInputSchema,
  DemoIdentitySchema,
  PersistedProcessingResultSchema,
} from "@medora/contracts";
import { ImageInputError, MAX_IMAGE_BYTES } from "./image-processing.js";
import type { env } from "./env.js";
import {
  DemoAuthService,
  requireDemoCsrf,
  requireDemoRole,
  requireDemoSession,
} from "./demo-auth.js";
import { PrescriptionProcessingFailure } from "./prescription-processing-service.js";
import type { PrescriptionProcessingService } from "./prescription-processing-service.js";
import {
  ClarificationValidationError,
  PrescriptionClarificationService,
} from "./prescription-clarification-service.js";
import { PrescriptionConflictError } from "./repositories.js";
import { PharmacistReviewService } from "./pharmacist-review-service.js";
import { DispensingVerificationService } from "./dispensing-verification-service.js";
import type { PrescriptionRepository } from "./repositories.js";
import type { ImageStorage } from "./image-storage.js";
import { z } from "zod";

type Configuration = typeof env;
interface ApiDependencies {
  manifestPath: string;
  repository: PrescriptionRepository;
  imageStorage: ImageStorage;
  processingService: PrescriptionProcessingService;
  clarificationService: PrescriptionClarificationService;
  pharmacistReviewService?: PharmacistReviewService;
  dispensingVerificationService?: DispensingVerificationService;
}

export function createApiApp(
  config: Configuration,
  dependencies: ApiDependencies,
): express.Express {
  const app = express();
  app.use(express.json({ limit: "16kb" }));
  const auth = new DemoAuthService({
    nodeEnv: config.NODE_ENV,
    enabled: config.MEDORA_DEMO_AUTH_ENABLED,
    apiHost: config.API_HOST,
    sessionSecret: config.MEDORA_DEMO_SESSION_SECRET,
    sessionTtlSeconds: config.MEDORA_DEMO_SESSION_TTL_SECONDS,
    prescriberUsername: config.MEDORA_DEMO_PRESCRIBER_USERNAME,
    prescriberPasswordHash: config.MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH,
    pharmacistUsername: config.MEDORA_DEMO_PHARMACIST_USERNAME,
    pharmacistPasswordHash: config.MEDORA_DEMO_PHARMACIST_PASSWORD_HASH,
  });
  app.use("/auth/demo", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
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
  const LoginSchema = z
    .object({
      account: z.enum(["PRESCRIBER", "PHARMACIST"]),
      password: z.string().min(1).max(256),
    })
    .strict();
  const RetrySchema = z
    .object({ expectedVersionNumber: z.number().int().nonnegative() })
    .strict();
  const requireAllowedOrigin: express.RequestHandler = (req, res, next) => {
    if (req.get("origin") !== config.WEB_ORIGIN) {
      res.status(403).json({ error: "REQUEST_ORIGIN_FORBIDDEN" });
      return;
    }
    next();
  };
  const requireDemoAuthEnabled: express.RequestHandler = (_req, res, next) => {
    if (!auth.isEnabled()) {
      res.status(404).json({ error: "DEMO_AUTH_DISABLED" });
      return;
    }
    next();
  };
  app.post("/auth/demo/login", requireAllowedOrigin, async (req, res) => {
    if (!auth.isEnabled()) {
      res.status(404).json({ error: "DEMO_AUTH_DISABLED" });
      return;
    }
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "INVALID_LOGIN_REQUEST" });
      return;
    }
    const retryAfter = auth.consumeLoginAttempt(
      parsed.data.account,
      req.socket.remoteAddress ?? "unknown",
    );
    if (retryAfter !== null) {
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "LOGIN_TEMPORARILY_BLOCKED" });
      return;
    }
    auth.destroyRequestSession(req);
    const session = await auth.login(parsed.data.account, parsed.data.password);
    if (!session) {
      auth.clearCookie(res);
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    auth.setCookie(res, session.cookie);
    res.json({
      authenticated: true,
      identity: session.identity,
      csrfToken: session.csrfToken,
    });
  });
  app.get("/auth/demo/session", (req, res) => {
    if (!auth.isEnabled()) {
      res.status(404).json({ error: "DEMO_AUTH_DISABLED" });
      return;
    }
    const identity = auth.identityFromRequest(req);
    if (!identity) {
      auth.clearCookie(res);
      res.status(401).json({ authenticated: false });
      return;
    }
    const csrfToken = auth.csrfTokenForRequest(req);
    if (!csrfToken) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true, identity, csrfToken });
  });
  app.post(
    "/auth/demo/logout",
    requireAllowedOrigin,
    requireDemoAuthEnabled,
    requireDemoCsrf(auth),
    (req, res) => {
      auth.destroyRequestSession(req);
      auth.clearCookie(res);
      res.status(204).end();
    },
  );
  app.get(
    "/auth/demo/prescriber-only",
    requireDemoRole(auth, "PRESCRIBER"),
    (_req, res) => res.json({ access: "PRESCRIBER_DEMO_ONLY" }),
  );
  app.get(
    "/auth/demo/pharmacist-only",
    requireDemoRole(auth, "PHARMACIST"),
    (_req, res) => res.json({ access: "PHARMACIST_DEMO_ONLY" }),
  );
  app.post(
    "/auth/demo/prescriber-only",
    requireAllowedOrigin,
    requireDemoCsrf(auth),
    requireDemoRole(auth, "PRESCRIBER"),
    (_req, res) => res.json({ access: "PRESCRIBER_DEMO_ONLY" }),
  );
  app.post(
    "/auth/demo/pharmacist-only",
    requireAllowedOrigin,
    requireDemoCsrf(auth),
    requireDemoRole(auth, "PHARMACIST"),
    (_req, res) => res.json({ access: "PHARMACIST_DEMO_ONLY" }),
  );

  function readFixtureHashes() {
    const manifest = JSON.parse(
      readFileSync(dependencies.manifestPath, "utf8"),
    ) as Array<{ sha256?: string }>;
    return manifest.flatMap((fixture) =>
      fixture.sha256 && /^[a-f0-9]{64}$/i.test(fixture.sha256)
        ? [fixture.sha256.toLowerCase()]
        : [],
    );
  }

  async function processAcceptedImage(
    res: express.Response,
    image: NonNullable<express.Request["file"]>,
  ) {
    try {
      const sha256 = createHash("sha256").update(image.buffer).digest("hex");
      const response = await dependencies.processingService.createAndProcess({
        image: image.buffer,
        mimeType: image.mimetype as "image/png" | "image/jpeg",
        expectedSha256: sha256,
      });
      const parsed = PersistedProcessingResultSchema.safeParse(response);
      if (!parsed.success) {
        res.status(502).json({ error: "PRESCRIPTION_PROCESSING_FAILED" });
        return;
      }
      res.status(201).json(parsed.data);
    } catch (error) {
      if (error instanceof PrescriptionProcessingFailure) {
        res.status(502).json({
          error: "PRESCRIPTION_PROCESSING_FAILED",
          prescriptionId: error.prescriptionId,
          state: "PROCESSING_FAILED",
          errorCode: error.errorCode,
        });
        return;
      }
      if (error instanceof PrescriptionConflictError) {
        res.status(409).json({ error: "PRESCRIPTION_STATE_CONFLICT" });
        return;
      }
      if (error instanceof ImageInputError) {
        res.status(422).json({ error: error.code });
        return;
      }
      res.status(500).json({ error: "PRESCRIPTION_PERSISTENCE_FAILED" });
    }
  }

  app.post(
    "/synthetic/prescriptions/process",
    requireAllowedOrigin,
    (req, res, next) => {
      if (
        config.NODE_ENV !== "development" ||
        !config.ALLOW_SYNTHETIC_PROCESSING ||
        req.header("x-medora-synthetic-data") !== "true"
      ) {
        res.status(403).json({ error: "SYNTHETIC_PROCESSING_DISABLED" });
        return;
      }
      next();
    },
    requireDemoCsrf(auth),
    (_req, res, next) => {
      if (!config.GEMINI_API_KEY || !config.ENABLE_GEMINI_FOR_SYNTHETIC_DATA) {
        res.status(503).json({ error: "SYNTHETIC_GEMINI_NOT_CONFIGURED" });
        return;
      }
      next();
    },
    (req, res) => {
      upload.single("image")(req, res, async (uploadError) => {
        if (uploadError) {
          const large =
            uploadError instanceof multer.MulterError &&
            uploadError.code === "LIMIT_FILE_SIZE";
          res.status(large ? 413 : 400).json({
            error: large ? "IMAGE_TOO_LARGE" : "INVALID_IMAGE_UPLOAD",
          });
          return;
        }
        if (!req.file) {
          res.status(400).json({ error: "IMAGE_REQUIRED" });
          return;
        }
        let hashes: string[];
        try {
          hashes = readFixtureHashes();
        } catch {
          res.status(503).json({ error: "SYNTHETIC_FIXTURES_NOT_GENERATED" });
          return;
        }
        const digest = createHash("sha256")
          .update(req.file.buffer)
          .digest("hex");
        if (!hashes.includes(digest)) {
          res.status(400).json({ error: "IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET" });
          return;
        }
        await processAcceptedImage(res, req.file);
      });
    },
  );

  app.get(
    "/synthetic/prescriptions/:id/clarifications",
    requireDemoSession(auth),
    (req, res) => {
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      if (!dependencies.repository.detail(req.params.id)) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(
        ClarificationHistorySchema.parse({
          prescriptionId: req.params.id,
          clarifications: dependencies.repository.clarifications.list(
            req.params.id,
          ),
        }),
      );
    },
  );

  app.post(
    "/synthetic/prescriptions/:id/clarifications",
    requireAllowedOrigin,
    requireDemoCsrf(auth),
    requireDemoRole(auth, "PRESCRIBER"),
    async (req, res) => {
      if (
        config.NODE_ENV !== "development" ||
        !config.ALLOW_SYNTHETIC_PROCESSING ||
        req.header("x-medora-synthetic-data") !== "true"
      ) {
        res.status(403).json({ error: "SYNTHETIC_PROCESSING_DISABLED" });
        return;
      }
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      const parsed = ClarificationSubmissionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "INVALID_CLARIFICATION_REQUEST" });
        return;
      }
      const actor = DemoIdentitySchema.safeParse(res.locals.demoIdentity);
      if (!actor.success || actor.data.role !== "PRESCRIBER") {
        res.status(403).json({ error: "ROLE_FORBIDDEN" });
        return;
      }
      try {
        const result = dependencies.clarificationService.submit(
          req.params.id,
          parsed.data,
          actor.data,
        );
        res.status(201).json(
          ClarificationSubmissionResultSchema.parse({
            prescriptionId: req.params.id,
            state: result.state,
            clarification: result.clarification,
            version: result.version,
          }),
        );
      } catch (error) {
        if (error instanceof PrescriptionConflictError) {
          res.status(409).json({ error: "PRESCRIPTION_STATE_CONFLICT" });
          return;
        }
        if (error instanceof ClarificationValidationError) {
          const conflict =
            error.code === "CLARIFICATION_STATE_NOT_ALLOWED" ||
            error.code === "CLARIFICATION_EXTRACTION_UNAVAILABLE";
          res.status(conflict ? 409 : 422).json({ error: error.code });
          return;
        }
        res.status(500).json({ error: "CLARIFICATION_PERSISTENCE_FAILED" });
      }
    },
  );

  app.get(
    "/synthetic/prescriptions/:id/pharmacist-reviews",
    requireDemoSession(auth),
    (req, res) => {
      if (
        !z.string().uuid().safeParse(req.params.id).success ||
        !dependencies.repository.detail(req.params.id)
      ) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(
        PharmacistReviewHistorySchema.parse({
          prescriptionId: req.params.id,
          reviews: dependencies.repository.pharmacistReviews.list(
            req.params.id,
          ),
        }),
      );
    },
  );
  app.post(
    "/synthetic/prescriptions/:id/pharmacist-reviews",
    requireAllowedOrigin,
    requireDemoCsrf(auth),
    requireDemoRole(auth, "PHARMACIST"),
    (req, res) => {
      if (
        config.NODE_ENV !== "development" ||
        !config.ALLOW_SYNTHETIC_PROCESSING ||
        req.header("x-medora-synthetic-data") !== "true"
      ) {
        res.status(403).json({ error: "SYNTHETIC_PROCESSING_DISABLED" });
        return;
      }
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      const parsed = PharmacistReviewInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "INVALID_PHARMACIST_REVIEW" });
        return;
      }
      const actor = DemoIdentitySchema.safeParse(res.locals.demoIdentity);
      if (!actor.success || actor.data.role !== "PHARMACIST") {
        res.status(403).json({ error: "ROLE_FORBIDDEN" });
        return;
      }
      try {
        const service = dependencies.pharmacistReviewService;
        if (!service) throw new Error("SERVICE_UNAVAILABLE");
        res
          .status(201)
          .json(service.submit(req.params.id, parsed.data, actor.data));
      } catch (error) {
        if (error instanceof PrescriptionConflictError) {
          res.status(409).json({ error: "PRESCRIPTION_STATE_CONFLICT" });
          return;
        }
        if (
          error instanceof Error &&
          error.message === "PHARMACIST_ROLE_REQUIRED"
        ) {
          res.status(403).json({ error: error.message });
          return;
        }
        if (
          error instanceof Error &&
          error.message === "INVALID_PHARMACIST_REVIEW"
        ) {
          res.status(422).json({ error: error.message });
          return;
        }
        res.status(500).json({ error: "PHARMACIST_REVIEW_FAILED" });
      }
    },
  );

  app.get(
    "/synthetic/prescriptions/:id/dispensing-verifications",
    requireDemoSession(auth),
    (req, res) => {
      if (
        !z.string().uuid().safeParse(req.params.id).success ||
        !dependencies.repository.detail(req.params.id)
      ) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(
        DispensingVerificationHistorySchema.parse({
          prescriptionId: req.params.id,
          verifications: dependencies.repository.dispensingVerifications.list(
            req.params.id,
          ),
        }),
      );
    },
  );
  app.post(
    "/synthetic/prescriptions/:id/dispensing-verifications",
    requireAllowedOrigin,
    requireDemoCsrf(auth),
    requireDemoRole(auth, "PHARMACIST"),
    (req, res) => {
      if (
        config.NODE_ENV !== "development" ||
        !config.ALLOW_SYNTHETIC_PROCESSING ||
        req.header("x-medora-synthetic-data") !== "true"
      ) {
        res.status(403).json({ error: "SYNTHETIC_PROCESSING_DISABLED" });
        return;
      }
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      const parsed = DispensingVerificationInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "INVALID_DISPENSING_VERIFICATION" });
        return;
      }
      const actor = DemoIdentitySchema.safeParse(res.locals.demoIdentity);
      if (!actor.success || actor.data.role !== "PHARMACIST") {
        res.status(403).json({ error: "ROLE_FORBIDDEN" });
        return;
      }
      try {
        if (!dependencies.dispensingVerificationService) throw new Error();
        res
          .status(201)
          .json(
            dependencies.dispensingVerificationService.submit(
              req.params.id,
              parsed.data,
              actor.data,
            ),
          );
      } catch (e) {
        if (e instanceof PrescriptionConflictError) {
          res.status(409).json({ error: "PRESCRIPTION_STATE_CONFLICT" });
          return;
        }
        if (
          e instanceof Error &&
          e.message === "INVALID_DISPENSING_VERIFICATION"
        ) {
          res.status(422).json({ error: e.message });
          return;
        }
        res.status(500).json({ error: "DISPENSING_VERIFICATION_FAILED" });
      }
    },
  );

  app.get(
    "/synthetic/prescriptions/:id/versions",
    requireDemoSession(auth),
    (req, res) => {
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      const detail = dependencies.repository.detail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      res.json({
        prescriptionId: req.params.id,
        versions: dependencies.repository.versions.list(req.params.id),
      });
    },
  );

  app.get(
    "/synthetic/prescriptions/:id/images/:assetId",
    requireDemoSession(auth),
    async (req, res) => {
      if (
        !z.string().uuid().safeParse(req.params.id).success ||
        !z.string().uuid().safeParse(req.params.assetId).success
      ) {
        res.status(404).json({ error: "PRESCRIPTION_IMAGE_NOT_FOUND" });
        return;
      }
      const image = dependencies.repository.retrieveImage(
        req.params.assetId,
        req.params.id,
      );
      if (!image) {
        res.status(404).json({ error: "PRESCRIPTION_IMAGE_NOT_FOUND" });
        return;
      }
      try {
        const bytes = await dependencies.imageStorage.read(
          image.storageKey,
          image.sha256,
        );
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Type", image.mimeType);
        res.setHeader("Content-Length", String(bytes.byteLength));
        res.status(200).end(bytes);
      } catch {
        res.status(404).json({ error: "PRESCRIPTION_IMAGE_NOT_FOUND" });
      }
    },
  );

  app.get(
    "/synthetic/prescriptions/:id",
    requireDemoSession(auth),
    (req, res) => {
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      const detail = dependencies.repository.detail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(detail);
    },
  );

  app.post(
    "/synthetic/prescriptions/:id/retry",
    requireAllowedOrigin,
    requireDemoCsrf(auth),
    async (req, res) => {
      if (
        config.NODE_ENV !== "development" ||
        !config.ALLOW_SYNTHETIC_PROCESSING ||
        !config.GEMINI_API_KEY ||
        !config.ENABLE_GEMINI_FOR_SYNTHETIC_DATA ||
        req.header("x-medora-synthetic-data") !== "true"
      ) {
        res.status(403).json({ error: "SYNTHETIC_PROCESSING_DISABLED" });
        return;
      }
      if (!z.string().uuid().safeParse(req.params.id).success) {
        res.status(404).json({ error: "PRESCRIPTION_NOT_FOUND" });
        return;
      }
      const parsed = RetrySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "INVALID_RETRY_REQUEST" });
        return;
      }
      try {
        const result = await dependencies.processingService.retry(
          req.params.id,
          parsed.data.expectedVersionNumber,
        );
        res.json(PersistedProcessingResultSchema.parse(result));
      } catch (error) {
        if (error instanceof PrescriptionProcessingFailure) {
          res.status(502).json({
            error: "PRESCRIPTION_PROCESSING_FAILED",
            prescriptionId: error.prescriptionId,
            state: "PROCESSING_FAILED",
            errorCode: error.errorCode,
          });
          return;
        }
        if (error instanceof PrescriptionConflictError) {
          res.status(409).json({ error: "PRESCRIPTION_STATE_CONFLICT" });
          return;
        }
        if (error instanceof ImageInputError) {
          res.status(422).json({ error: error.code });
          return;
        }
        res.status(500).json({ error: "PRESCRIPTION_PROCESSING_FAILED" });
      }
    },
  );

  return app;
}
