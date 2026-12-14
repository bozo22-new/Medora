import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { UncertaintyStatusSchema } from "@medora/contracts";
import type { GeminiProvider, OcrResult } from "./index.js";

const DraftFieldSchema = z.object({
  value: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  uncertainty: UncertaintyStatusSchema,
  sourceIds: z.array(z.string()),
  alternatives: z.array(z.string()),
});

const DraftMedicationSchema = z.object({
  name: DraftFieldSchema,
  strength: DraftFieldSchema,
  dosageForm: DraftFieldSchema,
  dose: DraftFieldSchema,
  route: DraftFieldSchema,
  frequency: DraftFieldSchema,
  duration: DraftFieldSchema,
  quantity: DraftFieldSchema,
  instructions: DraftFieldSchema,
  foodInstructions: DraftFieldSchema,
});

const GeminiDraftSchema = z.object({
  patientName: DraftFieldSchema,
  prescriberName: DraftFieldSchema,
  prescriptionDate: DraftFieldSchema,
  medications: z.array(DraftMedicationSchema),
  notes: z.array(DraftFieldSchema),
});

const NullableStringSchema = {
  anyOf: [{ type: "string" }, { type: "null" }],
};
const NullableConfidenceSchema = {
  anyOf: [{ type: "number", minimum: 0, maximum: 1 }, { type: "null" }],
};
const DraftFieldJsonSchema = {
  type: "object",
  properties: {
    value: NullableStringSchema,
    confidence: NullableConfidenceSchema,
    uncertainty: {
      type: "string",
      enum: ["CLEAR", "UNCERTAIN", "MISSING", "UNREADABLE", "AMBIGUOUS"],
    },
    sourceIds: { type: "array", items: { type: "string" } },
    alternatives: { type: "array", items: { type: "string" } },
  },
  required: ["value", "confidence", "uncertainty", "sourceIds", "alternatives"],
  additionalProperties: false,
};
const MedicationJsonSchema = {
  type: "object",
  properties: Object.fromEntries(
    [
      "name",
      "strength",
      "dosageForm",
      "dose",
      "route",
      "frequency",
      "duration",
      "quantity",
      "instructions",
      "foodInstructions",
    ].map((key) => [key, DraftFieldJsonSchema]),
  ),
  required: [
    "name",
    "strength",
    "dosageForm",
    "dose",
    "route",
    "frequency",
    "duration",
    "quantity",
    "instructions",
    "foodInstructions",
  ],
  additionalProperties: false,
};

export const GEMINI_EXTRACTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    patientName: DraftFieldJsonSchema,
    prescriberName: DraftFieldJsonSchema,
    prescriptionDate: DraftFieldJsonSchema,
    medications: { type: "array", items: MedicationJsonSchema },
    notes: { type: "array", items: DraftFieldJsonSchema },
  },
  required: [
    "patientName",
    "prescriberName",
    "prescriptionDate",
    "medications",
    "notes",
  ],
  additionalProperties: false,
} as const;

type GoogleGenAIClient = Pick<GoogleGenAI, "models">;

export class GeminiCitationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiCitationError";
  }
}

/** Backend-only Gemini extractor. Model citations are resolved to OCR tokens. */
export class GeminiExtractionProvider implements GeminiProvider {
  private readonly client: GoogleGenAIClient;

  constructor(
    private readonly options: {
      apiKey: string;
      model: string;
      timeoutMs?: number;
    },
    client?: GoogleGenAIClient,
  ) {
    this.client = client ?? new GoogleGenAI({ apiKey: options.apiKey });
  }

  async extractPrescription(input: {
    ocr: OcrResult;
    imageQuality: {
      width: number;
      height: number;
      format: "png" | "jpeg";
      bytes: number;
      blurVariance: number;
      contrastStandardDeviation: number;
      warnings: Array<"LOW_RESOLUTION" | "BLURRY" | "LOW_CONTRAST">;
    };
    image: Uint8Array;
    mimeType: string;
  }) {
    const sourceCatalog = input.ocr.pages.flatMap((page) =>
      page.words
        .filter((word) => word.text.length > 0)
        .map((word) => ({
          sourceId: word.sourceId,
          page: word.page,
          text: word.text,
          confidence: word.confidence,
          region: word.region,
          unreadable: word.unreadable,
        })),
    );
    const prompt = [
      "Extract only text supported by this synthetic prescription image and its OCR token catalog.",
      "This is synthetic development data, not real patient data.",
      "Do not infer, complete, normalize, recommend, or invent any medicine or instructions.",
      "Return null with uncertainty MISSING, UNCERTAIN, UNREADABLE, or AMBIGUOUS when evidence is absent or unclear.",
      "If multiple readings are plausible, leave value null, mark AMBIGUOUS, and put every plausible verbatim reading in alternatives. Never choose one merely because it seems more likely.",
      "Include sourceIds for every non-null field value; sourceIds must exactly match entries in the OCR token catalog. Do not invent source IDs or source text.",
      "Use the exact OCR token spelling in values. Confidence is metadata only and must not replace uncertainty.",
      "Extract medicine name, strength, dosage form, dose, route, frequency, duration, quantity, general instructions, and food instructions.",
      "For absent fields, use value null, confidence null, uncertainty MISSING, empty sourceIds, and empty alternatives.",
      `Image quality warnings: ${input.imageQuality.warnings.join(", ") || "none"}. Do not enhance or repair the source image.`,
      `OCR text:\n${input.ocr.text}`,
      `OCR token catalog:\n${JSON.stringify(sourceCatalog)}`,
    ].join("\n\n");

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const abortController = new AbortController();
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        abortController.abort();
        reject(new Error("Gemini extraction timed out"));
      }, this.options.timeoutMs ?? 30_000);
    });
    let response: Awaited<
      ReturnType<GoogleGenAIClient["models"]["generateContent"]>
    >;
    try {
      response = await Promise.race([
        this.client.models.generateContent({
          model: this.options.model,
          contents: [
            {
              role: "user",
              parts: [
                { text: prompt },
                {
                  inlineData: {
                    mimeType: input.mimeType,
                    data: Buffer.from(input.image).toString("base64"),
                  },
                },
              ],
            },
          ],
          config: {
            abortSignal: abortController.signal,
            temperature: 0,
            responseMimeType: "application/json",
            responseJsonSchema: GEMINI_EXTRACTION_JSON_SCHEMA,
          },
        }),
        timeoutPromise,
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }

    const responseText = response.text;
    if (!responseText) {
      throw new Error("Gemini returned no structured extraction content");
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(responseText);
    } catch {
      throw new Error("Gemini returned malformed JSON");
    }
    const parsedDraft = GeminiDraftSchema.safeParse(decoded);
    if (!parsedDraft.success) {
      throw new Error("Gemini returned incomplete or invalid structured data");
    }
    const draft = parsedDraft.data;
    const sourceById = new Map(
      sourceCatalog.map((source) => [source.sourceId, source]),
    );

    const resolveField = (field: z.infer<typeof DraftFieldSchema>) => {
      if (field.value !== null && field.uncertainty !== "CLEAR") {
        throw new Error(
          "Gemini returned a value with a non-clear uncertainty status",
        );
      }
      if (field.uncertainty === "CLEAR" && field.value === null) {
        throw new Error("Gemini returned an incomplete CLEAR field");
      }
      const sources = field.sourceIds.map((sourceId) => {
        const source = sourceById.get(sourceId);
        if (!source) {
          throw new GeminiCitationError(
            "Gemini returned a source ID absent from the OCR token catalog",
          );
        }
        return {
          sourceId: source.sourceId,
          origin: "OCR" as const,
          page: source.page,
          text: source.text,
          region: source.region,
        };
      });

      return {
        value: field.value,
        confidence: field.confidence,
        uncertainty: field.uncertainty,
        sources,
        provenance: { kind: "GEMINI_EXTRACTED" as const },
        ...(field.alternatives.length > 0
          ? { alternatives: field.alternatives }
          : {}),
      };
    };

    return {
      patientName: resolveField(draft.patientName),
      prescriberName: resolveField(draft.prescriberName),
      prescriptionDate: resolveField(draft.prescriptionDate),
      medications: draft.medications.map((medication) => ({
        name: resolveField(medication.name),
        strength: resolveField(medication.strength),
        dosageForm: resolveField(medication.dosageForm),
        dose: resolveField(medication.dose),
        route: resolveField(medication.route),
        frequency: resolveField(medication.frequency),
        duration: resolveField(medication.duration),
        quantity: resolveField(medication.quantity),
        instructions: resolveField(medication.instructions),
        foodInstructions: resolveField(medication.foodInstructions),
      })),
      notes: draft.notes.map(resolveField),
    };
  }
}
