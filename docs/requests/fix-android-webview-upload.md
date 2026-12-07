# Fix request — Android WebView image upload (`NotReadableError` before `fetch`)

**Status:** in progress · **Branch:** `fix/android-webview-file-upload` · **Opened:** 2026-12-06

## Reported symptom (production, real device)

- Telegram Web (desktop/browser): every image upload succeeds.
- **Telegram-Android 13.4.4 (Samsung SM-G988B)**: some picks — including a 200 KB JPG — show
  `app.errorGeneric` («ارتباط برقرار نشد. یک بار دیگر امتحان کنید.») and **no POST ever reaches
  Nginx**. The copy is *not* `errors.upload_failed` («بارگذاری انجام نشد…»), which is the code the
  transport layer returns.

## Verified root cause

The generic copy proves the failure happens **before** `fetch()`: `await file.arrayBuffer()`
inside `frontend/src/shared/api/uploads.ts` throws a `DOMException` (`NotReadableError`) that no
caller handles, and the mutation surfaces it as the generic error.

The trigger is a race in the picker handlers: they clear `event.target.value` **inside
`onChange`**, immediately after handing the `File` to an async mutation that reads it later.
Clearing the input releases the Android WebView's `content://` URI, so the later read fails.

- `frontend/src/features/merchant/MerchantSettingsPage.tsx` (logo / default-image picker)
- `frontend/src/features/merchant/MerchantProductsPage.tsx` (multi-image queue)
- `frontend/src/features/storefront/StorefrontOrderDetailPage.tsx` and
  `StorefrontCartPage.tsx` carried the same input without a reset (same-file re-selection was
  impossible) and no read hardening.

## Contract (frontend only)

1. **Reset the picker on open, never in `onChange`.** `onChange` hands the `File` over untouched;
   `onClick` clears `currentTarget.value` so re-selecting the same file still fires `change`.
   Applies to every `input[type="file"]` in `frontend/src/`.
2. **Client-side type validation** accepts the current MIME allow-list plus the legacy
   `image/jpg` alias and an **empty `file.type`** when `file.name` ends in
   `.jpg/.jpeg/.png/.webp/.gif` (shared helper `frontend/src/shared/lib/image-file.ts`).
3. **`uploads.ts` never lets a read `DOMException` escape.** The read chain inside `appendFile`:
   `file.arrayBuffer()` → `FileReader.readAsArrayBuffer` → native canvas decode
   (`createObjectURL` → `Image` → `canvas.toBlob`, object URL revoked on every settle path)
   → append the raw picker `File` as the last chance for `fetch`. Only if that append also throws
   does the call return `{ error: { code: 'file_read_failed' } }`.
   > Accepted deviation: the raw append still runs for an empty-`file.type` pick even though the
   > backend maps that part to `application/octet-stream` and rejects it before the magic-byte
   > sniff, so such a pick ends on `unsupported_media_type` rather than `file_read_failed`. The
   > owner's contract names the raw append as step (4) and reserves `file_read_failed` for a
   > failing append, so this is left as specified.
4. **Compression**: a non-GIF image above 1.5 MB is re-encoded through canvas at quality 0.82,
   longest side 1600 px (512 px for the shop logo). Without canvas the original bytes are used.
   > Reconciliation: a `image/png` pick keeps a PNG output (alpha preserved) instead of the JPEG
   > re-encode, because a transparent logo would otherwise flatten to black on the 512 px logo
   > path; every other type (camera JPEG/WebP) still ships JPEG q0.82 as specified. A PNG
   > re-encode that still exceeds the server's 5 MB cap falls back to the JPEG encode.
   > The canvas decode also carries a 10 s settle guard so a WebView that never fires
   > `onload`/`onerror` falls through instead of hanging the upload.
5. **ASCII multipart name**: `upload.jpg|png|webp|gif`, derived from the bytes actually sent
   (`blob.type`, falling back to the picker MIME) — never a Persian file name in server logs.
6. **Retry**: `uploadShopLogo` and `uploadDefaultProductImage` are idempotent replacements, so
   they opt into the single network retry; `uploadProductImage` stays unretried (a blind re-send
   could append a duplicate image); `uploadOrderReceipt` keeps its retry.
7. **Error mapping**: `file_read_failed` and `unsupported_media_type` join `PROBLEM_CODE_KEYS`
   in `frontend/src/shared/api/client.ts`, with copy in both locales.
8. **Zero CSS bytes** and no new package: the bundle budget after PR #38 leaves ~104 B of CSS and
   ~3.6 KB of total-JS headroom, so `uploads.ts` stays minimal and no stylesheet file changes.

## Tests / gates

- Vitest: `arrayBuffer` rejection → `FileReader` fallback; all-reads-failed → raw `File` sent;
  raw append failure → `file_read_failed` and no `fetch`; empty MIME + `.jpg` accepted; ASCII
  multipart name; retry for logo/default-image and no retry for product image;
  `problemMessage` mapping for both new codes (both locales).
- Picker reset is pinned on `MerchantSettingsPage` and `MerchantProductsPage` by spying on the
  DOM `value` setter: `onChange` must not write, `onClick` must write `''`.
- Gates: `bash scripts/verify-local.sh frontend` (typecheck, lint, tokens:check, test, build,
  bundle budget) + `qasec` review; PR opened, no merge, no deploy.
