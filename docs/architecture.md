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
                                               validated immutable snapshot
                                                        │
                       ┌────────────────────────────────┴───────────────────┐
                       ▼                                                    ▼
                  SQLite records, versions, attempts, audit events      original image store
```

## Providers

- `TesseractOcrProvider` runs Tesseract.js English OCR locally. It returns the original recognized text, word-level confidence, page number, source ID, and bounding box. Zero-confidence words and empty pages are explicitly marked unreadable.
- `GeminiExtractionProvider` uses the official `@google/genai` SDK and model `gemini-3.8-flash`. It receives the source image and OCR token catalog only when backend environment flags enable synthetic Gemini processing. The model must cite OCR source IDs; the adapter resolves each citation to the exact OCR word and region and rejects invented IDs.
- The extraction is validated by the existing Zod contract and then passed to `@medora/safety-engine`. Image-quality warnings are passed as critical safety blockers. Gemini cannot change or bypass that result.

All providers remain behind `@medora/providers` interfaces. TTS remains a mock. No schedule or professional approval operation exists.

## Persistence and lifecycle

The API applies ordered migrations at startup. `001_initial.sql` is retained unchanged; migration 002 adds the stable synthetic prescription, original image metadata, immutable pipeline versions, processing attempts, and append-only audit events. Applied migration SHA-256 checksums are checked on every startup. A migration runs inside a short SQLite transaction; startup fails if it cannot complete or a recorded checksum differs.

Accepted fixture image bytes are stored unchanged under `data/prescription-images/`, outside Vite's public directory. The database stores an opaque random storage key, verified MIME type, byte length, and SHA-256. Files are retrieved only through authenticated API routes. Startup cleans temporary and unreferenced image files. Storage retention and deletion policy remain undecided.

Each accepted upload creates one stable prescription ID and processing attempt. A valid pipeline response is inserted as an immutable version and atomically linked to the record with the resulting state and successful attempt. A safety-engine abstention is `ABSTAINED`; a provider or persistence processing failure is `PROCESSING_FAILED` and creates no extraction version. An explicit retry reuses the prescription and original image, records another attempt, and creates a new version only if a complete valid pipeline response is produced. Retry requests include the expected current version number; stale or concurrent operations receive a conflict.

System lifecycle events use actor `MEDORA_SYSTEM`. In the synthetic clarification workflow, a prescriber clarification creates an immutable professional revision with its parent version, a separate immutable clarification record, a current-version pointer update, and an append-only audit event in one SQLite transaction. Clarified fields carry simulated prescriber provenance, have no inherited OCR citations, and retain their previous citations in the immutable parent snapshot. Supporting reference IDs are stored as unverified identifiers only; MEDORA does not fetch, authenticate, or validate referenced documents. The audit event stores identifiers, changed field paths, actor type, and the safety outcome rather than the proposed values. Version, clarification, and audit UPDATE/DELETE operations are rejected by triggers. This prevents ordinary application changes and accidental edits; a person with direct access to the SQLite file can still alter the database. It is not tamper-proof audit storage.

Authenticated retrieval endpoints return the record, attempts, current version, version history, clarification history, and original image bytes. Clarification POST is gated by the server-side simulated `PRESCRIBER` role and synthetic-only API gates. It accepts explicit changes to the contract's allowed medication fields, rejects stale versions, and re-runs the deterministic structural safety engine. It never approves a prescription or creates a medication schedule. Simulated demo identities are not verified professionals. All persisted records and images remain synthetic-only.

The professional workflow view derives actions from the current prescription state and records attached to the exact current version. Pharmacist review is available only for `NEEDS_REVIEW`; dispensing verification additionally requires a `REVIEWED` pharmacist review for that same version. Clarification requests, unable-to-verify outcomes, and dispensing mismatches remain distinct version-linked events. Mismatches are marked escalated without modifying prescription instructions. New versions retain old actions in history but do not inherit those actions as current-version status. The UI combines processing attempts, versions, clarifications, reviews, and dispensing verifications into a timestamped history.

## Development-only demo authentication

`apps/api/src/demo-auth.ts` provides server-side simulated `PRESCRIBER` and `PHARMACIST` roles only when `NODE_ENV=development` is explicit, `MEDORA_DEMO_AUTH_ENABLED=true`, and the API binds to loopback. Credentials are verified asynchronously against backend-only scrypt hashes. Login attempts are limited per account and client address in an in-memory sliding window. An opaque HMAC-signed HttpOnly/SameSite cookie references an in-memory session; state-changing requests require the exact configured web Origin and a session-bound CSRF token. Role middleware derives the role from that server session; it does not trust request role fields. Sessions are process-local and expire. These are test identities, not verified professionals.

## Image handling

The API accepts one PNG/JPEG image, at most 8 MiB and 20 megapixels. Image type and decoded format must match. Sharp computes grayscale contrast standard deviation and Laplacian blur variance for measurement only. It does not rewrite source bytes. Images below 800 × 600, blur variance below 100, or contrast deviation below 20 produce critical quality flags, which force `ABSTAINED`. These thresholds are simple engineering heuristics calibrated on this small synthetic set, not validated for clinical use.

## Synthetic-only boundary

The multipart route `/synthetic/prescriptions/process` is disabled by default, disabled outside explicit development mode and in production, requires a demo session plus CSRF token, `ALLOW_SYNTHETIC_PROCESSING=true`, `ENABLE_GEMINI_FOR_SYNTHETIC_DATA=true`, a backend `GEMINI_API_KEY`, the configured web Origin and `X-Medora-Synthetic-Data: true` header. The header and auth are development gates, not a way to identify real data; the fixture SHA-256 allowlist remains the content restriction. Only repository synthetic fixtures may be sent. Request bodies, OCR text, model responses, and keys are not logged or persisted.

## Evaluation

The generated set and report live under `data/synthetic/prescription-intelligence/`. It uses separate train and held-out samples and measures Tesseract character/word error, exact critical-field OCR text presence, safety-engine abstention on labeled missing/uncertain fields, ambiguous-critical false acceptance against gold synthetic extraction fixtures, and OCR source-reference completeness. Gemini's live field extraction accuracy is reported as not measured when no API key is configured; no mock result is presented as a Gemini benchmark.
