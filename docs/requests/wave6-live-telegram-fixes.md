# Wave 6 — live-Telegram usability wave (8 items)

| Field | Value |
| --- | --- |
| Request | Wave 6 — eight defects/requests observed in the real Telegram Android client |
| Base | `main` @ `1a6a057` (merge of PR #31) |
| Branch | `fix/wave6-live-usability` |
| Scope | 8 items (W6-1 … W6-8). **No merge, no deploy.** |
| Migrations | **None.** `Customer.TelegramUsername`, the order columns and the `ShopSetting` key/value table already exist. |
| Budget baseline (measured on `main`: `pnpm build && pnpm bundle:check`) | entry 112,469 / 128,000 B (**15,531 B**) · total JS 284,325 / 291,840 B (**7,515 B**) · CSS 8,525 / 8,704 B (**179 B**) |

## Global constraints

- **CSS headroom is 179 B.** Every UI change must reuse utility classes that already appear in the built
  stylesheet. No new spacing step, colour/opacity variant, arbitrary value (`text-[13px]`), new `@theme` token,
  or new CSS rule. `pnpm bundle:check` on the built tree is the only proof; a positive CSS delta that crosses
  8,704 B blocks the wave.
- **Total JS headroom is 7,515 B.** No new npm dependency. Prefer deleting markup over adding it: the two list
  rewrites (orders, products) must not grow the total by more than ~1.5 kB each.
- No hardcoded colours, no physical directional classes (`ml-`/`pr-`/`left-`/`right-` — logical only), no emoji
  icons, no `100vh`, a persistent `<Label>` on every form field, 44×44 minimum touch targets with `shrink-0`
  inside flex rows.
- **Locale JSON is already written** (`frontend/src/locales/{fa,en}.json`, parity verified, 658 keys each). The
  keys listed per item exist. **Do not edit the locale files**; if a key is genuinely missing, report it in the
  completion message instead of inventing one.
- Contract is generated, never hand-edited: `dotnet run --project backend/src/TelegramCrm.Api -c Release --
  --generate-openapi contracts/openapi.json` then `pnpm --dir frontend gen:api`. The orchestrator runs `gen:api`
  once after the backend session exits — frontend sessions in Wave B read `src/types/api.d.ts` as it is then.
- Worktree sharing: **only the orchestrator** runs `pnpm build`, `pnpm bundle:check`, the full `pnpm test`, the
  `ui:audit` matrix and `vitest run` over the whole suite. Specialists may run
  `npx tsc --noEmit -p tsconfig.app.json` and **targeted** `npx vitest run <file>`. Never start a dev/preview
  server.
- One writer per file. Ownership map in §Ownership; do not edit a file owned by another session.
- Do not edit `STATUS.md`, `TASKS.md`, `docs/**`, `contracts/openapi.json` (backend regenerates it), or
  `frontend/scripts/**` (harness/fixtures are the orchestrator's).

### Pre-read (mandatory, both languages of every string already exist)

1. `docs/ui-reference/DESIGN_SPEC.md`
2. `docs/ui-reference/templates/merchant-panel.md` (or the closest matching template)
3. Skill `telegram-miniapp-ui` (already loaded in the profile).

---

## W6-1 — copy-ID button must sit inline beside the Telegram ID value

**File.** `frontend/src/features/merchant/MerchantCustomersPage.tsx` (customer card + expanded detail block)

**Defect.** In the expanded customer detail the copy icon renders *below* the «آیدی تلگرام» value and hangs to
the left: the value sits in a `flex flex-col` column while the icon button follows it in a row whose cross-axis
alignment is `items-center` but whose wrapper wraps. In RTL the icon lands under and at the wrong edge.

**Contract.**
- One row: `inline-flex items-center gap-1.5` (existing utilities only) holding **`<span dir="ltr">` value with
  `[unicode-bidi:isolate]` and `truncate`** + the icon `Button variant="ghost" size="icon" shrink-0`.
- The row lives inside the label column (`min-w-0`, `text-start`); the label «آیدی تلگرام» stays above it and
  both stay start-aligned in RTL and LTR.
- Same treatment wherever else the copy control renders beside the ID (grep `copyTelegramId`), including the
  compact row if it shows the value + copy.
- Keep `aria-label` semantics (`copyUsername` vs `copyTelegramId` vs `merchant.linkCopied`) and the existing
  `aria-live` status line. No new classes; the 44 px box comes from `size="icon"`.
- Test: a unit assertion that the value and the button share one parent with `inline-flex`, and that the button
  keeps `aria-label` for both the username and the numeric-id shape (extend the existing customer-page test
  file, do not create a parallel one).

## W6-2 — remove the trailing divider / empty footer under lists

**Files.** `MerchantCustomersPage.tsx`, `MerchantOrdersPage.tsx`, `MerchantProductsPage.tsx` (each owned by its
own session).

**Defect.** `<ol class="divide-y divide-border">` inside `Card p-0` draws a border under the **last** item, and the
pagination wrapper (`border-t px-3 py-2`) still renders a divider when there is only one page.

**Contract.**
- Every `divide-y` list item that renders a trailing border gets `last:border-b-0`, **or** the list is split
  into standalone cards with `space-y-2.5` / `space-y-3` (no double border, no inner wrapper card). Pick one per
  page and keep it consistent inside that page.
- Pagination footer renders **only** when `total > pageSize` (or when the component itself decides to hide);
  when it renders, it keeps `border-t px-3 py-2`. No empty footer div, no leftover padding band.
- The page must end flush on the last card/row: no visible hairline and no blank 8-12 px strip below the last
  item, in both `fa` and `en`, light and dark.
- No new utility classes.

## W6-3 — on-demand Telegram handle refresh from the «چت مستقیم» tap (backend + frontend)

**No background task, no cron, no periodic job.**

### Backend

**New endpoint:** `POST /api/v1/merchant/customers/{id:guid}/refresh-telegram` on the existing
`/api/v1/merchant/customers` group (`RequireAuthorization("Merchant")`, `WithTags("Merchant.Customers")`).

**Response:** `CustomerTelegramRefreshDto(string? TelegramUsername, bool Synced)` — always **200** for a customer
that exists in the caller's tenant; `404` (`customer_not_found`, via the existing `NotFound(id)` helper) for any
other id, so a cross-tenant id and a non-existent id are indistinguishable.

**Live read:** new abstraction in `Application/Abstractions/ITelegramChatLookup.cs`:

```csharp
Task<string?> GetChatUsernameAsync(long telegramUserId, CancellationToken cancellationToken = default);
```

Return the `result.username` of Bot API `getChat` (bare handle, no `@`); return **null** — never throw — for
`chat not found` / `403` / any non-2xx / timeout / cancelled / unconfigured token.

Implementation `Infrastructure/Telegram/HttpTelegramChatLookup.cs`: typed `HttpClient` with
`client.Timeout = TimeSpan.FromSeconds(2.5)`, URL `https://api.telegram.org/bot{token}/getChat?chat_id={id}`,
token from `IConfiguration["TELEGRAM_BOT_TOKEN"] ?? TelegramBotOptions.BotToken`.
**Registered with `.RemoveAllLoggers()`** — the URI carries the bot token at `Information` level otherwise
(same reasoning and same comment style as `HttpTelegramPreparedMessageSender` in `DependencyInjection.cs`).

**Cooldown:** in-process, per `(tenantId, customerId)`, **5 minutes**, `ConcurrentDictionary` of
`Environment.TickCount64` or equivalent inside a small singleton (`TelegramChatRefreshCooldown`). A call inside
the window returns the current DB value with `Synced = false` and does not touch the Bot API. Test asserts the
spy is called **once** across two calls.

**Semantics of `Synced`:** `true` iff a live `getChat` read succeeded during this call (whether or not the value
changed); `false` on cooldown, timeout, chat-not-found, or unconfigured token. Never a 5xx for those cases.

**Persistence:** when the live read returns a username that differs from `Customer.TelegramUsername`, update and
save it (tenant-scoped `Db.Customers` query, `Clock.UtcNow` for `UpdatedAt`; no migration).

**Tests** (`backend/tests/…/Integration` + unit):
1. live read returns a *new* handle → 200, DB row updated, `synced: true`;
2. live read returns `null` (chat not found) → 200, `telegramUsername` = the DB value, `synced: false`, row untouched;
3. timeout → same as (2);
4. cooldown: second immediate call → 200, `synced: false`, spy call count still 1;
5. another tenant's customer id → 404;
6. **token-leak guard**: capture an application `ILoggerProvider` while the typed client is exercised, assert
   neither the token nor `api.telegram.org` appears in any log entry (success path included). Reuse the pattern
   from the prepared-share leak test.

`ITelegramChatLookup` is replaced with a spy/fake in the integration test factory, exactly like
`ITelegramBotSender`.

### Frontend

`MerchantCustomersPage.tsx` (Wave B). The «چت مستقیم» CTA (card button) and the row icon both route through one
handler:

- No username (numeric id only) → set `refreshing = true` (spinner on that button, `aria-label` =
  `merchant.customers.refreshingTelegram`), `POST …/refresh-telegram`; on a fresh username → update the cached
  list (merge into the `['merchant', tenantKey, 'customers']` query data / invalidate) and open
  `openTelegramLink('https://t.me/<username>')`; still no username → fall back to the existing
  `tg://user?id=<id>` path (`<a>` navigation, unchanged).
- Already has a username → fire the same refresh with a client-side cooldown (module-level `Map` keyed by
  customer id, 5 min) and open `https://t.me/<name>` **immediately** with the cached handle; when the response
  arrives with a different handle, open the new one (or just update the cache if a link is already open —
  never double-navigate on the happy path). On error/timeout keep the old handle and open it.
- The tap must not become a dead button: `openTelegramLink` for the cached handle fires synchronously in the
  click (no `await` before it). Request failures are silent (no error toast).
- Spinner: `Loader2` with `animate-spin` (already used in the app) or the existing busy pattern — **no new
  utility class**.

## W6-4 — shipping switch hint copy

**Files.** locales only — **already applied by the orchestrator**, no code change.
`merchant.shipping.requiresAddressHint` = «برای محصولات دیجیتال یا خدماتی که نیاز به ارسال فیزیکی و آدرس
ندارند روشن کنید» / “Turn on for digital products or services that don't require a shipping address.”
Verification: the hint renders that exact string and no longer mentions «تحویل حضوری» / “in-person pickup”
(the existing shipping-sheet test asserting the old copy must be updated to the new one).

## W6-5 — orders list redesign (readability + BiDi)

**File.** `frontend/src/features/merchant/MerchantOrdersPage.tsx` (+ `payment-badge.tsx` if the badge needs a
single-line treatment; that file is exclusively this session's in Wave A).

**Contract.**
- **Standalone cards**: `<li>` becomes a real card (`rounded-control border border-border bg-card p-3`) in a
  `space-y-2.5` / `space-y-3` list — no `divide-y`, no outer `Card p-0` wrapper, no trailing divider (W6-2).
- **Top row:** `#<orderNumber>` in `dir="ltr"` + `[unicode-bidi:isolate]` + `tabular-nums`, prominent
  (`text-base font-bold text-primary`), and the order total prominent on the opposite side
  (`tabular-nums text-base font-bold`), with the expand/collapse icon `shrink-0` beside the money.
- **Middle row:** customer name in `<bdi>` (or `dir="auto"` + isolate) and the date in a `whitespace-nowrap`
  span, separated by a clean dot/• — the Persian date must never break mid-number («۱۴۰۵» split across lines)
  and the English name must not reorder the date. Verify at 375 px in `fa` and `en`.
- **Bottom row:** exactly two compact single-line badges side by side — processing status (`OrderStatusBadge`)
  and payment status (`PaymentStatusBadge`), each with its icon, colour and `whitespace-nowrap`. No repeating
  «وضعیت پردازش» / «وضعیت پرداخت» headings per card (the column headings above the list stay).
- Payment labels come from the shortened locale values («فیش در انتظار بررسی», «در انتظار فیش» /
  “Receipt under review”, “Awaiting receipt”) — they must fit the filter chips at 375 px and the card badge on
  one line.
- **Expanded bank-verification card**: a tidy two-column/two-row grid with short labels «مبلغ واریز»,
  «شماره سفارش», «زمان ارسال فیش» (`orders.bankVerificationAmountLabel`,
  `orders.bankVerificationOrderRefLabel`, `orders.receiptSubmittedAtLabel`), values isolated
  (`transact`/`dir="ltr"` for the amount and the order number, `nowrap` for the timestamp), so no title wraps
  to two unbalanced lines.
- Keep every existing behaviour: `aria-expanded`/`aria-controls`, `role="region"` detail block, tracking code,
  note clamp, receipt lightbox, payment decision actions, pagination.
- No new utility classes; `tabular-nums` on every number.

## W6-6 — search in the orders section (backend + frontend)

### Backend

`GET /api/v1/merchant/orders` gains two optional query parameters:
- `q` (`string?`) — case-insensitive contains over **order number** (with or without a leading `#`, Persian/Arabic
  digits normalised to ASCII before comparing), **customer display name**, **customer telegram username**,
  **customer phone** and **tracking code**;
- `paymentStatus` (`string?`) — `Enum.TryParse<PaymentStatus>(…, ignoreCase: true)`, unknown value →
  `DomainException("invalid_payment_status_filter", …)` (same shape as `invalid_status_filter`).

Compose with the existing `status` and `customerId` filters in one `IQueryable`, tenant-scoped (`RequireTenantId`).
Escaping uses the existing `SearchPattern.Contains` / `SearchPattern.EscapeChar` helper, `ToLower()` on both
sides (the customer list already does this — copy that shape, respect the `CA1304/CA1311` pragma pattern).
Order-number matching is numeric: normalise the `q` digits and compare `o.OrderNumber.ToString()` contains, so
`#1003`, `1003` and `۱۰۰۳` all match.

**Test** (integration): seed 3 orders with distinct customer names / tracking codes / numbers; assert
(a) `?q=1003` and `?q=%231003` and `?q=&#x66f1;&#x66f0;&#x66f0;&#x66f3;` return the same single order,
(b) `?q=<customer name fragment>` matches case-insensitively, (c) `?q=<tracking>` matches, (d)
`?status=Shipped&paymentStatus=ReceiptSubmitted&q=…` intersects, (e) unknown `paymentStatus` → 400
`invalid_payment_status_filter`, (f) another tenant's order is never returned.

### Frontend

`MerchantOrdersPage.tsx` (Wave B, after W6-5): a search box above the list mirroring the customers/products pages
— `Input type="search"` (or the shared search control) with `orders.searchPlaceholder`, debounce ~300 ms, a
clear (×) button (`orders.searchClear`, only when non-empty), `dir="auto"`, min-height 44. The `q` goes to the
server in the same query key as the filters; `paymentFilter` moves server-side too (`paymentStatus` param) and
the obsolete `orders.paymentFilterScopeHint` line is deleted from the render (the key is gone from both locales).
Empty result reuses `orders.empty` / `app.emptyTitle`. Keep `allTotal`/tab counts consistent with the
server-side totals (no client-side subtraction over one page).

## W6-7 — products list redesign (BiDi + 3 actions + „more” menu)

**File.** `frontend/src/features/merchant/MerchantProductsPage.tsx` (exclusive owner in Wave A).

**Contract.**
- **BiDi:** price and category are two independent elements, each `dir="ltr"` + `[unicode-bidi:isolate]` (or
  `<bdi>`), inside a `flex flex-wrap items-center gap-x-2`. A price must never render as «VPN · تومان ۵۰۰,۰۰۰»
  — the currency word and the number stay one isolated run, the category label its own.
- **Card layout** (`rounded-control border border-border bg-card p-3`, standalone cards in `space-y-2.5`, no
  `divide-y`, no trailing divider):
  - Thumbnail 56×56 (`size-14`), `rounded-control overflow-hidden`, neutral `bg-muted` for products without an
    image (never a white box on the dark theme), `object-cover`;
  - product title prominent (`font-semibold text-foreground`, truncate or clamp-2 per DESIGN_SPEC);
  - price bold and readable (`text-base font-bold tabular-nums`);
  - compact badges: category + stock + active/inactive (`Badge` primitive, single line, `whitespace-nowrap`).
- **Action row:** replace the six unlabelled icon buttons with **one single-line row** at 375 px, fa and en:
  `ویرایش` (`Pencil`), `موجودی` (`Package`/`Boxes`), `اشتراک` (`Share2`), each a compact `Button size="sm"`
  (icon + short text, `merchant.catalog.editAction|stockAction|shareAction`) plus a `⋯` (`MoreHorizontal`)
  menu button that opens a menu/sheet with «مدیریت تصاویر» (`merchant.catalog.manageImagesAction`),
  «کپی لینک محصول» (`merchant.catalog.copyProductLink`) and «حذف محصول»
  (`merchant.catalog.deleteProductTitle`, destructive styling, visually separated so it is not hit by mistake).
  Every control ≥44 px tall (`min-h-11` or `size="sm"` with padding that reaches 44) and `shrink-0`; the row
  must not wrap in either language at 375 px — the three labelled buttons flex, the menu button stays fixed.
  Use the existing `Sheet`/`ConfirmDialog` primitives for the menu and the delete confirmation; no new
  dependency, no new utility class family.
- Keep every existing flow: edit sheet, stock sheet, images panel, share, copy link, delete-confirm, category
  filter, search, pagination.

## W6-8 — support accounts + structured contact channels (full stack, no migration, `ShopSetting`)

### Storage keys (jsonb string values, exactly these)

| Key | Value |
| --- | --- |
| `support_telegram` | **legacy** — kept, always mirrors the **first** account's handle |
| `support_telegram_accounts` | JSON array `[{"label": string\|null, "username": string}]`, max **5** |
| `support_phone` | free text, ≤ 32 chars |
| `support_email` | free text, ≤ 254 chars |
| `telegram_channel` | handle, normalised without `@` |
| `instagram` | handle or URL text, ≤ 64 chars |
| `website` | `https://…` only, ≤ 300 chars |
| `working_hours` | free text, ≤ 200 chars |
| `shop_address` | free text, ≤ 300 chars |

### Backend — `StorefrontShopDto` + projection

`StorefrontShopDto` gains, after `SupportTelegram`:
`IReadOnlyList<StorefrontSupportAccountDto> SupportTelegramAccounts`,
`string? SupportPhone`, `string? SupportEmail`, `string? TelegramChannel`, `string? Instagram`,
`string? Website`, `string? WorkingHours`, `string? ShopAddress`.
`StorefrontSupportAccountDto(string? Label, string Username)`.

`StorefrontAboutProjection.Project` reads the new keys:
- accounts: parse the JSON array defensively (bad JSON → empty), keep at most 5, validate each handle with the
  existing `SupportHandleRegex` (normalise `@`/`t.me/`), drop invalid/duplicate entries, keep merchant labels
  trimmed and ≤ 40 chars; **fallback**: when the array is absent/empty and the legacy `support_telegram` is
  valid, expose that single account with `Label = null`.
- `SupportTelegram` stays exactly as today (the first account's handle) — old clients keep working.
- the eight new keys are **excluded from `customFields`** (they are structured, not custom) and pass through the
  same truncation caps as the table above; `website` is rejected unless it starts with `https://`;
  `telegram_channel` goes through the handle regex.
- `StorefrontService.GetShopAsync` passes the new values (no extra query — the keys are already in the settings
  read).

`UpdateSettingsRequestValidator` rejects (400) a `support_telegram_accounts` array with > 5 entries, an invalid
handle, an email without `@`, or a non-`https://` website — server-side, so a hand-written API call cannot
publish junk.

**Tests:** unit tests for the projection (legacy fallback, cap at 5, invalid handle dropped, structured keys not
duplicated in `customFields`, `supportTelegram` mirror) + integration test that `GET /storefront/{slug}` returns
the structured block and never leaks `Id`/`TenantId`; validator test for the > 5 case.

### Frontend — `MerchantSettingsPage.tsx` (Wave A, generic key/value PUT)

Section «اطلاعات پشتیبانی و راه‌های ارتباطی فروشگاه» becomes:
- **Support accounts list** (dynamic, max 5): each row = label input (`merchant.settings.supportAccountLabel`,
  placeholder `supportAccountLabelPlaceholder`) + handle input (`supportAccountUsername`, placeholder
  `supportAccountUsernamePlaceholder`, validated by the existing `isValidOptionalTelegramUsername`) + a remove
  icon button (`removeSupportAccount`, 44 px). «افزودن اکانت پشتیبانی» button (`addSupportAccount`) disabled at 5
  with `supportAccountsMax` as the hint. Row 1's handle writes **both** `support_telegram_accounts` (JSON) and
  the legacy `support_telegram` key. Keep `supportAccountsTitle` / `supportAccountsDesc` as the section legend.
- **Contact channels** block (`supportContactTitle` / `supportContactDesc`): phone, email, telegram channel,
  instagram, website, working hours, shop address — one labelled input each, placeholders from the locale,
  validation messages `validationSupportPhone|Email|Website|SupportUsername`.
- Keep «معرفی کوتاه فروشگاه» (`store_bio`) and «توضیحات ارسال» (`shipping_note`) as they are.
- Keep the collapsible «فیلدهای سفارشی اضافی» accordion; `KNOWN_KEYS` grows by the new keys so they never
  appear twice (in the structured block and in custom fields).
- The PUT payload stays a flat `settings` array; saving is the existing whole-set replace. No new dependency,
  no new utility family; reuse `Accordion`, `Input`, `Label`, `Button`, `Badge`.

### Frontend — storefront `StorefrontAboutPage.tsx` (Wave B)

- Each support account renders as a direct «گفت‌وگو در تلگرام» button (`openTelegramLink('https://t.me/<u>')`)
  with its label/role shown beside/below it (label omitted when null; fall back to `aboutSupportHeading`).
- Contact channels render as clickable cards/buttons: phone → `tel:` (`aboutCallCta`), email → `mailto:`
  (`aboutEmailCta`), channel → `openTelegramLink` (`aboutChannelCta`), instagram → `https://instagram.com/<handle>`
  (`aboutInstagramCta`), website → `openLink` **only if it starts with `https://`** (`aboutWebsiteCta`),
  working hours and address as plain labelled rows (`aboutWorkingHoursLabel`, `aboutAddressLabel`), all inside
  one `aboutContactHeading` card, all `dir="ltr"` + isolate for machine values.
- Custom fields render *below* the structured cards exactly as today. Empty state unchanged (now also considers
  the new fields).

---

## Ownership map (one writer per file)

| Session | Files |
| --- | --- |
| `backend` (Wave A) | `backend/src/**` (CustomerEndpoints, MerchantOrderEndpoints, CustomerService, MerchantPanelDtos/Validators, OrderService, StorefrontDtos/StorefrontAboutProjection/StorefrontService, new `ITelegramChatLookup`, new `HttpTelegramChatLookup`, `Infrastructure/DependencyInjection.cs`), `backend/tests/**`, `contracts/openapi.json` (regenerate) |
| `frontend` A1 | `MerchantCustomersPage.tsx` + its test file |
| `frontend` A2 | `MerchantOrdersPage.tsx`, `payment-badge.tsx`, their tests |
| `frontend` A3 | `MerchantProductsPage.tsx` + its test file |
| `frontend` A4 | `MerchantSettingsPage.tsx` + its test file |
| `frontend` B1 | `MerchantCustomersPage.tsx` (after A1) |
| `frontend` B2 | `MerchantOrdersPage.tsx` (after A2), `StorefrontAboutPage.tsx` |
| orchestrator | locales, `frontend/scripts/**`, `docs/**`, `STATUS.md`, `pnpm gen:api`, build/budget/audit/e2e |

## Gates (orchestrator)

`dotnet build Release` (0 warnings) · `dotnet format --verify-no-changes` · `dotnet test` with
`TEST_POSTGRES_CONNECTION_STRING` exported · openapi regen idempotent · `pnpm typecheck` · `lint` ·
`tokens:check` · `test` · `build` · `bundle:check` (entry / total / CSS) · `ui:audit` 4 modes
(`fa`/`en` × light/dark) with `--mock-tma --hostile-tg-theme` on `/merchant/customers` (list + expanded),
`/merchant/orders`, `/merchant/products`, `/merchant/settings`, `/s/noor-gallery/about` · full-stack e2e on
compose (`:8090`) · `qasec` review · PR without merge.
