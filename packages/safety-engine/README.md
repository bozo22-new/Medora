# MEDORA Safety Engine

The safety engine is a deterministic, Gemini-independent structural validator. It consumes unknown input, validates it against the shared Zod extraction schema, and retains the validated extraction plus its original OCR/Gemini source references.

It does not infer, normalize, fill, or select medication data. It does not perform clinical dosage checks, drug recommendations, contraindication checks, schedule generation, or approval. A result eligible for professional review is not an approval.

## Outcomes

| Outcome            | Meaning                                                                                                                                      | Required next action          | Eligible for professional review |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------- |
| `READY_FOR_REVIEW` | Required structural fields are present, clear, consistent, and traceable.                                                                    | `SEND_TO_PROFESSIONAL_REVIEW` | Yes                              |
| `NEEDS_REVIEW`     | A non-critical field has a structural uncertainty or traceability issue.                                                                     | `REVIEW_FLAGGED_FIELDS`       | Yes                              |
| `ABSTAINED`        | Schema invalid, no medication found, or a critical required field is missing, uncertain, ambiguous, unreadable, conflicting, or untraceable. | `CORRECT_OR_RECAPTURE_SOURCE` | No                               |

The engine treats medicine `name`, `strength`, `dose`, `frequency`, and `duration` as structurally required, matching this milestone's requested fields. This is a completeness policy only, not a clinical rule. Optional contract fields are not inferred to be clinically optional; they simply are not made mandatory by this structural validator.

## Reason codes

| Code                        | Explanation                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `INVALID_EXTRACTION_SCHEMA` | Input fails shared Zod runtime validation.                                                                          |
| `NO_MEDICATIONS_FOUND`      | The extraction contains no medication entries.                                                                      |
| `REQUIRED_FIELD_MISSING`    | A required medication value is null, empty, or whitespace-only.                                                     |
| `FIELD_UNCERTAIN`           | The extraction explicitly marks a field `UNCERTAIN`.                                                                |
| `FIELD_UNREADABLE`          | The extraction explicitly marks a field `UNREADABLE`.                                                               |
| `FIELD_AMBIGUOUS`           | The extraction explicitly marks a field `AMBIGUOUS`; unresolved alternatives are retained.                          |
| `FIELD_STATUS_CONFLICT`     | A `CLEAR` field has no value, or a `MISSING` field has a value.                                                     |
| `CONFLICTING_VALUES`        | More than one distinct alternative exists, or an alternative contradicts the extracted value. No value is selected. |
| `SOURCE_REFERENCE_MISSING`  | A non-empty extracted value has no page/text source reference.                                                      |
| `IMAGE_LOW_RESOLUTION`      | The source image falls below the configured 800 × 600 resolution floor.                                             |
| `IMAGE_BLURRY`              | Laplacian blur variance is below 100.                                                                               |
| `IMAGE_LOW_CONTRAST`        | Grayscale pixel standard deviation is below 20.                                                                     |

Critical flags produce `ABSTAINED`. Non-critical flags produce `NEEDS_REVIEW`. Confidence scores are retained as input metadata but do not determine outcomes or override structural, uncertainty, conflict, or provenance failures. No numeric confidence threshold is used.

Conflict detection is limited to the extraction's explicit `alternatives` array and disagreement between that array and `value`. The engine does not reinterpret raw source text as candidate fields, since a source snippet may contain several fields at once. Future OCR/Gemini adapters must pass unresolved candidates into `alternatives`; original page/text references are retained unchanged.

## Run the synthetic example

From the repository root:

```powershell
pnpm --filter @medora/safety-engine example
```

The printed JSON is generated from the clearly labelled synthetic fixture. To run its tests, use `pnpm --filter @medora/safety-engine test`.
