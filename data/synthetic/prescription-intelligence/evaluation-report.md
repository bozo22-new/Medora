# MEDORA Synthetic Prescription Intelligence Evaluation

Generated: 2026-12-13T16:23:42.935Z

OCR engine: Tesseract.js 7, English traineddata
Gemini live integration: pending because GEMINI_API_KEY is unavailable; no external Gemini request was made. `pnpm --filter @medora/api eval:gemini` runs a held-out synthetic-only check when a key is configured.

Critical-field accuracy below measures exact field-value presence in OCR text, not Gemini extraction. Abstention and ambiguous false-acceptance metrics use labelled synthetic extraction fixtures against the deterministic safety engine.

| Split    | Samples |  CER |   WER | Critical-field OCR accuracy | Safety abstention recall | Ambiguous false acceptance | OCR reference completeness |
| -------- | ------: | ---: | ----: | --------------------------: | -----------------------: | -------------------------: | -------------------------: |
| training |      13 | 0.3% |  0.6% |                       96.6% |                   100.0% |                       0.0% |                     100.0% |
| held-out |      10 | 4.7% | 13.5% |                       78.3% |                   100.0% |                       0.0% |                     100.0% |

This is a small synthetic engineering benchmark, not a clinical validation study. Script-style samples are rendered digital approximations rather than real handwriting.
