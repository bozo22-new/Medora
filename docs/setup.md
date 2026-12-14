# Local setup

Requirements: Node.js 24+ (for the built-in SQLite API) and pnpm 11+.

## Windows PowerShell

Install the workspace-pinned pnpm version globally:

```powershell
npm install --global pnpm@11.25.0
```

Close and reopen PowerShell, then confirm `pnpm --version` prints `11.25.0`. If you do not want a global install, invoke pnpm through npm for each command, for example `npx pnpm@11.25.0 install` and `npx pnpm@11.25.0 dev:api`.

## Start MEDORA

1. Install dependencies: `pnpm install`
2. Copy `.env.example` to `.env` if local settings need adjustment.
3. Start the API: `pnpm dev:api`
4. In another terminal, start the web app: `pnpm dev:web`

The API binds to `127.0.0.1:3001`; Vite prints its local URL. Ordered SQLite migrations are applied at API startup in `data/medora.sqlite`. Synthetic source images are stored unchanged under `data/prescription-images/`, outside the public web directory. Do not place real patient information in this development database or image store.

Checks: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, and `pnpm build`.

## Synthetic prescription intelligence

Generate the committed synthetic PNG fixtures and run the OCR/safety evaluation:

```powershell
pnpm --filter @medora/api eval:synthetic
```

The first run downloads Tesseract's public English traineddata. It does not make Gemini calls. Reports are written under `data/synthetic/prescription-intelligence/` with separate `train` and `held-out` samples.

When `GEMINI_API_KEY` is configured, run `pnpm --filter @medora/api eval:gemini` to evaluate Gemini separately on held-out synthetic images only. With no key, it writes a pending report and makes no network call. See `data/synthetic/README.md` for metric definitions and limitations.

The local synthetic upload route is disabled by default. To enable it, set `ALLOW_SYNTHETIC_PROCESSING=true`, `ENABLE_GEMINI_FOR_SYNTHETIC_DATA=true`, and `GEMINI_API_KEY` in the root `.env`; keep the API on loopback and send only the provided synthetic samples. The route accepts one PNG/JPEG under 8 MB using multipart field `image` and header `X-Medora-Synthetic-Data: true`. No Gemini key is exposed to the frontend. The OCR/Gemini endpoint is unavailable in production in this milestone.

## Simulated professional accounts (development only)

Demo sign-in is separate from synthetic upload processing and is disabled by default. It is available only when `NODE_ENV=development` and `MEDORA_DEMO_AUTH_ENABLED=true`. It never verifies professional credentials and must not be used for real patient data.

Generate each password hash in a local interactive terminal; the input is hidden and only the scrypt hash is printed:

```powershell
pnpm --filter @medora/api demo:hash-password
```

Put the resulting hash in `MEDORA_DEMO_PRESCRIBER_PASSWORD_HASH` or `MEDORA_DEMO_PHARMACIST_PASSWORD_HASH`. Set distinct private passwords for the two demo accounts. Generate `MEDORA_DEMO_SESSION_SECRET` as a random secret of at least 32 characters and keep it only in `.env`. The demo usernames default to `demo-prescriber` and `demo-pharmacist`; they can be changed with their corresponding environment variables. Do not put passwords, hashes or session secrets in documentation, source control, or `VITE_` variables.

The local prescriber clarification workflow is restricted to the authenticated simulated PRESCRIBER role. Clarifications create an immutable revision and are revalidated by the deterministic structural safety engine; they do not approve prescriptions or create schedules. Values confirmed by a prescriber are tagged separately from OCR and AI extraction. An optional supporting reference ID is recorded verbatim as an unverified identifier; MEDORA does not validate referenced documents. Keep all examples synthetic.

Set `NODE_ENV=development` explicitly and `MEDORA_DEMO_AUTH_ENABLED=true` only in a local `.env` to show the sign-in screen. `NODE_ENV` has no default; missing or production mode disables/rejects simulated authentication. Keep `API_HOST=127.0.0.1` and `WEB_ORIGIN=http://127.0.0.1:5173`; the API rejects demo auth with a non-loopback binding and Vite uses a strict loopback port. Do not expose either development server to a LAN or public network.

Use distinct, unique, high-entropy passwords for the two demo accounts. The API verifies scrypt hashes asynchronously and limits failed/successful login attempts to 5 per account and 20 per client address per 15 minutes. Limits are in-memory and reset when the API restarts; requests through the local Vite proxy share its loopback client address. Sessions are opaque, HMAC-signed, HttpOnly, SameSite=Strict cookies stored in API process memory and expire after `MEDORA_DEMO_SESSION_TTL_SECONDS` (default 8 hours). Restarting the API invalidates all demo sessions. `Secure` is omitted only because this prototype binds to local HTTP.

Authentication POST routes require the exact `WEB_ORIGIN`. Cookie-authenticated POST routes also require a session-bound CSRF token returned by login/session and sent in `X-Medora-CSRF`. Synthetic prescription processing now requires a demo session and CSRF token as an additional gate; it still requires the synthetic-mode flags, synthetic header and exact fixture SHA-256 allowlist. Authentication cannot enable arbitrary or real-patient uploads.

## Persistent synthetic records

After a fixture is accepted, the API returns a stable prescription ID, version ID and version number. The workspace adds `?prescriptionId=<id>` to the URL so the current persisted record can be reloaded after refresh. Version history is available in the review workspace. Original bytes are fetched from an authenticated API image route; filesystem paths are never returned.

Provider errors create a failed processing attempt and leave the record in `PROCESSING_FAILED` without an extraction version. Use the explicit retry control to start another attempt against the same synthetic image and prescription ID. The API uses short SQLite transactions for state/version/attempt/audit updates and keeps provider calls outside transactions. Retry requests carry the expected current version, so stale or concurrent retries fail with a conflict.

Migration files are ordered and immutable after application. The API verifies saved SHA-256 checksums and stops startup on mismatch or migration failure. Version snapshots and system audit events reject SQLite UPDATE/DELETE statements. These safeguards do not make a local SQLite file tamper-proof against a person with direct file access. No retention period or deletion policy is set; the local prototype stores synthetic fixture bytes until local data is removed manually.
