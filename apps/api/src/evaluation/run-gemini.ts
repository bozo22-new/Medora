import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  TesseractOcrProvider,
  GeminiExtractionProvider,
} from "@medora/providers";
import { validatePrescription } from "@medora/safety-engine";
import { syntheticPrescriptionSamples } from "./fixtures.js";
import { generateSyntheticFixtures } from "./generate-fixtures.js";
import { inspectPrescriptionImage } from "../image-processing.js";

const root = resolve(
  process.cwd(),
  "../../data/synthetic/prescription-intelligence",
);
const reportPath = resolve(root, "gemini-evaluation-report.json");
const key = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_MODEL ?? "gemini-3.8-flash";

if (!key) {
  const result = {
    status: "PENDING_NO_API_KEY",
    model,
    liveCalls: 0,
    message: "No Gemini API key was available; no external request was made.",
  };
  await writeFile(reportPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(result, null, 2));
} else {
  const fixtures = await generateSyntheticFixtures();
  const fixtureById = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const selected = syntheticPrescriptionSamples.filter(
    (sample) => sample.split === "held-out",
  );
  const ocrProvider = new TesseractOcrProvider();
  const gemini = new GeminiExtractionProvider({ apiKey: key, model });
  const results = [];

  for (const sample of selected) {
    const fixture = fixtureById.get(sample.id);
    if (!fixture) throw new Error(`Synthetic fixture ${sample.id} is missing`);
    const image = await readFile(resolve(root, fixture.image));
    const quality = await inspectPrescriptionImage(image, "image/png");
    const ocr = await ocrProvider.extractText({
      image,
      mimeType: "image/png",
      page: 1,
      width: quality.width,
      height: quality.height,
    });
    const extraction = await gemini.extractPrescription({
      ocr,
      imageQuality: quality,
      image,
      mimeType: "image/png",
    });
    const safety = validatePrescription(extraction, {
      imageQualityWarnings: quality.warnings,
    });
    const meds = extraction.medications[0];
    const metrics = Object.entries(sample.expectedCritical).map(
      ([fieldName, expected]) => {
        const field = meds?.[fieldName as keyof typeof meds];
        if (!field)
          return {
            field: fieldName,
            expected: expected.status,
            correct: false,
            sourceComplete: false,
          };
        const correct =
          expected.status === "CLEAR"
            ? field.uncertainty === "CLEAR" &&
              field.value?.trim().toLocaleLowerCase() ===
                expected.value?.trim().toLocaleLowerCase()
            : expected.status === "MISSING"
              ? field.value === null && field.uncertainty === "MISSING"
              : field.value === null && field.uncertainty === expected.status;
        const sourceComplete =
          field.value === null && !field.alternatives?.length
            ? expected.status === "MISSING"
            : field.sources.length > 0 &&
              field.sources.every(
                (source) =>
                  source.sourceId &&
                  source.origin === "OCR" &&
                  source.page > 0 &&
                  source.text.length > 0 &&
                  source.region,
              );
        return {
          field: fieldName,
          expected: expected.status,
          actual: field.uncertainty,
          correct,
          sourceComplete,
        };
      },
    );
    results.push({
      id: sample.id,
      metrics,
      safetyStatus: safety.overallStatus,
      criticalUncertaintyBlocked: safety.overallStatus === "ABSTAINED",
    });
  }

  const fields = results.flatMap((sample) => sample.metrics);
  const summary = {
    status: "COMPLETED_SYNTHETIC_HELD_OUT_ONLY",
    model,
    liveCalls: selected.length,
    sampleCount: selected.length,
    criticalFieldAccuracy:
      fields.filter((field) => field.correct).length / (fields.length || 1),
    sourceReferenceCompleteness:
      fields.filter((field) => field.sourceComplete).length /
      (fields.length || 1),
    criticalUncertaintyBlockedCount: results.filter(
      (sample) => sample.criticalUncertaintyBlocked,
    ).length,
    criticalUncertaintySamples: results.filter((sample) =>
      sample.metrics.some((field) => field.expected !== "CLEAR"),
    ).length,
    perSample: results,
    note: "Synthetic fixture images only. Gemini metrics are separate from OCR CER/WER. Results are engineering measurements, not clinical validation.",
  };
  await writeFile(reportPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(summary, null, 2));
}
