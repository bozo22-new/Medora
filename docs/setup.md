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

The API binds to `127.0.0.1:3001`; Vite prints its local URL. SQLite is initialized at `data/medora.sqlite` on API startup. Do not place real patient information in this development database.

Checks: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, and `pnpm build`.

## Synthetic prescription intelligence

Generate the committed synthetic PNG fixtures and run the OCR/safety evaluation:

```powershell
pnpm --filter @medora/api eval:synthetic
```

The first run downloads Tesseract's public English traineddata. It does not make Gemini calls. Reports are written under `data/synthetic/prescription-intelligence/` with separate `train` and `held-out` samples.

When `GEMINI_API_KEY` is configured, run `pnpm --filter @medora/api eval:gemini` to evaluate Gemini separately on held-out synthetic images only. With no key, it writes a pending report and makes no network call. See `data/synthetic/README.md` for metric definitions and limitations.

The local synthetic upload route is disabled by default. To enable it, set `ALLOW_SYNTHETIC_PROCESSING=true`, `ENABLE_GEMINI_FOR_SYNTHETIC_DATA=true`, and `GEMINI_API_KEY` in the root `.env`; keep the API on loopback and send only the provided synthetic samples. The route accepts one PNG/JPEG under 8 MB using multipart field `image` and header `X-Medora-Synthetic-Data: true`. No Gemini key is exposed to the frontend. The OCR/Gemini endpoint is unavailable in production in this milestone.
