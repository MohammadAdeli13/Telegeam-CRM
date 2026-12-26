# contracts

`openapi.json` is the **single source of truth** for the HTTP API.

## Rules (ADR-0001 §3)

1. `openapi.json` is **generated from the backend build** — never hand-edited.
2. `frontend/src/types/api.d.ts` is regenerated from it with `openapi-typescript` — never hand-edited.
3. CI fails the build on drift in either direction: `backend-build` regenerates `openapi.json` from the backend and fails if it differs from the committed contract, and `contract-check` regenerates `frontend/src/types/api.d.ts` from the committed contract and fails on diff.

## Regenerating

```bash
# 1. Backend emits the document
cd backend
dotnet run --project src/TelegramCrm.Api -- --generate-openapi ../contracts/openapi.json

# 2. Frontend types
cd ../frontend
pnpm gen:api
```

## Status

Current: `openapi.json` covers 127 paths / 166 operations and is regenerated
from the backend (never hand-edited). Its `info.version` (`1.0.0`) is the API
document version, not the product release version.
