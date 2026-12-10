# ADR-0012 — Full Screen safe-area tokens, and the v0.3.0-b6 bundle raise

- **Status:** accepted
- **Date:** 2026-12-10
- **Wave:** `v0.3.0-b6-fullscreen-and-audit-wave2`
- **Supersedes nothing.** Amends the ceiling stated in ADR-0011; the method is unchanged
  (ADR-0009 §2.10: measurement rounded up **plus** a reserve, never a round kB).

## 1. Context — the app was unreadable in BotFather's Full Screen mode

With the Mini App display mode set to **Full Screen** (Bot API 8.0+), Telegram paints the
web view over the whole screen, under the status bar and under its own floating controls
(`×` close, `⌄`, `⋮`). Until b6 the app padded with `env(safe-area-inset-*)` only:

- `env(safe-area-inset-top)` is **0** on Android, so the `/auth` header, the language/theme
  switches, the merchant and storefront sticky headers, and the close buttons of every
  modal/sheet/lightbox rendered between `y=0` and `y≈72px` — directly underneath Telegram's
  buttons. Measured on the b6 baseline build: header controls at `y=4…50`, lightbox close at
  `y=4`.
- `env(safe-area-inset-bottom)` is **0** there too, so bottom navigation and sticky action
  bars sat under Telegram's bottom bar and the home indicator.

Telegram exposes the real geometry as `WebApp.safeAreaInset` and
`WebApp.contentSafeAreaInset`, and fires `safeAreaChanged`, `contentSafeAreaChanged`,
`fullscreenChanged` and `viewportChanged` when it changes. Both are **0** outside Full
Screen, which is exactly why the fix must be conditional: the display mode belongs to the
BotFather settings, not to the app.

## 2. Decision

1. **One token layer.** `:root` declares `--app-safe-top|bottom|left|right` as
   `calc(var(--tg-safe-<edge>, env(safe-area-inset-<edge>, 0px)) + var(--tg-content-safe-<edge>, 0px))`.
   The physical `env()` fallback appears exactly once, in `styles/tokens.css`.
2. **Conditional publication.** `shared/lib/telegram.ts` mirrors the two inset objects into
   `--tg-safe-*` / `--tg-content-safe-*` on `documentElement` **only while
   `isFullscreen === true`**, and *removes* the properties otherwise. It never writes `0px` —
   a written `0px` would defeat the `env()` fallback on notched iOS in Compact mode.
   It runs once from `initTelegramEnvironment()` and again on each of the four events, and it
   is idempotent (no listener is registered twice).
3. **Helpers stay dumb.** `.safe-top` / `.safe-bottom` / `.safe-x` read the tokens; every
   existing `max(0.5rem, …)` / `max(0.75rem, …)` / `max(1.5rem, …)` floor is preserved so
   that at zero inset the geometry is byte-identical to `origin/main`.
4. **Zero drift, zero feature loss.** At zero inset every page keeps its previous spacing, and
   no control, tab, header action, modal or behaviour is removed. `requestFullscreen()` is
   never called from application code.
5. **Two regression gates ship with the code.** `src/test/telegram-safe-area.test.ts` pins the
   sync/teardown/fallback logic; `scripts/fullscreen-safe-area-probe.mjs` drives a production
   build in Playwright with `isFullscreen: true`, `safeAreaInset {top:44,bottom:34}` and
   `contentSafeAreaInset {top:46}`, and fails if any interactive or textual element starts
   above `y=90px` on `/auth`, `/onboarding`, `/merchant`, `/merchant/orders`, the receipt
   lightbox and the storefront catalog/PDP lightbox. `--mode zero` asserts the inverse (no
   phantom padding when every inset is zero).

## 3. Budget consequence

b4 left a **638 B** total-JS reserve (345,362 / 346,000 B). b6 ships:

- the safe-area layer (tokens + `telegram.ts` sync + 8 overlays/layouts),
- audit wave 2 (BiDi isolation, Persian digits, timeline time and enum mapping, filters,
  lightbox close target, price filter, cart note, About links, coupon/discount copy),
- five quick wins (`?orderId=` deep link, «پیام در تلگرام», receipt-lightbox amount banner,
  3-step card-to-card guide, urgent receipt/new-order chips),
- 5 new locale keys + `b6-copy-parity`, `receipt-review` and `telegram-safe-area` tests.

The final tree measures **346,956 B** total JS, **128,508 B** entry and **9,305 B** CSS under
`gzip -9`. Total JS therefore exceeds 346,000 B by 956 B.

**Decision: raise total JS to 349,000 B** = 346,956 B + 2,044 B reserve. Entry (130,000 B,
1,492 B free) and CSS (9,728 B, 423 B free) keep their ceilings — a regression in the
eagerly-loaded shell or in the stylesheet still cannot hide behind the wider total. The
reserve is smaller than b4's 3,080 B on purpose: b6 adds no new dependency and no new lazy
route, so the per-wave growth is bounded and the next wave should pay for itself.

## 4. Alternatives rejected

- **Trim ~1 kB of features to fit 346,000 B.** The only trimmable mass was the new UI itself
  (chips, banner, guide, chat button) — i.e. the wave's deliverables. Shrinking shipped
  features to protect a ceiling that b4 had already filled to 99.8 % is the wrong trade.
- **Raise to a round 350,000 B.** ADR-0009 §2.10 exists precisely to stop round-number
  ceilings that silently absorb future growth.
- **Use `@tma.js/sdk-react` for the insets.** Adds a dependency to `package.json` and a
  second source of truth over `window.Telegram.WebApp`, which the wave explicitly forbids.
- **Call `requestFullscreen()` to control the mode from code.** Would fight the BotFather
  setting and change behaviour for merchants who deliberately run in Compact/Full Size.

## 5. Invariants to keep

- Never write `0px` into `--tg-safe-*`; remove the property instead.
- Never call `requestFullscreen()`.
- Keep the `max(...)` floors: they are what makes zero-inset geometry identical to `origin/main`.
- Move `TOTAL_JS_MAX`, `check-bundle-budget.mjs`'s header, `bundle-budget.test.ts` and
  DESIGN_SPEC §7 in **one** commit, or none of them.
