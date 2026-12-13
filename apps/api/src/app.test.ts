import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { SYNTHETIC_EXTRACTION } from "@medora/contracts";
import type { OcrProvider } from "@medora/providers";
import { createApiApp } from "./app.js";

const servers: Server[] = [];
const dirs: string[] = [];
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
    filename?: string;
    mime?: string;
    injectFailure?: boolean;
  } = {},
  manifestPath?: string,
) {
  const f = manifestPath ? { bytes, manifestPath } : await fixture();
  const app = createApiApp(config, {
    manifestPath: f.manifestPath,
    ocr: () => ocr,
    gemini: () => ({
      extractPrescription: async () => {
        if (options.injectFailure) throw new Error("mock provider fail");
        return SYNTHETIC_EXTRACTION;
      },
    }),
  });
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No server address");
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
      headers: options.header ? { "X-Medora-Synthetic-Data": "true" } : {},
      body: form,
    },
  );
  return { response, body: (await response.json()) as { error?: string } };
}
const allowed = {
  NODE_ENV: "development",
  ALLOW_SYNTHETIC_PROCESSING: true,
  ENABLE_GEMINI_FOR_SYNTHETIC_DATA: true,
  GEMINI_API_KEY: "synthetic-test",
  GEMINI_MODEL: "test",
  API_HOST: "127.0.0.1",
  API_PORT: 3001,
  DATABASE_PATH: ":memory:",
} as const;

describe("synthetic API route gates", () => {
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
    expect(accepted.response.status).toBe(200);
    expect(
      (accepted.body as { validation?: { overallStatus: string } }).validation
        ?.overallStatus,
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
  });
});
