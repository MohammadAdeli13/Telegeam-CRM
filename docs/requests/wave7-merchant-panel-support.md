# Wave 7 — merchant panel & storefront About wave (11 items + 3 small refinements)

| Field | Value |
| --- | --- |
| Request | Wave 7 — merchant panel sections, multi-value contact channels, orders/dashboard card layout |
| Base | `main` @ `b1b3d02` (merge of PR #32) |
| Branch | `feat/wave7-merchant-panel-support` |
| Scope | 11 items (W7-1 … W7-11). **No merge, no deploy.** |
| Migrations | **None.** Multi-value contact lists ride on the existing `ShopSetting` key/value table; every legacy single key keeps working. |
| Budget baseline (measured on `main`) | entry JS 113,859 / 128,000 B (**14,141 B**) · total JS 289,342 / 291,840 B (**2,498 B**) · CSS 8,521 / 8,704 B (**183 B**) |
| Ceiling change (2026-12-05) | `TOTAL_JS_MAX` raised **291,840 → 307,200 B** (285 → 300 kB) by explicit owner decision, because the lazy-chunk sum was exhausted while entry/CSS still had room. **`ENTRY_MAX = 128,000 B` and `CSS_MAX = 8,704 B` did not move.** Rationale: `docs/decisions/ADR-0006-total-js-ceiling-300kib.md` |

## Global constraints

- **CSS headroom is 183 B.** Only utility classes that already exist as selectors in the shipped
  `frontend/dist/assets/index-*.css` may be used. No new spacing step, colour/opacity variant, arbitrary value,
  new `@theme` token, or media (`sm:`/`md:`) variant that is not already emitted. Concretely: `size-16` exists,
  **`size-20` does not** and `sm:size-*` does not — so the bigger About logo is `size-16`, fixed, no breakpoint.
  `pnpm bundle:check` on the built tree is the only proof.
- **Total JS headroom was 2,498 B at the branch point** (16,128 B after the owner-approved ceiling raise to
  307,200 B — ADR-0006; the discipline below is unchanged, the raise buys headroom, not licence).
  No new npm dependency, no new icon import that is not already imported
  somewhere in `src/`. This wave must be **net-negative or near-flat in JS** by consolidating first:
  * Extract one `<ReceiptReviewPanel>` shared by orders detail and the dashboard modal (removes duplicated
    receipt/bank-banner/reject/approve JSX),
  * Replace the six hand-written settings list groups with one generic dynamic-row builder,
  * Drive the About page's five contact blocks from one data array instead of five copy-pasted `<li>` blocks,
  * Delete the two dashboard «مشاهده همه سفارش‌ها» buttons.
  Measure before and after; report the delta per item.
- No hardcoded colours, no physical directional classes (`ml-`/`pr-`/`left-`/`right-` — logical only), no emoji
  icons, no `100vh`, a persistent `<Label>` on every form field, 44×44 minimum touch targets with `shrink-0`
  inside flex rows, `tabular-nums` on every numeral run.
- **Locale parity:** `frontend/src/locales/fa.json` and `en.json` are edited together and must stay key-identical
  (658 keys today). Every new string needs a natural fa and a natural en value; no invented half-translations.
  Removed usages may leave an unreferenced key (previous waves did) — but no key may exist in one file only.
- Contract is generated, never hand-edited: `dotnet run … -- --generate-openapi contracts/openapi.json` then
  `pnpm --dir frontend gen:api`. Re-running both on an unchanged tree must produce **zero diff**.
- Worktree sharing: **only the orchestrator** runs `pnpm build`, `pnpm bundle:check`, the full `pnpm test`, the
  `ui:audit` matrix, docker compose and the PR. Specialists may run `npx tsc --noEmit -p tsconfig.app.json`,
  `npx eslint <files>`, `dotnet build`, `dotnet test`, and **targeted** `npx vitest run <file>`. Never start a
  dev/preview server.
- One writer per file; ownership map in §Ownership. Do not edit `STATUS.md`/`TASKS.md` (orchestrator/architect),
  `contracts/openapi.json` (backend regenerates it), `frontend/scripts/**` or `frontend/src/types/api.d.ts`
  (generated).

### Pre-read (mandatory)

1. `AGENTS.md`, `docs/ui-reference/DESIGN_SPEC.md` (§1 tiers, §6.5 accordion, §7 bundle budget)
2. `frontend/scripts/check-bundle-budget.mjs` (ceilings are hard gates; the only sanctioned diffs are the
   `TOTAL_JS_MAX` 291,840 → 307,200 B raise in `ADR-0006` and the pinned test that moves with it)
3. `frontend/scripts/audit-fixtures/{merchant-settings,merchant-orders,merchant-dashboard,storefront-about}.json`
4. Skill `telegram-miniapp-ui`

---

## W7-1 — multiple values per contact channel (full stack, no migration)

**Files.** `backend/src/TelegramCrm.Application/Storefront/StorefrontAboutProjection.cs`,
`…/Storefront/StorefrontDtos.cs`, `…/Storefront/StorefrontService.cs`,
`…/Merchant/MerchantPanelValidators.cs`, `backend/tests/**`,
`frontend/src/features/merchant/MerchantSettingsPage.tsx`, `frontend/src/features/storefront/StorefrontAboutPage.tsx`.

**Requirement.** Besides the support Telegram accounts (already a list, W6-8), the five contact fields — phone,
e-mail, Telegram channel, Instagram, website — each accept up to **5** values, editable with a `+` (add) and a
delete button per extra row, stored on `ShopSetting` as JSON string arrays.

**Contract (backend).** New setting keys, plural of the legacy singular:

| Legacy scalar key | New list key | Stored form |
| --- | --- | --- |
| `support_phone` | `support_phones` | JSON array of strings |
| `support_email` | `support_emails` | JSON array of strings |
| `telegram_channel` | `telegram_channels` | JSON array of strings |
| `instagram` | `instagram_profiles` | JSON array of strings |
| `website` | `websites` | JSON array of strings |

- `StorefrontShopDto` gains five `IReadOnlyList<string>` fields — `SupportPhones`, `SupportEmails`,
  `TelegramChannels`, `Instagrams`, `Websites` — immediately after their scalar counterparts. The five legacy
  scalar fields stay and are always **synchronised with item 1 of the list**.
- Backward compatibility, both directions:
  * a shop that only ever wrote the scalar must come back with a one-item list (`[scalar]`);
  * the list is authoritative when present; a list whose first entry is empty falls back to the scalar;
  * the projection never invents a value and never duplicates one string twice in a list.
- Validation, same security posture as `support_telegram_accounts`: at most 5 entries per key, per-entry length
  caps (`MaxSupportPhoneLength`, `MaxSupportEmailLength`, `MaxInstagramLength`, `MaxWebsiteLength`, and a channel
  cap for handles), `https://` only for `websites`, handles normalised through the existing
  `NormalizeAccountHandle`, e-mail must contain `@`, blanks dropped. Reject (400) a list that is not an array of
  strings or that exceeds the cap — never silently truncate on write.
- All five new keys are **consumed** settings: they never leak into `customFields`, and no internal key
  (`Id`, `TenantId`, timestamps) reaches the payload.
- Tests: unit tests for the projection (list wins, scalar fallback, empty list, duplicate, cap, bad JSON, non-array,
  reserved-key leak) and validator tests (each rule accepted/rejected); integration tests for
  `GET /api/v1/storefront/{shopSlug}` on real PostgreSQL 16 proving the round-trip through `ShopSetting` and the
  tenant isolation (another tenant's values never appear).
- `contracts/openapi.json` + `frontend/src/types/api.d.ts` regenerated; regeneration is idempotent.

**Contract (frontend).** The settings «اطلاعات و راه‌های ارتباطی فروشگاه» section renders each of the five
channels as a repeatable group: first row always visible, `+` adds a row (disabled at 5 with the max hint),
each extra row has a destructive delete `Button size="icon"` with `aria-label`, `dir="ltr"` on machine values.
Saving writes the JSON array under the new key **and** mirrors item 1 to the legacy scalar key in the same
`PUT /merchant/settings` payload, so an older client still sees a value.

## W7-2 — accordion-ise every section of the settings page

**File.** `frontend/src/features/merchant/MerchantSettingsPage.tsx` (reuse `@/components/ui/accordion`).

**Contract.** The main sections become `Accordion` items, **all closed by default**, `type="multiple"`:
store profile, storefront link, branding, currency, payment & order approval, shipping methods, shop info &
contact channels, and the session/account block when rendered. Each trigger shows: title, a leading icon,
a very short live summary (shop name · active shipping-method count · «تغییر ذخیره‌نشده» when that section is
dirty), and the built-in chevron. A section whose save returns a validation error must stay (or become) **open**
so the error is visible. Keyboard and `aria-expanded` behaviour come from the disclosure widget; keep the existing
`<form>` submit wiring per section unchanged.

> **Reconciliation 2026-12-05 (implemented as native `<details>/<summary>`, not `@/components/ui/accordion`).**
> The disclosure is a native `<details>`/`<summary>` whose trigger carries `title + leading icon + summary +
> chevron`; closed-by-default and the error-opens rule are pinned by `merchant-settings-sections.test.tsx`
> (expanded state is the platform's `<summary>` semantics, asserted as `details.open`; no `aria-expanded`
> attribute is emitted, because the browser derives it), and keyboard operation is the same platform behaviour. Reason, measured: the Radix primitive is the **first runtime use** of
> `@radix-ui/react-accordion` in the app and costs **+25.0 kB raw / +8.1 kB gzip** in the settings chunk — the same
> measurement that made Chunk 2 reject it for the storefront PDP (`STATUS.md` Chunk-2 Part-2 note: total
> 296,186 B, +4,346 B over the then-ceiling). At this wave's branch point the total-JS headroom was 2,498 B, so the
> primitive would have failed the gate outright; the native disclosure landed the wave at +1,823 B. ADR-0006 later
> raised the total ceiling to 307,200 B, which *would* now fit the +8.1 kB, but the audited, tested `<details>`
> behaviour is kept: re-introducing the primitive late would rewrite eight sections plus their tests for no
> user-visible change. **Deviation recorded, not silent**; revisit only if a wave needs richer disclosure
> semantics (nested/controlled items, animation hooks).

## W7-3 — shop address becomes a 3-row textarea

**File.** same file. `Input` → shared `Textarea rows={3}` for `shopAddress`; keep `id`, `<Label>`, error wiring,
`maxLength`. No CSS growth (`Textarea` classes already emitted).

## W7-4 — support-account label belongs inside its own button (About page)

**File.** `frontend/src/features/storefront/StorefrontAboutPage.tsx`.

**Defect.** Each account's label («پشتیبانی ۱») renders outside and below the button.
**Contract.** The label moves **inside** the account's own card/button, on the CTA title line (or a second line
inside the same button), with `@username` on the same visual row; the first account keeps
`data-testid="about-support"`; `aria-label` keeps the label + handle; each button stays independent and
≥44 px tall.

## W7-5 — contact-channel icon alignment and value layout (About page)

**Contract.** Each channel is one row whose icon is `items-center`-aligned **with its title** (not floating in the
middle of a two-line block); values render **below** the title, start-aligned (`text-start`) with
`<bdi dir="ltr">` isolation, one per line, each independently actionable (`tel:`, `mailto:`, `openTelegramLink`,
`openLink`/anchor). Multi-value channels (W7-1) list every value, none truncated away.

## W7-6 — bigger store logo in the About header

**Contract.** Logo frame grows from `size-9` to **`size-16`** (already an emitted selector; `size-20` would add
CSS and is therefore forbidden), `rounded-control`, `object-cover`, header stays balanced on 375 px and desktop
(title block `min-w-0 break-words`), placeholder icon scales inside the same frame.

## W7-7 / W7-8 — orders list card: 3 full-width rows + shorter search placeholder

**File.** `frontend/src/features/merchant/MerchantOrdersPage.tsx`; `locales/{fa,en}.json`.

**Defect.** `dir="ltr"` on the code without a start anchor throws `#۱۰۰۴` to the middle/left; a 9-digit total
(`۲۰۰,۷۰۰,۰۰۰ تومان`) squeezes the name/date column.
**Contract (closed card).**
- **Row 1 (full width):** order code at the start edge (`<bdi dir="ltr">`, tabular-nums, no left jump) + total at
  the end (tabular-nums, never clipped/wrapped).
- **Row 2 (full width, independent of the amount):** customer name `<bdi>` and registration date
  (`whitespace-nowrap`) with a clean separator — no compression even at 9-digit totals.
- **Row 3 (card bottom edge):** status badges (processing + payment) at the start, the disclosure toggle moved
  here at the end, ≥44 px touch target.
- Search placeholder shortened in both locales (fa «جست‌وجوی سفارش…» / en `Search orders…`) so it does not clip
  mid-word at 375 px. Key: `orders.searchPlaceholder`.

## W7-9 — order-number label/value alignment inside the receipt warning box

**Files.** the shared receipt panel (extracted in this wave) and `MerchantOrdersPage.tsx`.

**Defect.** In the orange bank-verification box the value `#۱۰۰۲` escapes to the far left instead of sitting
under its own «شماره سفارش» title.
**Contract.** «شماره سفارش» + value form one block exactly like «مبلغ واریز» and «زمان ارسال فیش»: label and
value `text-start` in the same column, value `<bdi dir="ltr">` + tabular-nums, aligned in RTL and LTR.

## W7-10 — delete «مشاهده همه سفارش‌ها» from the dashboard

**File.** `frontend/src/features/merchant/MerchantDashboardPage.tsx`. Remove the button/link from the header of
**both** «نیازمند اقدام فوری» and «آخرین سفارش‌ها». Key `merchant.dashboard.viewAllOrders` becomes unreferenced
(left in the locale files).

## W7-11 — receipt review as an on-dashboard modal + no clipped amounts in urgent rows

**File.** same file + the shared receipt panel.

**Contract.**
- Clicking «بررسی فیش» in «نیازمند اقدام فوری» must **not** navigate; it opens a modal/dialog **on the
  dashboard** with an explicit close (`×`). Use the existing `shared/ui/dialog` primitive (no new dependency).
- The modal hosts the **same shared receipt panel** used by the orders detail: bank banner with W7-9 alignment,
  order number, amount, receipt image with zoom (lightbox), approve / reject-with-reason buttons.
- After a decision is recorded the mutation invalidates both dashboard and orders queries, and the modal closes.
- Urgent rows must stop clipping large amounts («۲۰۰,۷۰۰,۰۰۰ ت...»): customer name and the **full** amount are
  readable — no `truncate` on the amount, `whitespace-nowrap` + a layout that lets the amount take its width.

---

## Ownership (one writer per file)

| Session | Files |
| --- | --- |
| backend | `backend/src/**` (projection, DTO, service, validator), `backend/tests/**`, `contracts/openapi.json` (generated) |
| frontend Wave A | `MerchantOrdersPage.tsx`, `MerchantDashboardPage.tsx`, new `features/merchant/ReceiptReviewPanel.tsx`, `locales/{fa,en}.json` keys owned: `orders.*`, `merchant.dashboard.*`, and the route's own test files (`merchant-orders*.test.tsx`, `merchant-dashboard.test.tsx`) |
| frontend Wave B | `MerchantSettingsPage.tsx`, `StorefrontAboutPage.tsx`, `locales/{fa,en}.json` keys owned: `merchant.settings.*`, `storefront.*` |
| orchestrator | `docs/**`, `TASKS.md`, `STATUS.md`, `frontend/scripts/**` (fixtures + audit), type regeneration, all gates |

Wave A and Wave B are **sequential** (shared locale files + the shared receipt panel must exist before Wave B's
final build), but each wave's locale edits are restricted to its own key prefixes; the second writer must re-read
the file before editing.

## Gate matrix

| Gate | Command (repo root) | Owner |
| --- | --- | --- |
| backend format | `dotnet format backend/TelegramCrm.sln --verify-no-changes` | orchestrator |
| backend build | `dotnet build backend/TelegramCrm.sln` (0 warnings / 0 errors) | orchestrator |
| unit + integration | `env -u APP_ENFORCE_TMA_ONLY TEST_POSTGRES_CONNECTION_STRING='Host=localhost;Port=55432;Database=telegram_crm_test;Username=postgres;Password=postgres' dotnet test backend/TelegramCrm.sln` | orchestrator |
| contract | regenerate `contracts/openapi.json`, `pnpm --dir frontend gen:api`, `git diff --exit-code` on both | orchestrator |
| frontend chain | `pnpm --dir frontend typecheck && lint && tokens:check && test && build && node frontend/scripts/check-bundle-budget.mjs` | orchestrator |
| ui:audit | 4 modes × 4 routes (`/merchant` + modal open, `/merchant/orders` + expanded card with a 200,700,000 total, `/merchant/settings` closed + contact accordion open with multi values, `/s/noor-gallery/about` with 2 accounts + multi channels) | orchestrator |
| e2e | docker compose on `:8090`, `E2E_BASE_URL=http://localhost:8090` | orchestrator |
| security/quality | qasec review of the diff | qasec |

---

## Backend design (frozen)

_Frozen by `architect` on 2026-12-05 against `b1b3d02`. `backend` implements this section verbatim; any
deviation is a contract change and comes back to `architect` before code is written. This section adds **no**
migration, **no** endpoint, **no** dependency, and **no** request/response shape other than the five list fields
described in F-2._

### F-1 — Setting keys and stored JSON form

| Legacy scalar key (**unchanged**) | New list key (**frozen**) | Stored `jsonb` document | Per-entry rule | Per-entry cap |
| --- | --- | --- | --- | --- |
| `support_phone` | `support_phones` | `["+989****0001","+982****0002"]` | trim, free text | `MaxSupportPhoneLength` → **32** |
| `support_email` | `support_emails` | `["support@a.example"]` | trim, must contain `@` | `MaxSupportEmailLength` → **254** |
| `telegram_channel` | `telegram_channels` | `["noor_channel"]` | `NormalizeAccountHandle()` → bare handle, no `@` | `^[A-Za-z][A-Za-z0-9_]{3,31}$` ⇒ **4–32** chars (`MaxTelegramChannelLength = 32` documents the regex bound) |
| `instagram` | `instagram_profiles` | `["noor.gallery"]` | trim, free text (the panel normalises to a bare handle before writing) | `MaxInstagramLength` → **64** |
| `website` | `websites` | `["https://noor.example"]` | must start with `https://` **and** be longer than that prefix | `MaxWebsiteLength` → **300** |

**Stored form: a JSON array of strings.** The value written under a plural key is the raw array document
(`["a","b"]`), not a JSON string wrapping an array and not an array of objects. That is exactly what the client's
existing `serializeSettingValue(JSON.stringify(values), { preserveStructuredJson: true })` produces — the same
call `support_telegram_accounts` already uses (`merchant-state.ts:64`), so this wave adds **no** new client helper.
The projection must still accept both a raw array document and a one-level string-wrapped array, for the same reason
`ParseSupportAccounts` does.

*Rationale — array of strings, not array of objects:*

1. **No per-entry metadata exists.** `support_telegram_accounts` is an array of objects only because each account
   carries the merchant's `label`. These five channels have exactly one datum per row; `[{ "value": "…" }]` adds a
   nesting level that carries no information.
2. **The DTO shape the request freezes is `IReadOnlyList<string>`.** An object form would force a second DTO
   (`StorefrontContactValueDto`) plus a projection+mapping step for zero payload benefit.
3. **The contract stays a plain `array of string`** in OpenAPI and in `api.d.ts` — no union, no nullable wrapper.
4. **Forward compatibility is additive, not mutating.** If a future wave needs per-value labels or visibility, it
   adds a *new* key (exactly how W6-8 added `support_telegram_accounts` beside `support_telegram`) instead of
   migrating this one. Shipping a richer form now would be speculative.
5. **Dedupe/blank handling is string-level anyway** (see F-3), so the object wrapper would be unwrapped on the very
   first line of the parser.

Public constants to add to `StorefrontAboutProjection` (next to the existing `MaxSupportAccounts`; that constant
and its `"at most 5"` message stay **untouched** because a W6-8 test matches that string):

```csharp
public const string SupportPhonesKey      = "support_phones";
public const string SupportEmailsKey      = "support_emails";
public const string TelegramChannelsKey   = "telegram_channels";
public const string InstagramProfilesKey  = "instagram_profiles";
public const string WebsitesKey           = "websites";

/// <summary>Maximum number of values accepted per multi-value contact channel (W7-1).</summary>
public const int MaxContactListItems = 5;

/// <summary>Maximum length of one Telegram channel handle (the handle regex already caps it at 32).</summary>
public const int MaxTelegramChannelLength = 32;
```

`MaxContactListItems` and `MaxSupportAccounts` are deliberately two constants that happen to both be 5: accounts and
contact values are independent caps and one may move without the other. `MaxTelegramChannelLength` exists only so
the validator's message and the projection's length check name the same number as `SupportHandleRegex`.

### F-2 — `StorefrontShopDto` (positional record, frozen order)

```csharp
public sealed record StorefrontShopDto(
    Guid Id,                                              //  1 (unchanged)
    string Slug,                                          //  2
    string Name,                                          //  3
    string DefaultLanguage,                               //  4
    string Currency,                                      //  5
    string? LogoUrl,                                      //  6
    string? DefaultProductImageUrl,                       //  7
    bool RequireOrderApproval,                            //  8
    bool ShowStockCount,                                  //  9
    bool EnableCardToCard,                                // 10
    bool EnablePayOnDelivery,                             // 11
    string? CardNumber,                                   // 12
    string? CardHolderName,                               // 13
    string? BankName,                                     // 14
    int PaymentExpiryMinutes,                             // 15
    string? MiniAppUrl,                                   // 16
    string? StoreBio,                                     // 17
    string? SupportTelegram,                              // 18
    IReadOnlyList<StorefrontSupportAccountDto> SupportTelegramAccounts, // 19
    string? SupportPhone,                                 // 20
    IReadOnlyList<string> SupportPhones,                  // 21  ← new
    string? SupportEmail,                                 // 22
    IReadOnlyList<string> SupportEmails,                  // 23  ← new
    string? TelegramChannel,                              // 24
    IReadOnlyList<string> TelegramChannels,               // 25  ← new
    string? Instagram,                                    // 26
    IReadOnlyList<string> Instagrams,                     // 27  ← new
    string? Website,                                      // 28
    IReadOnlyList<string> Websites,                       // 29  ← new
    string? WorkingHours,                                 // 30
    string? ShopAddress,                                  // 31
    string? ShippingNote,                                 // 32
    IReadOnlyList<StorefrontCustomFieldDto> CustomFields); // 33
```

- **Types:** `IReadOnlyList<string>`, **never nullable** — the projection always materialises `[]`. This keeps
  `ShopDto.SupportPhones` a plain `string[]` in `api.d.ts` and removes a null branch from the About page.
- **Order:** each list sits immediately after its scalar (as the request specifies). Interleaving is safe because
  `StorefrontShopDto` has exactly **one** construction site — `StorefrontService.GetShopAsync` (`:69`, verified) —
  and the record is never built positionally in tests. The record grows from 28 to 33 parameters, so `CustomFields`
  moves from argument 28 to argument 33 and every argument after it in the call site shifts.
- **`StorefrontAboutContent`** (in the same file as the projection) mirrors this 1:1:
  `StoreBio, SupportTelegram, SupportTelegramAccounts, SupportPhone, SupportPhones, SupportEmail, SupportEmails,
  TelegramChannel, TelegramChannels, Instagram, Instagrams, Website, Websites, WorkingHours, ShopAddress,
  ShippingNote, CustomFields`. Also single construction site (`StorefrontAboutProjection.Project`, `:280`).
- **No extra query.** `GetShopAsync` keeps its single `ShopSettings` read (`Key,Value` only) and its single
  projection call; the five lists come out of the same in-memory pass.
- `SupportTelegram` / `SupportTelegramAccounts` semantics are **unchanged** (W6-8): the legacy handle wins when it
  is valid. Do not "harmonise" the two rules — W6-8 pins them with tests.

### F-3 — Sync rule: list ↔ legacy scalar (single deterministic algorithm)

For each of the five channels, with `raw` = the parsed array (or `null`) and `scalarRaw` = the legacy scalar's
display text:

```
1  entries := ReadContactEntries(pluralKey, channel)   // [] when absent / bad JSON / not an array
2  // per element: must be a JSON string; blank, unusable and over-long entries are dropped;
3  // then dedupe OrdinalIgnoreCase and Take(MaxContactListItems)
4
5  if entries.Count > 0 then
6      List   := entries                                // the list wins when it holds >= 1 usable entry
7      Scalar := List[0]
8  else
9      Scalar := scalarRaw                              // already normalised by the scalar's own rule
10     List   := Scalar is null ? [] : [ Scalar ]
```

Consequences that must be pinned by tests:

| Situation | `List` | `Scalar` |
| --- | --- | --- |
| plural key absent, scalar present | `[scalar]` | scalar (back-compat for every pre-W7 shop) |
| plural key absent, scalar absent | `[]` | `null` |
| plural key `[]` | `[scalar]` (or `[]`) | scalar (or `null`) |
| plural key `[""]` / `["   "]` | `[scalar]` (or `[]`) | scalar (or `null`) |
| plural key `["", "b"]` (blank first, valid later entry) | `["b"]` — usable entries survive, the blank is dropped | `"b"` |
| plural key `["javascript:alert(1)"]` on `websites` | `[scalar]` (or `[]`) | scalar (or `null`) |
| plural key `["javascript:alert(1)", "https://ok.example"]` | `["https://ok.example"]` | `"https://ok.example"` |
| plural key entry longer than its cap | that entry is dropped, the rest survive | `List[0]` or the scalar |
| plural key `["a","a","A"]` | `["a"]` | `"a"` |
| plural key valid, scalar stale | the list wins | `List[0]` |
| plural key holds a scalar (`"abc"` / `42` / `{}`) | `[scalar]` (or `[]`) | scalar (or `null`) |

- **The list is authoritative as soon as it yields at least one usable entry**; only a list that yields nothing
  (absent, bad JSON, non-array, empty, all-blank, all-invalid) falls back to the legacy scalar. This is the
  request's "empty first item" rule stated as one rule instead of a first-entry special case: a blank or unusable
  entry is simply not a value, so it cannot win, and an array of nothing but blanks (`[""]`) still falls back —
  which is the case that matters, because that *is* the shape a hand-edited "cleared" row takes.
- **Never invents.** No defaults, no placeholders, no "n/a": an empty result is `[]` + `null`.
- **Never duplicates.** Dedupe runs *after* normalisation, `StringComparer.OrdinalIgnoreCase` (so `@Noor_Channel`,
  `noor_channel` and `t.me/noor_channel` collapse to one `noor_channel`), matching `ReadAccounts`.
- **Read drops, write rejects.** An entry that is blank, invalid or longer than its cap is *dropped* on read
  (`NormalizeContactEntry` returns `null`) rather than truncated, because half a phone number, half an e-mail or a
  cut URL is not the value the merchant wrote — publishing it would put a broken `tel:`/`mailto:`/link in front of
  a buyer. The validator (F-4) rejects the same input on write, so this only tolerates a hand-edited row. The five
  **legacy scalars keep their original truncation** (unchanged since W3-5/W6-8); do not unify the two paths.
- Known pre-existing edge, **not** in scope: a scalar key that holds a JSON array (a client writing the list to the
  wrong key) still displays as raw JSON through `ParseSettingDisplayValue`, exactly as it does today for
  `support_phone`. Do not add a special case.

### F-4 — `UpdateSettingsRequestValidator` rules (write = reject, never truncate)

Existing rules stay first and unchanged: **R1** the value must be a valid JSON document (`IsValidJson`), **R0**
`Key` non-empty and ≤ 120. New rules run only for the five plural keys (matched through the existing `IsKey`
helper, i.e. trimmed + case-insensitive, so `Support_Phones` is validated as `support_phones`):

| # | Rule | Applies to | Failure message (exact, tests match substrings) |
| --- | --- | --- | --- |
| R2 | the document is empty **or** a **JSON array whose every element is a JSON string** (a bare scalar, an object, or an array holding a number/object/null is rejected, not coerced) | all five | `"{key} must be a JSON array of strings."` |
| R3 | the **raw array length** ≤ `MaxContactListItems` (5) — a sixth blank row still counts, because the panel's `+` produces a real row and a silent 5-of-6 save is worse than a 400 | all five | `"{key} may contain at most 5 entries."` |
| R4 | blank entries (whitespace-only) are **allowed** — they are neither rejected nor removed (the validator never rewrites the payload) — but they are **not** ignored by R3 | all five | — |
| R6a | every non-blank entry ≤ `MaxSupportPhoneLength` | `support_phones` | `"support_phones entries must be at most 32 characters each."` |
| R6b | every non-blank entry contains `@` and is ≤ `MaxSupportEmailLength` | `support_emails` | `"support_emails entries must contain '@' and be at most 254 characters each."` |
| R6c | every non-blank entry satisfies `NormalizeAccountHandle(entry) is not null` (accepts `@h`, `t.me/h`, `https://t.me/h`; stores nothing) | `telegram_channels` | `"telegram_channels entries must be valid Telegram handles."` |
| R6d | every non-blank entry ≤ `MaxInstagramLength` | `instagram_profiles` | `"instagram_profiles entries must be at most 64 characters each."` |
| R6e | every non-blank entry is an absolute `https://` URL of ≤ `MaxWebsiteLength` | `websites` | `"websites entries must be absolute https:// URLs of at most 300 characters."` |
| R8 | `Settings` keys stay unique (whole payload) | unchanged | `"Setting keys must be unique."` |

- R6a–R6e mirror the projection's per-channel `NormalizeContactEntry`, so **a value the buyer would never see
  cannot be stored either**: the validator rejects exactly what the projection would drop. Adding a rule in one
  place without the other is a contract change.
- `{key}` in a message is the client's key verbatim (`s.Key`); the rules themselves match it after
  `Trim().ToLowerInvariant()`, so `Support_Phones` is validated as `support_phones` and still gets a message.
- `support_phones` and `instagram_profiles` have **no** format rule beyond the length cap (parity with their
  scalars — the server has never validated a phone number or an Instagram handle beyond length; the panel does it
  client-side).
- `[]` is **valid** (0 entries). It is not a delete gesture — with the whole-set `PUT` replace
  (`ShopSettingService.ReplaceAsync`), a client that means "clear" **omits both keys** (F-9).
- A CSV-encoded value (`"\"a,b\""`) is a valid JSON *string* and is rejected by R2. That is intentional: it makes
  the rejected alternative in F-8 fail loudly instead of half-working.
- Reject-not-truncate applies to the **write** path only. Nothing in the service truncates or rewrites what was
  sent; `ShopSettingService.ReplaceAsync` stores the request verbatim.

### F-5 — Consumed-key set (what the request calls the "reserved-key set")

There are two different mechanisms in `StorefrontAboutProjection` and the five new keys belong to the **first**:

1. **Consumed keys** — the `switch` in `Project` (`:141`): a key that matches a known setting is projected into its
   own field and `continue`s, so it can never reach `customFields`. The five plural keys must be added here.
2. **`IsReservedKey`** — `_reservedKeyPrefixes = ["internal","secret","token","key","password"]` (`:106`) plus the
   leading `_` rule, applied in `IsReservedKey` (`:411`): a *secrecy* filter for hostile names. **Do not add the new
   keys here.** `websites` is not a secret, and the matcher is a **prefix** test over `._-`-segments, so it would
   also silently drop any custom key starting with those letters.

To make the invariant testable and to stop the next wave from forgetting a key, add one declaration and use it in
the guard test (F-7 #14):

```csharp
/// <summary>Every key this projection consumes; none of them may reach `customFields` (F-5).</summary>
public static readonly IReadOnlyList<string> ConsumedKeys =
[
    StoreBioKey, SupportTelegramKey, SupportTelegramAccountsKey,
    SupportPhoneKey, SupportPhonesKey, SupportEmailKey, SupportEmailsKey,
    TelegramChannelKey, TelegramChannelsKey, InstagramKey, InstagramProfilesKey,
    WebsiteKey, WebsitesKey, WorkingHoursKey, ShopAddressKey, ShippingNoteKey,
];
```

The frontend mirror `KNOWN_KEYS` in `MerchantSettingsPage.tsx` (`:74`) grows by the same five plural keys, so the
custom-field editor refuses to write a duplicate (it already rejects any `KNOWN_KEYS` entry with
`merchant.settings.duplicateKey`).

### F-6 — Contract generation

- `contracts/openapi.json`: the five fields appear as `{ "type": "array", "items": { "type": "string" } }`,
  non-nullable, inside `StorefrontShopDto` at the positions in F-2. Nothing else in the schema moves.
- `frontend/src/types/api.d.ts`: `supportPhones: string[];` … `websites: string[];` — required properties.
- Both files are regenerated with the command in `AGENTS.md`; a second run with no source change must produce
  `git diff --exit-code` = 0 on both.

### F-7 — Test matrix (names are part of the contract)

**Projection — `backend/tests/TelegramCrm.UnitTests/Storefront/StorefrontAboutProjectionTests.cs`**
(add a `// W7-1` region after the W6-8 block; reuse the file's `Settings` / `JsonString` helpers):

| Test | Pins |
| --- | --- |
| `Project_ReadsAllFiveContactLists_AndMirrorsTheFirstEntryIntoEachScalar` | happy path, all five keys at once, `CustomFields` empty |
| `Project_PrefersTheListOverTheLegacyScalar_WhenBothArePresent` | list authoritative, `Scalar == List[0]` even when the scalar differs |
| `Project_FallsBackToTheLegacyScalar_WhenTheListIsAbsent` | back-compat: scalar-only shop ⇒ `[scalar]` |
| `Project_FallsBackToTheLegacyScalar_WhenTheListHoldsNoUsableEntry` (Theory `[]`, `[""]`, `["   "]`, `["javascript:alert(1)"]`) | a list that yields nothing falls back; no throw |
| `Project_DropsABlankFirstEntryAndKeepsTheLaterValues` (`["", "b"]` → `["b"]`) | a blank is not a value |
| `Project_DropsAnUnusableEntryAndKeepsTheRest` (`["javascript:alert(1)", "https://ok.example"]` → `["https://ok.example"]`) | per-entry normalisation |
| `Project_ReturnsEmptyListsAndNullScalars_WhenNothingIsStored` | `[]` + `null`, never `null` lists |
| `Project_DropsBlankAndDuplicateEntries_InsideAContactList` | dedupe after normalisation, blanks dropped from the tail |
| `Project_DropsEveryContactListEntryLongerThanItsTypeCap` | an over-long entry is dropped, its siblings survive (32/254/64/300) |
| `Project_CapsEveryContactListAtFive_KeepingTheFirstFive` | read-side cap (7 stored → 5 exposed) |
| `Project_NormalisesContactListValues_PerType` | channel `@h`/`t.me/h`/`https://t.me/h` → `h`; `http://` website dropped; `@`-less e-mail kept (no format rule on read) |
| `Project_WithUnusableContactListJson_FallsBackToTheScalar` (Theory `not json`, `{"a":1}`, `42`, `"garbage"`, `[]`) | defensive parse, no throw |
| `Project_DropsNonStringEntriesFromAContactList` (`[" ok ", 1, null, {"x":1}, "ok2"]` → `["ok","ok2"]`) | projection drops, validator rejects (F-4 R3) |
| `Project_AcceptsAContactListStoredAsAJsonString` | one-level unwrap (mirrors `Project_AcceptsTheAccountArrayStoredAsAJsonString`) |
| `Project_DoesNotRepeatAnyConsumedKeyInCustomFields` (**Theory over `ConsumedKeys`**) | the durable F-5 guard: every consumed key, written alone, leaves `CustomFields` empty |

**Validator — `backend/tests/TelegramCrm.UnitTests/Merchant/UpdateSettingsRequestValidatorTests.cs`**
(same `Validate(…)` / `Describe(…)` helpers):

| Test | Pins |
| --- | --- |
| `Validates_ACompleteContactListBlock` | 5 values × 5 keys + the W6-8 block in one payload ⇒ valid |
| `Rejects_AContactListWithMoreThanFiveEntries` (Theory over the 5 keys) | R5, message contains `"at most 5"` |
| `Rejects_AContactListEntryLongerThanItsCap` (Theory `(key, cap)` → `cap + 1`, for the four keys with a numeric cap) | R6 |
| `Rejects_AContactListThatIsNotAnArrayOfStrings` (Theory: `{"a":1}`, `42`, `"\"a,b\""`, `["ok",1]`, `["ok",{"v":"x"}]`) | R2/R3, the CSV case included |
| `Rejects_AnEmailListEntryWithoutAnAtSign` | R7a |
| `Rejects_AWebsiteListEntryThatIsNotHttps` (Theory `http://…`, `noor.example`, `/relative`, `https://`) | R7b |
| `Rejects_AChannelListEntryThatIsNotAHandle` (Theory `bad handle`, `noor support`, `@`) | R7c |
| `Accepts_AContactListWithBlankEntries_WhenTheRawCountIsWithinTheCap` (`["", "  ", "+989****0001"]`) | R4: blanks are allowed and untouched |
| `Rejects_ASixthRowEvenWhenItIsBlank` (`["a","b","c","d","e",""]`) | R3 counts raw elements — no silent 5-of-6 save |
| `Accepts_AnEmptyContactList` (`[]` for all five) | `[]` is a valid payload |

**Integration — `backend/tests/TelegramCrm.IntegrationTests/Api/StorefrontAboutSettingsTests.cs`**
(same `CrmApiFactory`, `[PostgresFact]`, real PostgreSQL 16; **extend the file's private `ShopDto` with the five
lists** — it is positional, so STJ would leave them `null` and the assertions would throw):

| Test | Pins |
| --- | --- |
| `About_ContactLists_RoundTripThroughShopSetting_AndMirrorTheFirstEntry` | write 5 plural keys + 5 scalars through `PUT /api/v1/merchant/settings`, read back through `GET /api/v1/storefront/{slug}`: lists verbatim, scalars `== List[0]`, none of the five keys in `customFields`, no row identity/tenant column in the body |
| `About_ScalarOnlyShop_ReturnsOneItemLists` | a shop that only ever wrote the singular keys comes back as five one-item lists |
| `About_ContactLists_OfAnotherTenant_NeverAppear` | second merchant (`MerchantTestClient.CreateAsync(_factory, 93008)`) with different values; tenant A's payload never contains tenant B's strings |
| `About_ContactListWithMoreThanFiveEntries_IsRejectedWith400` | 400 + nothing written (`ReplaceAsync` is all-or-nothing) |
| `About_PluralKeyWithABlankFirstEntry_FallsBackToTheStoredScalar` | F-3 across a real `jsonb` round-trip |

`About_StructuredContactBlock_RoundTripsAndLeaksNoSettingRowIdentity` and the other W6-8 tests stay **unchanged**
and must stay green (they assert `rowIds == 11` and never touch the plural keys).

### F-8 — Rejected alternatives

| Alt | What it would look like | Why it is rejected |
| --- | --- | --- |
| **A1 — separate table + migration** | `ShopContactValue(Id, TenantId, Channel, Value, SortOrder)` + `AddShopContactValues` migration + EF config + snapshot + a service + a second read in `GetShopAsync` | (a) the wave is frozen as migration-free and the whole-set `PUT` already gives atomic replace; (b) `ShopSetting` already carries `UNIQUE(TenantId, Key)` + the tenant query filter, so isolation is free and proven; (c) the public route would gain a second query for ≤ 25 rows per tenant, and its single-read property is deliberate and documented in the projection; (d) rows would introduce `Id`/`CreatedAt`/`UpdatedAt` — the exact columns the anonymous route must never leak, so every future reader re-proves the guard; (e) no query pattern needs the values (there is no "find shops by phone"); (f) it costs ~6 files + a down-migration for a feature whose stored volume is 5 keys × 5 strings. Revisit only if a value needs its own identity (labels, per-value visibility, timestamps) or must be queryable. |
| **A2 — one CSV-encoded key** | `support_phones = "a,b,c"` inside the existing scalar keys | (a) no escaping story: today no channel value legally contains `,`, but nothing enforces that, and any future value type breaks the format silently; (b) a comma-split cannot distinguish "5 values" from one value that contained a comma, so R5 becomes unenforceable and a corrupted string is undetectable; (c) it would keep a per-key parser on both sides instead of reusing the JSON round-trip that `support_telegram_accounts` already exercises (one code path, already tested); (d) `IReadOnlyList<string>` ⇄ `array of string` stays a 1:1 OpenAPI mapping, whereas CSV needs a documented encoding for a *public* contract; (e) it also makes the empty-first-item rule meaningless (a leading comma is indistinguishable from a blank). Note R2 rejects a CSV string with a deterministic 400, so the format cannot creep in. |
| **A3 — widen the singular keys to arrays** | `support_phone` becomes `["a","b"]` | breaks the generated client (`supportPhone: string` → union), breaks three existing tests, and destroys the scalar/list fallback that keeps pre-W7 shops (and pre-W7 cached payloads) working. New parallel keys keep both generations valid at once. |
| **A4 — truncate over-long entries on write** | accept a 400-char e-mail, store 254 | a truncated phone number / URL / mailbox is a *wrong* value that publishes a broken `tel:` / link / address; a 400 is recoverable, a silently wrong contact is not. Read-side truncation stays as defence-in-depth for hand-edited rows only (F-3). |
| **A5 — array of objects** | `[{"value":"…"}]` | see F-1 rationale: one datum per row, a second DTO, a mapping layer, and a speculative schema with no consumer. |

### F-9 — Client obligations (frontend Wave B must satisfy these exactly)

1. Write the plural key as `serializeSettingValue(JSON.stringify(values), { preserveStructuredJson: true })` —
   the same call the accounts list uses — and mirror `values[0]` into the legacy scalar key **in the same
   `PUT /api/v1/merchant/settings` payload**.
2. Drop blank values **before** assembling the array, so the first entry is never blank.
3. If the list ends up empty, **omit both keys** (never write `[]`): the whole-set replace then deletes them, which
   is the only "clear" gesture this contract has.
4. Cap the UI at 5 (`+` disabled at the cap, with the max hint); the server rejects > 5 with a 400 either way.
5. Normalise before writing: channels through `normalizeTelegramUsername`, Instagram through
   `normalizeInstagramHandle`, website must pass the existing `isSupportWebsiteValid` (`https://…`).
6. Accessible names: row 1 keeps today's label verbatim (`Support phone`, `Support email`, …) so existing tests and
   the audit fixture stay stable; row *n* > 1 is `"{label} {n}"`; every extra row's delete button carries
   `aria-label="«remove» {n}"` (the pattern `removeSupportAccount` already uses).
7. Keep the row count ≤ 5 **including** the blank row the `+` button creates, and never send a 6-element array —
   the server counts raw elements (F-4 R3), so a 6th empty row is a 400 even though it publishes nothing.

### F-10 — Reconciliation log (post-freeze)

The implementation started in this worktree while F-1…F-9 were being written. Where the code and this document
disagreed, one of the two changed — never silently:

| # | Divergence | Resolution | Why |
| --- | --- | --- | --- |
| 1 | constant names `MaxContactValues` vs the shipped `MaxContactListItems`, plus a new `MaxTelegramChannelLength = 32` | **document amended to the code** (F-1) | the names are already in the tree and referenced by tests; renaming for a doc's sake is pure churn. The extra constant merely names the regex bound. |
| 2 | frozen F-3 said "first entry must be non-blank *and* usable, else fall back"; the code says "the list wins when it yields ≥ 1 usable entry" | **document amended to the code** (F-3) | the code's rule is one branch instead of a first-entry special case, and it keeps hand-written *usable* values instead of discarding the whole list because item 1 was blank. Both satisfy the request's requirement ("an empty list / blank first item falls back" holds for `[""]`, which is the shape that actually occurs). |
| 3 | frozen F-3 said a list entry over its cap is *truncated* on read; the code *drops* it | **document amended to the code** (F-3) | a truncated phone/e-mail/URL is a wrong value published to buyers; dropping it is the only read-side behaviour that cannot mislead. The legacy scalars keep their old truncation. |
| 4 | frozen F-4 counted only non-blank entries toward the cap and had "values"/"Every …" wording; the code counts raw array elements and words the messages per key | **document amended to the code** (F-4) | counting raw elements refuses a silent 5-of-6 save, and the per-key merged messages are what the shipped tests assert. |
| 5 | request doc (`§Ownership`) and an earlier draft of `TASKS.md` named the shared panel `shared/ui/receipt-review-panel.tsx`; the code put it at `features/merchant/ReceiptReviewPanel.tsx` | **documents amended to the code** | `shared/ui` is for domain-free primitives; this panel knows `OrderDetailDto`, the payment-decision endpoint and the order cache keys. Colocation in `features/merchant/` is the correct home, and both call sites are merchant routes. |

Anything **not** in this table is still frozen as written. In particular F-2 (DTO order/types), F-5
(`ConsumedKeys` and `KNOWN_KEYS`), F-6 (generated contract), F-8 (rejected alternatives) and F-9 (client
obligations) are in force.

