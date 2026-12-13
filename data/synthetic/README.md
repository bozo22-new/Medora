# Synthetic development fixtures

# Synthetic development data

Every prescription image in `prescription-intelligence/` is generated locally and marked “SYNTHETIC TEST ONLY · NOT A PRESCRIPTION”. No real patient information is used. The data contains neutral placeholder strings, not medication directions.

The benchmark has 23 generated images: 13 in the development/training split and 10 held-out. The held-out set is separate for reporting; it does not tune the OCR engine or safety engine. Fixture categories include standard and compact print, two-column and rotated layouts, digitally simulated script-style text, blur, low contrast, low resolution, missing fields, unreadable names, competing strength readings (50 mg vs 500 mg), and conflicting frequency candidates.

Run `pnpm --filter @medora/api eval:synthetic` to regenerate images and update `prescription-intelligence/evaluation-report.{json,md}`. OCR is Tesseract.js 7 with English traineddata. CER/WER are normalized text edit rates. Critical-field OCR accuracy measures exact expected text presence, not semantic interpretation. The safety abstention and ambiguous false-acceptance rates use labelled synthetic extraction fixtures, not Gemini output.

Run `pnpm --filter @medora/api eval:gemini` to make held-out synthetic-only Gemini requests when `GEMINI_API_KEY` is configured. It writes a separate `gemini-evaluation-report.json`. Without a key it records a pending status and sends no request. Live Gemini accuracy is not part of the OCR benchmark.

Script-style images are digitally typeset approximations, not real handwriting. These measurements are small engineering checks and do not establish clinical safety or production readiness.
