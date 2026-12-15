# QASEC review — v0.4.0 QA sweep (`fix/v0.4.0-qa-sweep`)

Reviewer: `qasec` · date 2026-12-14 · base `c06ce41` (origin/main) · lane: read-only (no code edits).
Scope reviewed from the diff + my own gate runs, not from the lane reports.
Gates I re-ran myself: backend `dotnet format --verify-no-changes` (0), `dotnet build` (0 warn/0 err),
`dotnet test` with real PG 16 on :55432 (Unit 844 + Integration 533, 0 failed / 0 skipped),
frontend `typecheck` (0), `lint` (0), `tokens:check` (0 err / 0 warn), `test` (135 files / 2270 tests, 0 failed),
`build` (ok), `check-bundle-budget` (entry 128,503 / total 448,207 / CSS 10,849 — all under ceiling),
`ui:audit` at 375 px on 3 of the new fixtures (see B2).

## Blocking

### B1 — the channel follow-up message is never maintained after the first publish
`backend/src/TelegramCrm.Application/Merchant/ChannelPostWorker.cs:145` (only call site of
`SendFollowUpAsync`), `:260-306` (`EditAsync`), misleading comment at `:311-315`.

Why it matters. ADR-0020 D1 replaced ellipsis truncation with "compact caption + follow-up message".
`PublishAsync` honours that (line 145 sends `caption.FollowUpText` when the body exceeds the 1024
media-caption budget). `EditAsync` only calls `EditChannelPostAsync(post.ChatId, messageId, …)` and has
no way to reach the follow-up message, because its id was never stored. Three concrete consequences on a
published photo post:

- merchant edits specs/description → the caption updates, the follow-up keeps the **old** text forever;
- an edit that pushes the body over 1024 → the caption is replaced by `CompactHtml` and the remainder is
  **never sent**: the hidden text silently disappears from the channel;
- an edit that pulls the body back under 1024 → full caption **plus** the stale follow-up underneath (duplicated content).

The comment at `:311-315` claims the opposite ("the next content change rebuilds the complete body, so the
loss is bounded to one cycle"). That is false: the next content change is an edit.

Suggested fix. Add `ChannelPost.FollowUpMessageId` (nullable `long`, migration + model snapshot), stamp it
when `SendFollowUpAsync` returns a message id, and in `EditAsync`: remainder non-empty → edit that message
(send first if the id is null); remainder empty and id set → delete it. Integration test: publish an
oversize product, edit its description, assert the caption **and** the follow-up both changed (and that
only one follow-up exists).

### B2 — the owner's 4-mode `ui:audit` gate has not been run, and it is red on the routes I ran
Evidence (my runs, built `dist`, 375 px, `--mock-tma`, the wave's own fixtures):

| route | fixture | result |
|---|---|---|
| `/merchant/settings` | `v040-settings-channel.json` | PASS fa-light, fa-dark, en-light, en-dark |
| `/merchant/channel/drafts` | `v040-channel-drafts.json` | FAIL `touch-targets` ×4 — `input.peer.size-5.appearance-none` 20×20 (×2), `a.rounded-badge…` 104×22.8 |
| `/merchant/orders` | `v040-orders-quick-table.json` | FAIL `touch-targets` ×6 (incl. fa/en-contrast) — 2 tabs 86×36, 3 pager buttons 39–40×44 |

Attribution: the offending classes are unchanged from `c06ce41` (`shared/ui/segmented-control.tsx:143`
+ `min-h-9` at `:146`; `QuickOrderTable.tsx:263` pager; the peer-input pattern), so these are **pre-existing**,
not introduced by this diff. What is *not* pre-existing is the evidence gap: the wave adds seven
`frontend/scripts/audit-fixtures/v040-*.json` files and wires none of them into a documented command or a
`package.json` script, and `docs/requests/2026-12-14-lane-consolidate-fe.md:121` states outright that the
visual audit is "NOT claimed by this lane". So the 23 UNVERIFIABLE triage rows still have no screenshot
evidence and §10's "`ui:audit` ×4, zero geometric FAILs" precondition cannot be asserted by anyone.

Suggested fix. (1) One documented command that runs every fixture × fa/en × light/dark (+ contrast) and
fails on any mode; (2) either raise the two offenders to 44×44 (`min-h-11` on the segmented control, `px-3`
on the pager) or record an explicit owner-signed baseline exception in the harness; (3) attach the
`contact-sheet.png` set to the PR.

## Medium

### M1 — the share-sheet preview splits at the media limit for a path that never splits
`frontend/src/features/merchant/ProductShareDialog.tsx:37` calls `splitCaptionForPreview` without a limit;
`channel-post-preview.ts:30,51` defaults to 1024. This sheet feeds `t.me/share/url?text=…`, which has no
1024 cap, so a text-only product shows a "continued in the next message" split that the actual share does
not have — and §7.2.a's requirement is precisely that the preview equals what is sent. Pass the media flag
(the DTO already distinguishes it) or label the split as channel-only.

### M2 — a zero-button markup now fails the whole send
`backend/src/TelegramCrm.Infrastructure/Telegram/TelegramBotSender.cs` (`DeserializeReplyMarkup`) throws
`channel_send_failed` when the deserialized keyboard has no rows, instead of sending without buttons and
logging. Any producer that legitimately emits `{"inline_keyboard":[]}` now burns the full retry budget and
fails a post/campaign that used to succeed (today's campaign builder always has an opt-out row, so it is
latent, not live). Degrade to "send without markup + warn".

### M3 — §1.2 has no end-to-end test
The new tests cover the *release* path (`OutboxProcessor` waiter release on terminal error / retry
exhaustion). Nothing asserts the happy path the owner reported broken: a 0→>0 transition through
`StockLifecycleService` → outbox → processor → `FakeTelegramBotSender` receiving exactly one DM to the
waiter's user id. Add one `[PostgresFact]` test; `FakeTelegramBotSender` already records sends.

### M4 — `product_not_available` is mapped but nothing produces or tests it
`ExceptionHandlingMiddleware.cs:163` maps it to 422 and `:139` promises that a delisted product answers
that way. I found no producer and no test; if a delisted product instead answers `product_in_stock` (409),
the client renders «موجود است» for a product the shop took down — the exact failure the comment forbids.

### M5 — resend cooldown is per order+user and per process
`Digital/DigitalResendLimiter.cs:38` keys `digital-resend:{tenant}:{order}:{telegramUser}` and stores in an
in-process `MemoryCache`. So a 3-item digital order shares one 3-per-window budget across items, and the
limit is per replica. Fine as an anti-spam policy, but say so in the ADR; key per order+item if per-item
resends are intended.

## Low / nits

- `AGENTS.md` ceilings (entry ≤ 128,000 B, total JS ≤ 307,200 B, CSS ≤ 8,704 B) contradict the live
  instruments (130,000 / 449,000 / 13,000). Measured now: 128,503 / 448,207 / 10,849. Update the doc or the
  next engineer will "fix" the constant that ADR-0021 deliberately raised.
- ADR-0020 Q4 («پایان نشست»): resolved in code by moving the control into the drafts ⋯ menu behind a
  confirm (`drafts-overflow-menu.tsx`), but the ADR still lists it as an open escalation and
  `locales/v040.fa.json` keeps a now-unused `end` key.
- The new caption `Signature` has no backfill: every already-published post will take one spurious edit on
  the first sweep after deploy. Harmless, but a burst of channel edits the owner will see.
- The audit's "visually hidden" skip recognises one form only; native `input.peer.size-5` overlay
  checkboxes will keep failing `touch-targets` on every page that uses them.
- `MerchantLayout.tsx` is untouched, so §9's merchant badge still rests on the v0.5.0 geometry that
  `lane-fe-a` C1 calls ALREADY-CORRECT. The harness has no badge/underline check, so it is unverified
  either way — the 375 px reference shot the triage asked for is still missing.

## Falsified claims

| item | claim | evidence it is wrong |
|---|---|---|
| 1.1 / ADR-0020 D1 | "the next content change rebuilds the complete body, so the loss is bounded to one cycle" (`ChannelPostWorker.cs:311-315`) | the next content change is `EditAsync`, which never calls `SendFollowUpAsync` → loss is permanent, not one cycle (B1) |
| 7.2.a | prepared-post preview now equals the real post | it splits at 1024 for a share path that never splits (M1) |
| §10 gate | `ui:audit` ×4 green | no lane ran it (`lane-consolidate-fe.md:121` disclaims it); my run fails 2 of 3 routes (B2) |
| 1.2 | back-in-stock is fixed | only the release path is tested; the delivered-DM happy path is not (M3) |

## Coverage gaps by triage id

No screenshot evidence exists for the 23 UNVERIFIABLE rows: **3.2.1, 3.2.3, 3.3.1, 4.1.4, 4.1.5, 5.1.2,
5.1.5, 5.1.6, 5.2.1–5.2.5, 5.3.1, 5.3.2, 6.3, 7.1.b, 7.1.c, 8.2, 8.5–8.8**. Behaviour (not copy) is
untested for **1.2** (happy path), **7.2.a** (preview parity), **2.2.1** (only the settings route was
audited), **8.3** (control moved, no test that the session action still works from the menu), **4.1.1/4.1.2**
(preview token/header is a render change with no DOM assertion), **M4's** 422 branch. All other OPEN items
have at least one touched target file and are covered by the green unit/integration suites.

## Verdict

The backend delta is genuinely solid where I could attack it: tenant scoping still comes from the
principal, the new 403/429/503 paths are reachable only through the caller's own order (proven by
`V060DigitalResendErrorTests` on real PG, with a positive control), the migration is data-only, idempotent
and its `->> 'productId'` join matches the camelCase payload writer, the broadcast root cause is correctly
diagnosed as Telegram.Bot's *deserializer* (not the payload) and fixed with a snake_case policy, and the
caption builder escapes merchant text with no new `dangerouslySetInnerHTML` anywhere. The theme work is
clean (no mount-time `localStorage` write, all 25 contrast tokens owned, `a11y-palette` deleted with no
dangling callers), i18n parity/ZWNJ hold for the `v070-*` bundles, and there are no secrets, TODOs, skips
or weakened assertions in the delta. I am not approving as-is: one real correctness bug sits in the
headline feature (B1 — published channel posts keep stale or silently lose their follow-up content on
edit), and the owner's own visual gate is both unrun and red on the routes I ran (B2). Fix B1 with a test,
decide B2 (fix the two controls or sign a baseline), and this wave can ship on the backend evidence I
already have.
