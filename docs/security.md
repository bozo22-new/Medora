# Security baseline

- Gemini keys remain backend-only in `.env`; never use `VITE_`-prefixed credentials. Provider prompts and outputs are not logged.
- `.env` and SQLite files are excluded from Git. The checked-in environment example contains no credentials.
- The API binds to loopback by default. The synthetic image route is disabled by default and hard-disabled in production.
- The route also requires an explicit synthetic-data header and SHA-256 membership in the generated fixture manifest. It accepts only repository-generated synthetic PNG/JPEG files in the current milestone.
- The route does not persist uploaded images. OCR text, provider payloads, and API keys are not written to logs.
- Gemini calls require both explicit synthetic-mode environment flags and a backend key. All Gemini network calls are made in the API process; the frontend has no provider integration.
- Do not submit real patient information. The local header/flags are a development gate, not a classifier for real patient data.
- Image dimensions, file size, MIME/decoded format, blur, and contrast are checked before OCR. Original bytes are passed through unchanged; quality analysis does not enhance or rewrite them.
- OCR/Gemini extraction is runtime validated, citations must map to existing OCR source IDs, and deterministic safety outcomes remain authoritative.
- Authentication, authorization, encryption, retention/deletion, audit logging, provider data governance, and production upload controls remain necessary before any real-data pilot.
