# MEDORA architecture

MEDORA is an independent project. It does not import, call, or reuse MediSense.

```text
synthetic PNG/JPEG
      │
      ▼
apps/api image validation + read-only quality metrics
      │ original bytes                         ┌──> Gemini (backend only)
      ├──> Tesseract.js OCR ── text/tokens ────┘
      │     page, source IDs, word boxes              │ structured extraction
      │                                               ▼
      └────────────────────────────────> Zod contracts → deterministic safety engine
                                                        │
                                                        ▼
                                               validation result only
```

## Providers

- `TesseractOcrProvider` runs Tesseract.js English OCR locally. It returns the original recognized text, word-level confidence, page number, source ID, and bounding box. Zero-confidence words and empty pages are explicitly marked unreadable.
- `GeminiExtractionProvider` uses the official `@google/genai` SDK and model `gemini-3.8-flash`. It receives the source image and OCR token catalog only when backend environment flags enable synthetic Gemini processing. The model must cite OCR source IDs; the adapter resolves each citation to the exact OCR word and region and rejects invented IDs.
- The extraction is validated by the existing Zod contract and then passed to `@medora/safety-engine`. Image-quality warnings are passed as critical safety blockers. Gemini cannot change or bypass that result.

All providers remain behind `@medora/providers` interfaces. TTS remains a mock. No schedule or professional approval operation exists.

## Image handling

The API accepts one PNG/JPEG image, at most 8 MiB and 20 megapixels. Image type and decoded format must match. Sharp computes grayscale contrast standard deviation and Laplacian blur variance for measurement only. It does not rewrite source bytes. Images below 800 × 600, blur variance below 100, or contrast deviation below 20 produce critical quality flags, which force `ABSTAINED`. These thresholds are simple engineering heuristics calibrated on this small synthetic set, not validated for clinical use.

## Synthetic-only boundary

The multipart route `/synthetic/prescriptions/process` is disabled by default, disabled in production, requires `ALLOW_SYNTHETIC_PROCESSING=true`, `ENABLE_GEMINI_FOR_SYNTHETIC_DATA=true`, a backend `GEMINI_API_KEY`, and the `X-Medora-Synthetic-Data: true` header. This flag is a development guard, not a way to identify real data; only the repository's synthetic fixtures may be sent. Request bodies, OCR text, model responses, and keys are not logged or persisted.

## Evaluation

The generated set and report live under `data/synthetic/prescription-intelligence/`. It uses separate train and held-out samples and measures Tesseract character/word error, exact critical-field OCR text presence, safety-engine abstention on labeled missing/uncertain fields, ambiguous-critical false acceptance against gold synthetic extraction fixtures, and OCR source-reference completeness. Gemini's live field extraction accuracy is reported as not measured when no API key is configured; no mock result is presented as a Gemini benchmark.
