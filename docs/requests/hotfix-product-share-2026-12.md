# Hotfix request — product share (startapp budget + PDP share gesture)

**Status:** in progress · **Branch:** `fix/hotfix-startapp-share-gesture` · **Opened:** 2026-12-03

## Reported symptoms (real Telegram client, merchant + storefront)

1. **Storefront link share works**: `kind='shop'` produced a clean prepared message
   (`shareMessage` → share sheet, message delivered via `@Tlgrm_CRM_bot`).
2. **Product share falls back to a raw link**: `kind='product'` never produced the prepared
   message. The observed `startapp` payload was
   `shop_dsadasadca__p_t6qXPfQRUUmFhRNO6ava4w` — 41 characters — while
   `MiniAppLinkBuilder.BuildProductLink` returns `null` above a 32-character slug, so
   `POST /api/v1/telegram/prepared-share` answered `503 share_unavailable`.
3. **Storefront PDP share button is dead on tap** (`StorefrontProductDetailPage.tsx`), while the
   same action in the merchant product list works.

## Verified root causes

- **B1 — wrong `startapp` cap.** Telegram documents 64 characters for the legacy `start`
  payload (referral links) but **512 characters** (`[A-Za-z0-9_-]`) for the Mini App
  `startapp` query parameter. The code applied the 64-character cap, so every product payload
  above 32 slug characters was rejected even though the official budget is far larger.
- **B2 — share API calls issued outside the tap gesture.** The PDP handler `await`s
  `POST /api/v1/telegram/prepared-share` and only then calls `sharePreparedMessage` or the
  `t.me/share/url` fallback. When the POST fails (B1 → `503`, or an anonymous 401 on the
  storefront), `openTelegramLink` runs after the network round-trip; mobile WebViews drop that
  navigation because the user gesture has expired, and the swallowed `catch` hides it — the
  button looks dead. The merchant list calls the same helper synchronously inside the click, and
  the dashboard's `shareMessage` tolerates the async gap, which is why only the PDP failed.

Browser probe on the built app (Chromium, Telegram stub, stubbed API): the PDP click handler
does run and, when the POST resolves, `shareMessage('pm-1')` is called — so the wiring and
hit-testing are fine; the failure is purely the deferred call and the 503.

## Contract

### Backend (`MiniAppLinkBuilder` + prepared-share)

- `MaxStartAppLength = 512` (official Telegram Mini App limit, `[A-Za-z0-9_-]`).
- `MaxProductLinkSlugLength` is derived from that budget
  (`512 - len("shop_") - len("__p_") - 22 = 481`), so every legal slug (3..40) produces a
  product link; no product payload can ever approach the cap.
- `POST /api/v1/telegram/prepared-share` with `kind='product'` and slugs of 10–50 characters
  (e.g. `dsadasadca`, `shop_dsadasadca__p_t6qXPfQRUUmFhRNO6ava4w` as the resulting payload)
  returns `200` + `preparedMessageId`, and the Bot API command's `message_text` is exactly
  `<a href="{productUrl}">{escapedName}</a>\n{escaped price + currency}` — no raw URL line.
- `503 share_unavailable` stays the answer only when the link genuinely cannot be built
  (missing/invalid bot username or Mini App short name, Bot API failure).
- `MiniAppProductUrl` DTOs stay non-null for every legal slug.

### Frontend (`StorefrontProductDetailPage`)

- The prepared message id is prefetched while the page is idle (inside Telegram, Bot API 8.0+,
  product loaded), cached per product with a short TTL and de-duplicated.
- The tap handler opens the share UI **synchronously**: prefetched id → `sharePreparedMessage`,
  otherwise `shareProduct` (`t.me/share/url` → `openTelegramLink`) in the same tick. A refresh
  is fired after the tap for the next one. No share call may sit behind an `await`.
- Both branches must open a share sheet on mobile Telegram and behave identically to the shop /
  merchant-list share. No error surface is added; failures stay silent.

## Tests / gates

- Backend unit: 41-character payload produced; boundaries 3/32/40/50-char slugs; the 512 cap
  and the derived slug ceiling; no null below the cap.
- Backend integration: product share with a 41-character `startapp` is `200` with the exact
  clean `message_text`; 503 only for an unusable link configuration.
- Frontend: PDP tap uses the prefetched id synchronously; when the prefetch has not resolved
  (or fails), the `t.me/share/url` fallback opens synchronously on the same tap.
- Combined gate: `dotnet build` (warnings-as-errors) + unit/integration tests (Postgres),
  `pnpm typecheck && lint && tokens:check && test && build && bundle:check`.
