import { SYNTHETIC_EXTRACTION } from "@medora/contracts";
import { validatePrescription } from "./index.js";

const extraction = structuredClone(SYNTHETIC_EXTRACTION);
const medication = extraction.medications[0];
if (!medication) throw new Error("Synthetic fixture has no medication entry");

for (const [field, value] of [
  ["strength", "SYNTHETIC STRENGTH"],
  ["dose", "SYNTHETIC DOSE"],
  ["frequency", "SYNTHETIC FREQUENCY"],
  ["duration", "SYNTHETIC DURATION"],
] as const) {
  medication[field] = {
    value,
    confidence: 0.95,
    uncertainty: "CLEAR",
    sources: [{ page: 1, text: value }],
  };
}

const missingNameExtraction = structuredClone(extraction);
const missingNameMedication = missingNameExtraction.medications[0];
if (!missingNameMedication) {
  throw new Error("Synthetic fixture has no medication entry");
}
missingNameMedication.name = {
  value: null,
  confidence: 0.99,
  uncertainty: "MISSING",
  sources: [],
};

const summarize = (input: typeof extraction) => {
  const result = validatePrescription(input);
  return {
    overallStatus: result.overallStatus,
    eligibleForProfessionalReview: result.eligibleForProfessionalReview,
    requiredNextAction: result.requiredNextAction,
    flaggedFields: result.flaggedFields.map(
      ({ path, reasonCode, explanation, sources }) => ({
        path,
        reasonCode,
        explanation,
        sources,
      }),
    ),
  };
};

console.log(
  JSON.stringify(
    {
      completeSynthetic: summarize(extraction),
      missingNameSynthetic: summarize(missingNameExtraction),
    },
    null,
    2,
  ),
);
