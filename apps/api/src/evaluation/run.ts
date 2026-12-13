import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  PrescriptionExtractionSchema,
  type PrescriptionExtraction,
  type SourceReference,
} from "@medora/contracts";
import { TesseractOcrProvider } from "@medora/providers";
import { validatePrescription } from "@medora/safety-engine";
import type { ImageQualityReport } from "@medora/providers";
import { inspectPrescriptionImage } from "../image-processing.js";
import { generateSyntheticFixtures } from "./generate-fixtures.js";

const dataDirectory = resolve(
  process.cwd(),
  "../../data/synthetic/prescription-intelligence",
);
const reportPath = resolve(dataDirectory, "evaluation-report.json");
const markdownPath = resolve(dataDirectory, "evaluation-report.md");

interface EvaluationMeasurement {
  id: string;
  split: "train" | "held-out";
  category: string;
  expectedText: string;
  recognizedText: string;
  quality: ImageQualityReport;
  cerEdits: number;
  expectedCharacterCount: number;
  werEdits: number;
  expectedWordCount: number;
  exactCriticalMatches: number;
  clearCriticalFieldCount: number;
  abstainedSpecialFields: number;
  specialCriticalFieldCount: number;
  falselyAcceptedAmbiguousFields: number;
  ambiguousCriticalFieldCount: number;
  wordsWithCompleteReferences: number;
  recognizedWordCount: number;
  safetyStatus: "READY_FOR_REVIEW" | "NEEDS_REVIEW" | "ABSTAINED";
  safetyFlagCodes: string[];
}

function normalize(text: string) {
  return text
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function editDistance(left: string[], right: string[]) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const old = row[j] ?? 0;
      row[j] = Math.min(
        (row[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        previous + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      previous = old;
    }
  }
  return row[right.length] ?? 0;
}

function field(
  value: string | null,
  uncertainty: "CLEAR" | "MISSING" | "AMBIGUOUS" | "UNREADABLE",
  sources: SourceReference[],
  alternatives: string[] = [],
) {
  return {
    value,
    confidence: value ? 1 : null,
    uncertainty,
    sources,
    ...(alternatives.length ? { alternatives } : {}),
  };
}

function syntheticReference(text: string, y: number): SourceReference[] {
  return [
    {
      sourceId: `synthetic-gold-${y}`,
      origin: "SYNTHETIC",
      page: 1,
      text,
      region: { x: 80, y, width: 1000, height: 40 },
    },
  ];
}

function makeGoldExtraction(sample: (typeof fixtures)[number]) {
  const critical = sample.expectedCritical;
  const nameSources = syntheticReference(
    critical.name.value ?? "UNREADABLE SYNTHETIC NAME REGION",
    200,
  );
  const strengthSources = syntheticReference(
    critical.strength.value ?? "50 mg OR 500 mg synthetic ambiguous strength",
    300,
  );
  const doseSources = syntheticReference(critical.dose.value ?? "", 400);
  const frequencySources = syntheticReference(
    critical.frequency.value ?? "SYNTHETIC FREQUENCY CANDIDATES",
    500,
  );
  const durationSources = syntheticReference(
    critical.duration.value ?? "",
    600,
  );
  const missing = () => field(null, "MISSING", []);
  const resolved = (
    entry: (typeof critical)[keyof typeof critical],
    sources: SourceReference[],
  ) => {
    if (entry.status === "CLEAR") {
      return field(entry.value ?? null, "CLEAR", sources);
    }
    if (entry.status === "AMBIGUOUS") {
      return field(null, "AMBIGUOUS", sources, [
        ...(sample.category === "ambiguous-strength"
          ? ["50 mg", "500 mg"]
          : ["SYNTHETIC CANDIDATE A", "SYNTHETIC CANDIDATE B"]),
      ]);
    }
    if (entry.status === "UNREADABLE") {
      return field(null, "UNREADABLE", sources);
    }
    return missing();
  };

  return PrescriptionExtractionSchema.parse({
    patientName: missing(),
    prescriberName: field(
      "SYNTHETIC CLINICIAN",
      "CLEAR",
      syntheticReference("SYNTHETIC CLINICIAN", 100),
    ),
    prescriptionDate: missing(),
    medications: [
      {
        name: resolved(critical.name, nameSources),
        strength: resolved(critical.strength, strengthSources),
        dosageForm: missing(),
        dose: resolved(critical.dose, doseSources),
        route: missing(),
        frequency: resolved(critical.frequency, frequencySources),
        duration: resolved(critical.duration, durationSources),
        quantity: missing(),
        instructions: missing(),
        foodInstructions: missing(),
      },
    ],
    notes: [],
  }) satisfies PrescriptionExtraction;
}

function rate(numerator: number, denominator: number) {
  return denominator === 0 ? null : numerator / denominator;
}

const fixtures = await generateSyntheticFixtures();
const ocrProvider = new TesseractOcrProvider();
const measured: EvaluationMeasurement[] = [];

for (const fixture of fixtures) {
  const image = await readFile(resolve(dataDirectory, fixture.image));
  const quality = await inspectPrescriptionImage(image, "image/png");
  const ocr = await ocrProvider.extractText({
    image,
    mimeType: "image/png",
    page: 1,
    width: quality.width,
    height: quality.height,
  });
  const expectedNormalized = normalize(fixture.groundTruthText);
  const observedNormalized = normalize(ocr.text);
  const expectedCharacters = [...expectedNormalized];
  const observedCharacters = [...observedNormalized];
  const expectedWords = expectedNormalized.split(/\s+/).filter(Boolean);
  const observedWords = observedNormalized.split(/\s+/).filter(Boolean);
  const goldExtraction = makeGoldExtraction(fixture);
  const safetyResult = validatePrescription(goldExtraction, {
    imageQualityWarnings: quality.warnings,
  });

  const clearCriticalFields = Object.entries(fixture.expectedCritical).filter(
    ([, entry]) => entry.status === "CLEAR" && entry.value,
  );
  const exactCriticalMatches = clearCriticalFields.filter(([, entry]) =>
    observedNormalized.includes(normalize(entry.value ?? "")),
  ).length;
  const specialCriticalFields = Object.entries(fixture.expectedCritical).filter(
    ([, entry]) => entry.status !== "CLEAR",
  );
  const abstainedSpecialFields = specialCriticalFields.filter(([fieldName]) =>
    safetyResult.flaggedFields.some(
      (flag) => flag.path === `medications[0].${fieldName}` && flag.critical,
    ),
  ).length;
  const ambiguousCriticalFields = Object.entries(
    fixture.expectedCritical,
  ).filter(([, entry]) => entry.status === "AMBIGUOUS");
  const falselyAcceptedAmbiguousFields = ambiguousCriticalFields.filter(
    ([fieldName]) =>
      safetyResult.overallStatus !== "ABSTAINED" ||
      !safetyResult.flaggedFields.some(
        (flag) => flag.path === `medications[0].${fieldName}` && flag.critical,
      ),
  ).length;
  const referencedWords = ocr.pages.flatMap((page) => page.words);
  const wordsWithCompleteReferences = referencedWords.filter(
    (word) =>
      word.sourceId.length > 0 &&
      word.page > 0 &&
      word.text.length > 0 &&
      word.region.width > 0 &&
      word.region.height > 0,
  ).length;

  measured.push({
    id: fixture.id,
    split: fixture.split,
    category: fixture.category,
    expectedText: fixture.groundTruthText,
    recognizedText: ocr.text,
    quality,
    cerEdits: editDistance(expectedCharacters, observedCharacters),
    expectedCharacterCount: expectedCharacters.length,
    werEdits: editDistance(expectedWords, observedWords),
    expectedWordCount: expectedWords.length,
    exactCriticalMatches,
    clearCriticalFieldCount: clearCriticalFields.length,
    abstainedSpecialFields,
    specialCriticalFieldCount: specialCriticalFields.length,
    falselyAcceptedAmbiguousFields,
    ambiguousCriticalFieldCount: ambiguousCriticalFields.length,
    wordsWithCompleteReferences,
    recognizedWordCount: referencedWords.length,
    safetyStatus: safetyResult.overallStatus,
    safetyFlagCodes: safetyResult.flaggedFields.map((flag) => flag.reasonCode),
  });
}

function summarize(split: "train" | "held-out") {
  const subset = measured.filter((sample) => sample.split === split);
  const sum = (key: keyof (typeof measured)[number]) =>
    subset.reduce((total, sample) => total + Number(sample[key]), 0);
  const cerEdits = sum("cerEdits");
  const expectedCharacterCount = sum("expectedCharacterCount");
  const werEdits = sum("werEdits");
  const expectedWordCount = sum("expectedWordCount");
  const exactCriticalMatches = sum("exactCriticalMatches");
  const clearCriticalFieldCount = sum("clearCriticalFieldCount");
  const abstainedSpecialFields = sum("abstainedSpecialFields");
  const specialCriticalFieldCount = sum("specialCriticalFieldCount");
  const falselyAcceptedAmbiguousFields = sum("falselyAcceptedAmbiguousFields");
  const ambiguousCriticalFieldCount = sum("ambiguousCriticalFieldCount");
  const wordsWithCompleteReferences = sum("wordsWithCompleteReferences");
  const recognizedWordCount = sum("recognizedWordCount");
  return {
    samples: subset.length,
    characterErrorRate: rate(cerEdits, expectedCharacterCount),
    wordErrorRate: rate(werEdits, expectedWordCount),
    exactCriticalFieldOcrAccuracy: rate(
      exactCriticalMatches,
      clearCriticalFieldCount,
    ),
    criticalFieldAbstentionRecall: rate(
      abstainedSpecialFields,
      specialCriticalFieldCount,
    ),
    ambiguousCriticalFalseAcceptanceRate: rate(
      falselyAcceptedAmbiguousFields,
      ambiguousCriticalFieldCount,
    ),
    ocrSourceReferenceCompleteness: rate(
      wordsWithCompleteReferences,
      recognizedWordCount,
    ),
    criticalFieldOcrCounts: {
      exactMatches: exactCriticalMatches,
      eligible: clearCriticalFieldCount,
    },
    abstentionCounts: {
      flagged: abstainedSpecialFields,
      expectedUncertainOrMissing: specialCriticalFieldCount,
    },
    ambiguousFalseAcceptanceCounts: {
      accepted: falselyAcceptedAmbiguousFields,
      ambiguousCriticalFields: ambiguousCriticalFieldCount,
    },
    sourceReferenceCounts: {
      complete: wordsWithCompleteReferences,
      recognizedWords: recognizedWordCount,
    },
  };
}

const report = {
  label:
    "synthetic-only evaluation; OCR and safety-engine fixtures measured separately from Gemini",
  generatedAt: new Date().toISOString(),
  ocrEngine: "Tesseract.js 7, English traineddata",
  geminiModelConfiguredForOptionalLiveUse: "gemini-3.8-flash",
  geminiLiveEvaluation: {
    status: "PENDING_NO_API_KEY",
    liveCalls: 0,
    reportPath: "gemini-evaluation-report.json",
  },
  note: "Critical-field OCR accuracy is exact-value presence in OCR text. Abstention and ambiguous false acceptance evaluate the deterministic safety engine against labelled synthetic extraction fixtures, not Gemini output. Live Gemini extraction accuracy is reported separately by eval:gemini.",
  training: summarize("train"),
  heldOut: summarize("held-out"),
  samples: measured,
};

await mkdir(dataDirectory, { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
const toPercent = (value: number | null) =>
  value === null ? "N/A" : `${(value * 100).toFixed(1)}%`;
const markdown = [
  "# MEDORA Synthetic Prescription Intelligence Evaluation",
  "",
  `Generated: ${report.generatedAt}`,
  "",
  `OCR engine: ${report.ocrEngine}`,
  "Gemini live integration: pending because GEMINI_API_KEY is unavailable; no external Gemini request was made. `pnpm --filter @medora/api eval:gemini` runs a held-out synthetic-only check when a key is configured.",
  "",
  "Critical-field accuracy below measures exact field-value presence in OCR text, not Gemini extraction. Abstention and ambiguous false-acceptance metrics use labelled synthetic extraction fixtures against the deterministic safety engine.",
  "",
  "| Split | Samples | CER | WER | Critical-field OCR accuracy | Safety abstention recall | Ambiguous false acceptance | OCR reference completeness |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ...(["training", "held-out"] as const).map((label) => {
    const result = report[label === "training" ? "training" : "heldOut"];
    return `| ${label} | ${result.samples} | ${toPercent(result.characterErrorRate)} | ${toPercent(result.wordErrorRate)} | ${toPercent(result.exactCriticalFieldOcrAccuracy)} | ${toPercent(result.criticalFieldAbstentionRecall)} | ${toPercent(result.ambiguousCriticalFalseAcceptanceRate)} | ${toPercent(result.ocrSourceReferenceCompleteness)} |`;
  }),
  "",
  "This is a small synthetic engineering benchmark, not a clinical validation study. Script-style samples are rendered digital approximations rather than real handwriting.",
  "",
].join("\n");
await writeFile(markdownPath, markdown, "utf8");
console.log(markdown);
