# ADR-0020 — v0.4.0 QA sweep (post-v0.6.0)

- **Status:** Proposed
- **Date:** 2026-12-14
- **Base:** `origin/main` @ `c06ce41` (v0.6.0 shipped). Wave branch `fix/v0.4.0-qa-sweep`.
- **Input:** `docs/requests/2026-12-14-v0.4.0-qa-sweep.md`
- **Evidence:** `docs/requests/2026-12-14-v0.4.0-triage.md`
- **Deciders:** owner (product calls), architect (contract calls)

## Naming note (read first)

The request calls itself «v0.4.0 QA sweep», but v0.4.0 already shipped and `docs/decisions/ADR-0018-total-js-budget-v040.md`
owns that label, while the tree is at v0.6.0. **Recommendation: tag the release of this wave v0.7.0 and keep the
branch/doc names as the owner wrote them** (renaming the branch now would lose the PR history the owner is
following). Everything below refers to the wave, not to version 0.4.0.

## Scope

77 decisions (69 numbered item rows + 8 sub-item rows). Triage verdict: **3 FIXED, 15 PARTIAL, 36 OPEN,
23 UNVERIFIABLE**.
This wave is *not* a rewrite; the bulk is presentation and copy. Only six items are architectural and get a
decision here.

### Decision 1 — The channel post carries the product's real content, and the hash follows the content

Today the publish path renders a *compact* caption (title, price, deep link) while the manual "send to channel"
path renders the complete one (`ChannelPublishCaption.cs:84-97` vs `MerchantShareService.cs:194`), and the stored
`CaptionHash` covers title/price/compare-at only (`:102`). Two consequences the owner is reporting as separate
bugs: specifications and descriptions never appear in the post (1.1), and spec/description edits are invisible to
the change detector, so the revision never advances (1.3.b) even though `ProductService` bumps `ChannelRevision`
for name/price/description (`ProductService.cs:306-314`) and *not* for specifications (1.3.c).

**We will make one content model for both paths:**

- caption = title, price, specifications, description, labelled deep link;
- the media caption stays within 1024 and the text-only caption within 4096, using the *existing* policy already
  proven in `MerchantShareService.cs:197-205`: full caption when it fits, otherwise a compact caption plus one
  follow-up message with the rest — **not** ellipsis truncation, because losing the last specification is a
  content bug that looks like a rendering bug;
- `CaptionHash` is computed over exactly the content the caption renders (title, price, compare-at, specs,
  description) and **never** over the deep link, which rotates per request and would make every post look
  changed;
- `ChannelRevision` bumps on any caption-visible change — adding `Specifications` to
  `ProductService.cs:306-310` is mandatory, not optional;
- `ChannelPost.CreatedAt`/`UpdatedAt` are set on insert (`ChannelPostWorker.cs:143,364`) and existing rows are
  backfilled, because `Entity` has no default and no interceptor (`Entity.cs:10-12`), which is the sole cause of
  «۱۱ دی -۶۲۱».

Rejected: (a) keeping the compact caption and adding a "see full details" button — the owner's channel readers do
not click through, and the request explicitly asks for the text; (b) truncating at the caption limit — silently
loses merchant content; (c) hashing the full rendered string including the link — every preview/send would
differ and the post would edit itself on each cycle.

Note for the request's wording: **`PublishedAt` does not exist** and will not be added. `ChannelPost.UpdatedAt`
is the single timestamp of record; a second column for one fact is how the next regression is born.

### Decision 2 — The colorblind palette becomes the third theme; the switch disappears

v0.6.0 shipped a global a11y palette engine (`shared/lib/a11y-palette.ts`, `data-a11y-palette`) behind a settings
toggle (`MerchantSettingsPage.tsx:2228-2250`) plus a second entry in the storefront menu (`StorefrontLayout.tsx:622`).
The owner's request replaces it with a header picker: **light / dark / high-contrast**.

- **Not a delete.** The palette engine's token layer is exactly the "high-contrast" theme. We keep the CSS, drop the
  boolean attribute and the two switches, and drive it from a three-value mode.
- The picker is a segmented control inside the existing `ToolbarControls` (`shared/ui/toolbar-controls.tsx`), which
  both layouts already mount — so it appears on every screen without touching page files.
- **Local only.** No request, no dirty state, no settings save. This preserves the standing invariant that
  `ThemeProvider` must not write `localStorage` on automatic mount; it writes only on an explicit choice.
- Telegram chrome must follow the theme: the light branch currently hardcodes `#FFFFFF` for the header
  (`shared/lib/telegram.ts:444-445`), which removes the contrast Telegram needs for its Back/menu glyphs. Chrome
  colours are derived from the active theme, and a unit test asserts the header colour differs from the page
  background in every mode.

Rejected: keeping the colorblind toggle *and* adding a high-contrast theme (two controls for one outcome, and the
owner explicitly asked for the switch to go); a per-panel header button (the toolbar is already shared, and two
implementations would drift).

**Escalation:** this removes a shipped accessibility feature. The ADR is the record that it was a deliberate
product decision with a named replacement, not a regression. The owner should confirm in the PR description.

### Decision 3 — Deterministic error contract for digital re-send

Item 1.4 reports a generic red error on «ارسال مجدد در تلگرام». The envelope must never be the fallback for a
domain failure. Fixed mapping, no ranges:

| Situation | Status | `error.code` |
| --- | --- | --- |
| delivered and re-sent | `200` | — |
| order has no digital delivery / nothing to resend | `409` | `digital_delivery_not_retryable` |
| inside the resend window | `429` | `digital_resend_rate_limited` |
| buyer does not own the order | `403` | `forbidden` |
| unknown order | `404` | `not_found` |

The FE map must cover all five; anything unmapped is a bug in the map, not a fallback to «خطای نامشخص». Internal
only — no new route.

### Decision 3a — What the resend cooldown actually limits (QA sweep §M5)

`DigitalResendLimiter` is **not** a per-item limiter and must not be read as one. The key is
`digital-resend:{TenantId}:{OrderId}:{TelegramUserId}`, and the value is a list of attempt timestamps pruned to the
last hour; the third attempt inside a rolling hour throws `digital_resend_rate_limited` with `retryAfterSeconds`
derived from the oldest surviving stamp. `DigitalDeliveryService.ResendAsync` calls `Record(...)` **before** it sends,
so an attempt that fails still spends one of the three. Stated so nobody has to rediscover it from a bug report:

- **The budget belongs to the order, not to an item.** One press re-sends every delivered item on that order and
  consumes exactly one slot; the item id is deliberately absent from the key. Adding it would let a 20-item order emit
  20 DMs from a single press — which is the burst the limit exists to prevent.
- **The limit is per replica, not per cluster.** The store is an in-process `MemoryCache` (same pattern as
  `PublicCatalogGate`), so N replicas allow N× the intended rate and a restart resets the counters. That is accepted:
  the limit protects the shop's DM reputation, not money. The fix, if it is ever needed, is a shared counter — not a
  larger constant.
- **Order completion or refund does not clear the window.** Harmless: the same buyer, the same chat, the same hour.
- **A failed attempt still counts**, so a buyer whose two resends errored has one press left. This is intentional
  (the press-then-retry loop burns the shop's reputation exactly the same whether or not the delivery lands), but it
  means the limiter can never be used as a retry counter.

There is deliberately no second "digital item" error code for the cooldown: `429 digital_resend_rate_limited` is what
the client maps for both attempts and failures alike.

### Decision 4 — Back-in-stock: a notification is only "done" once it is sent, or it is retryable

The chain is complete in code (trigger → outbox → dispatcher) so the owner's missed notification is not a missing
feature. The design flaw is ordering: `StockLifecycleService.cs:119` marks `NotifiedAtUtc` in the *producing*
transaction, before Telegram has any say, and `OutboxProcessor.cs:464-467` treats "no chat id" as *delivered*.

- The waiter is marked notified only when the outbox row is delivered, or on a terminal failure after the retry
  budget (with a log line naming the reason).
- A non-positive `CustomerTelegramUserId` is a **terminal failure**, never a silent success.
- Subscribing on an inactive product must not throw `product_in_stock` (`BackInStockService.cs:78-81`) — it returns
  the honest `product_not_available`.

This is the one place in the wave where "it works in code" and "the customer got nothing" can both be true, so it
gets an integration test on real PostgreSQL rather than a unit test with a fake.

### Decision 5 — Coupon date boundaries stay device-local, documented

`coupons-api.ts:195-210` anchors the Jalali day to the *device* offset. `Tenants` has no timezone column, so there
is no correct alternative without a schema change. We accept and document device-local boundaries for this wave.
Adding `Tenants.TimeZone` would touch `ShopDto`, the settings routes, a migration and both generated artefacts —
too much surface for a QA sweep. **Escalated** as a product decision; recommended for the next feature wave, not
this one.

### Decision 6 — Copy-only items are a single lane, and they wait for the code

All locale edits go through one `COPY` lane editing `fa` and `en` in the same commit (parity is a hard rule).
Code lanes file key requests; they never edit a locale file. Copy that describes *behaviour* (the channel-sync
hint promising stock updates) is written **after** Decisions 1 and 2 land, or it will describe software that does
not exist — which is how the current «فقط وضعیتی را نشان میدهد» sentence came to be.

### Decision 7 — What we are not doing

- No new API routes, no new tables, no new background workers.
- No date library for the Jalali calendar (Decision 2's budget ceiling is already at 307,200 B total JS); it is
  built from existing primitives.
- No changes to `shared/lib/format.ts` — its grouping rule is the single source of the `,`/digits behaviour that
  three separate request items ask for. Any "fix" there is a global regression.
- No re-litigation of shipped behaviour: the sticky quick-table head (v0.5.0), coupon-whitespace rejection, the
  stock-history separator and the dashboard's warning tone are already correct.

## Consequences

- **Positive:** one caption model removes the preview-vs-reality divergence (7.2.a) as a side effect; the theme
  picker removes two entry points and one settings section; the error contract removes the generic toast class
  permanently.
- **Negative:** the wave's real work is frontend density/copy (36 OPEN decisions, most S) spread across three
  lanes, which is coordination cost, not technical risk. The single largest risk is the Jalali calendar component
  under a hard bundle ceiling.
- **Debt accepted:** device-local coupon dates (Decision 5); the «پایان نشست» lifecycle question stays open until
  the owner answers Q4; 23 UNVERIFIABLE decisions stay unestimated until one screenshot each exists.
- **Regression risks to watch:** `CurrencyDisplay` digit changes are visible in bot DMs and low-stock alerts, not
  only channel posts; `ProductCardV2` is shared by the shop grid and favourites, so the heart/«ناموجود» fixes
  affect both screens; `MerchantLayout`/`StorefrontLayout` carry both the theme work and the nav badges, which is
  why they are a single-owner Gate 0.

## Escalations for the owner

1. Confirm the removal of the colorblind switch in the PR description (Decision 2).
2. `Tenants.TimeZone` — defer (recommended) or schedule (Decision 5).
3. «پایان نشست» — delete the control or move it into a per-session sheet (Q4).
4. Enable state of `channel.captionSync` on the reporting shop (Q1) — if it is off, part of §1.3 is not a bug.
5. Release naming: v0.7.0 (recommended) vs keeping «v0.4.0» on a shipped-release number.
