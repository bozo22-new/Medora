import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isLoopbackHost } from "./demo-auth.js";

dotenv.config({
  path: fileURLToPath(new URL("../../../.env", import.meta.url)),
});

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).optional(),
    API_HOST: z.string().default("127.0.0.1"),
    WEB_ORIGIN: z.string().url().default("http://127.0.0.1:5173"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_PATH: z.string().min(1).default("../../data/medora.sqlite"),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default("gemini-3.8-flash"),
    ALLOW_SYNTHETIC_PROCESSING: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    ENABLE_GEMINI_FOR_SYNTHETIC_DATA: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    MEDORA_DEMO_AUTH_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    MEDORA_DEMO_SESSION_SECRET: z.string().min(32).optional(),
    MEDORA_DEMO_SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86400)
      .default(28800),
    MEDORA_DEMO_PRESCRIBER_USERNAME: z
      .string()
      .min(1)
      .default("demo-prescriber"),
    MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH: z.string().optional(),
    MEDORA_DEMO_PHARMACIST_USERNAME: z
      .string()
      .min(1)
      .default("demo-pharmacist"),
    MEDORA_DEMO_PHARMACIST_PASSWORD_HASH: z.string().optional(),
  })
  .superRefine((config, context) => {
    if (config.MEDORA_DEMO_AUTH_ENABLED && !isLoopbackHost(config.API_HOST)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["API_HOST"],
        message:
          "Simulated authentication may only bind to a loopback interface.",
      });
    }

    if (config.MEDORA_DEMO_AUTH_ENABLED && config.NODE_ENV !== "development") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["NODE_ENV"],
        message:
          "Simulated authentication requires explicit NODE_ENV=development.",
      });
    }

    const origin = new URL(config.WEB_ORIGIN);
    if (
      origin.protocol !== "http:" ||
      !isLoopbackHost(origin.hostname.replace(/^\[|\]$/g, "")) ||
      origin.pathname !== "/" ||
      origin.search !== "" ||
      origin.hash !== ""
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["WEB_ORIGIN"],
        message:
          "WEB_ORIGIN must be an HTTP origin on localhost or a loopback address.",
      });
    }
  });

export const env = EnvSchema.parse(process.env);
