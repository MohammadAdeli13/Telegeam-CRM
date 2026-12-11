# ADR-0017 — Orders-ops completion and two-way Telegram channel sync (wave v0.4.0)

Status: Accepted (Gate 1) · Date: 2026-12-11 · Supersedes: none · Related: ADR-0009, ADR-0010, ADR-0015, ADR-0016

## Context

The merchant panel already ships order list + filter sheet, a **partial** bulk-status endpoint
(`OrderBulkStatusService`, per-order loop, 50 ids), invoice/label printing, stock movements,
prepared channel posts and a synchronous manual “send to channel” action. Two gaps remain:

1. Order operations are incomplete for real shops: no multi-value filters, no tracking filter,
   no all-or-nothing batch change, no persistent idempotency (a network retry can apply a batch
   twice), no dry-run, no bulk tracking-code import, and no fast inline edit.
2. The Telegram channel is one-way and stateless: published posts are not mapped to products,
   price/stock changes never update the post, new channel posts do not become drafts, and the
   only way to publish is a synchronous button with no retry.

Both gaps share a need the repository does not have: **feature flags**, **persistent idempotency**
and **revision-ordered outbox delivery**.

## Decisions

### D1 — Tenant-level feature flags, backend-enforced
`tenants.feature_flags jsonb NOT NULL DEFAULT '{}'`, typed accessor, six flags
(`orders.quickTable`, `orders.bulkAtomic`, `orders.trackingImport`, `channel.ingestion`,
`channel.publishing`, `channel.captionSync`). Default off. A global config kill switch
(`Features:Enabled`, default true) turns everything off for incident response. Every gated
endpoint resolves the flag **from the tenant row**; the UI is cosmetic. Flag writes are owner-only,
validated against a dependency matrix, and can never touch another tenant.

*Alternatives rejected:* config-only flags (cannot be per-tenant), per-tenant rows in a key/value
table (extra join for every request), client-side gating (untrusted).

### D2 — Persistent, DB-guarded idempotency
`idempotency_records` keyed by `(tenant_id, scope, key)` with the request hash, stored status/body
and 24 h expiry. The operation and the record commit in one transaction; the primary key unique
violation is the concurrency guard, so a duplicate request either replays the winner's stored
response (`Idempotent-Replay: true`) or gets `409 idempotency_key_reused` when the payload differs.
Required for atomic bulk status, tracking-import apply and channel publish.

*Alternatives rejected:* in-memory dictionary (lost on restart, per-instance), Redis (new
infrastructure for one guarantee), “best effort” (the exact failure the owner asked to prevent).

### D3 — Bulk status: atomic by default behind a flag, partial preserved
`mode` = `atomic` (flag on) | `partial`. Atomic runs every item through the **same** state-machine
code path inside one transaction; any invalid item rolls the whole batch back and returns
`409 bulk_atomic_rejected` with the complete per-item report. Partial keeps today's semantics.
Stock is restored exactly once per cancelled order, in the same transaction, with a
`StockMovement` ledger row and an `OrderStatusHistory` row. Optimistic concurrency uses the
existing `RowVersion`. `POST /bulk-status/preview` is a strict dry-run (zero writes).

### D4 — Tracking import is a two-phase, idempotent operation
`preview` parses and validates with zero writes; `apply` (idempotency key required) updates only
`Shipped` orders through a single `UpdateTracking` path, partial by default, atomic optional.
Parsing is dependency-free (CSV reader + zip/sheet-XML XLSX reader), bounded to 1 MiB / 1000 rows,
with no external entity resolution in the XML reader.

### D5 — Channel ingestion is bot-delivered, session-based and asynchronous
Webhook updates (`channel_post`, and forwards in a private chat whose `forward_origin` is a linked
channel) are attributed through `channel_links` — never through userbot history. Albums aggregate by
`media_group_id` with a 2 s outbox debounce; media is fetched asynchronously through an
`ITelegramMediaFetcher` abstraction (bounded size/time, fixed host) and stored under the wave's
own draft directory. Drafts live 48 h (TTL sweeper), can be merged, are duplicate-detected against
existing products by normalized title, and are completed in bulk into products. Replayed updates are
no-ops thanks to a unique `(tenant, chat, first_message_id)` key.

### D6 — Channel publishing is revision-ordered and idempotent
`channel_posts` maps one product to exactly one channel post per chat (unique
`(tenant_id, product_id, chat_id)`), holding chat id, message ids (album order preserved),
`published_revision`, caption hash and status. `products.channel_revision` increments on every
price/stock/title/description change. Publish/update both go through the outbox with
`NextAttemptAt` backoff (1 s, 5 s, 30 s, 2 min, 10 min; give up after 6 attempts → `failed`).
The processor applies an update only when `payload.revision >= published_revision`, so a delayed
older event can never resurrect a stale price. Albums edit the first message's caption; the bot's
admin rights are verified at link time and again at publish time.

*Alternatives rejected:* synchronous publish (no retry, blocks the request), last-write-wins by
`OccurredAt` (clock skew), delete+repost (duplicate posts, broken links).

### D7 — Additive migrations only
Two migrations, both additive (new tables/columns/indexes), re-application a no-op at the EF
history level, `HasPendingModelChanges()` false, tested on a clean database and on a database
upgraded from `main`, with a scoped `Down` and a documented recovery plan (restore the pre-wave
snapshot; no data transformation is performed in `Up`, so `Down` loses only new wave data).

### D8 — No gate weakening
Feature flags do not replace authorization; each new endpoint uses the existing `Merchant` policy
and tenant filter. Tests are added, never relaxed. Bundle ceilings unchanged unless the owner
explicitly approves an ADR amendment.

## Consequences
+ Every new capability is switchable per tenant and reversible at the config level.
+ Money/stock operations become retry-safe and auditable.
+ The channel becomes a real sync surface with monotonic state.
− More tables (5) and outbox types (3) to maintain; the outbox processor must honour
  `NextAttemptAt`; ingestion media adds storage pressure that the TTL sweeper does not reclaim
  (files are removed only when a draft is discarded).
− Flag matrix grows; adding a flag requires touching the matrix and its test.
