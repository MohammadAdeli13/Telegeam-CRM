# ADR-0002 — Order Currency Snapshot, Conversion Modes & Rounding

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Mohammad (product owner — frozen decisions confirmed), `architect`
- **Supersedes:** none
- **Related:** ADR-0001 (repo topology, file ownership), `docs/architecture/phase-0-contract.md` v1.2 §2 · §4.3, ADR-0003 (TMA-only access & entry routing), `docs/requests/v0.2.1-currency-tma-only.md`

---

## 1. Context

Verified in the repository on branch `feat/v0.2.1-currency-tma-only` (HEAD `bf4c736`):

| Fact | Evidence |
|---|---|
| The shop currency is a single mutable column | `backend/src/TelegramCrm.Domain/Entities/Tenant.cs:17` — `public string Currency { get; set; } = "IRT";`, `varchar(3)` (`Persistence/Configurations/TenantConfigurations.cs:17`) |
| Money is stored without a unit | `Order.SubtotalAmount/ShippingAmount/TotalAmount` are `numeric(18,2)` (`OrderConfigurations.cs:22-24`); there is **no** `Currency` column on `Orders` (`Entities/Order.cs`) |
| Currency can already be changed with no conversion | `MerchantShopService.UpdateAsync` assigns `tenant.Currency = request.Currency` (`Application/Merchant/MerchantShopService.cs:49-52`) |
| Product prices are plain `numeric(18,2)` | `Product.Price` (`Entities/Product.cs:21`), mapped in `CatalogConfigurations.cs` |
| Supported codes are fixed | `Application/Common/ShopCurrencies.cs` — `IRT, IRR, USD, EUR` |

`Tenant.Currency` is therefore a *label*, not a unit of record. Two defects follow:

1. **Historical mis-labelling.** After `PATCH /api/v1/merchant/shop { currency }`, every past order total (e.g. `1 250 000`) is still `numeric(18,2)` but is now read as USD/EUR by every consumer (`StorefrontService`, order DTOs, invoices). The books silently change value.
2. **Mixed catalogue.** Products keep the old numeric scale while the shop claims a new currency, so a 1 250 000 IRT product is advertised as 1 250 000 USD.

The v0.2.1 goal is a shop currency change that is **explicit, previewable, atomic, arithmetically deterministic, and history-preserving**.

**Riskiest technical assumption:** that preview and apply can never disagree. Mitigation: both paths call the *same pure function* over the *same ordered input set* inside one transaction (§3.7, §3.9). This is the assumption `qasec` must attack first.

---

## 2. Decision (frozen, owner-confirmed — verbatim)

1. `Orders.Currency varchar(3) NOT NULL`, backfill from `Tenants.Currency` with fallback `'IRT'`.
2. `exchangeRate` direction: *"1 unit of source currency = exchangeRate units of target currency (multiply)"*. `IRR->IRT` rate = `0.1`.
3. Rounding: `roundingStep` if `>0`, else `0` decimals for `IRR`/`IRT` and `2` for `USD`/`EUR`, `MidpointRounding.AwayFromZero`; response reports `roundedItems` count + up to 5 samples + totals.
4. `AutoFixedRatio`: only `IRR<->IRT`, exact ratio `10`. `CustomExchangeRate`: `IRT`/`IRR`<->`USD`/`EUR` and `USD`<->`EUR` with `exchangeRate>0`. `KeepRawNumbers` only with `acknowledgeNoConversion:true`.
5. Endpoints: `POST /api/v1/merchant/shop/currency-change-preview` and `POST /api/v1/merchant/shop/change-currency`. `PATCH /api/v1/merchant/shop` with a different currency -> `400` code `currency_change_requires_conversion_endpoint`; same value -> no-op `200`.

Everything in §2 is binding. §3 specifies *how*; where §3 adds a detail not fixed by §2 it is marked **Design decision (D-n)** with its rationale, so the owner can veto one line without reopening the ADR.

---

## 3. Specification

### 3.1 Money unit of record — `Orders.Currency` (D1)

**Schema**

```
ALTER TABLE "Orders" ADD COLUMN "Currency" character varying(3) NOT NULL DEFAULT 'IRT';
-- backfill (run inside the same migration, after AddColumn, before the default is dropped)
UPDATE "Orders" o
   SET "Currency" = COALESCE(NULLIF(BTRIM(t."Currency"), ''), 'IRT')
  FROM "Tenants" t
 WHERE t."Id" = o."TenantId";
-- rows whose tenant row is missing keep the 'IRT' default (defence; FK makes this unreachable)
ALTER TABLE "Orders" ALTER COLUMN "Currency" DROP DEFAULT;
ALTER TABLE "Orders" ADD CONSTRAINT "CK_Orders_Currency"
    CHECK ("Currency" IN ('IRT','IRR','USD','EUR'));
```

**EF model** — `backend/src/TelegramCrm.Domain/Entities/Order.cs`

```csharp
/// <summary>ISO-style shop currency snapshot taken at order creation (ADR-0002 §3.1).</summary>
public string Currency { get; set; } = string.Empty;
```

**Mapping** — `backend/src/TelegramCrm.Infrastructure/Persistence/Configurations/OrderConfigurations.cs`

```csharp
builder.Property(e => e.Currency).IsRequired().HasMaxLength(3);   // no HasDefaultValue: inserts must supply it
```

Migration file (generated, never hand-edited beyond the backfill block above):
`backend/src/TelegramCrm.Infrastructure/Persistence/Migrations/<timestamp>_AddOrderCurrencySnapshot.cs`,
plus the regenerated `CrmDbContextModelSnapshot.cs`.

**Write path** — `backend/src/TelegramCrm.Application/Storefront/StorefrontService.cs`, `PlaceOrderAsync`, in the same `Order` construction that already reads the tenant:

```csharp
Currency = tenant.Currency,
```

**Invariants**

| Id | Invariant | Enforcement |
|---|---|---|
| I-1 | `Order.Currency` is set exactly once, at insert | No mapping path assigns it after creation; the only `Order` writers are `PlaceOrderAsync` and status/payment transitions, none of which touch `Currency` |
| I-2 | `Order.Currency` equals the shop currency **at the moment of placement**, not at read time | Snapshot column; read paths never look at `Tenant.Currency` for an order's unit |
| I-3 | A currency change never rewrites `Orders` or `OrderItems` | Conversion service touches only `Products` and `ShippingMethods` (§3.5); asserted by test |
| I-4 | Open orders do **not** block a currency change | No status precondition anywhere in `MerchantCurrencyService`; snapshot makes blocking unnecessary |

**Exposure (required for the snapshot to be observable)** — `backend/src/TelegramCrm.Application/Orders/OrderDtos.cs`:

```csharp
public sealed record OrderSummaryDto(..., string Currency, ..., DateTimeOffset PlacedAt, uint RowVersion);
public sealed record OrderDetailDto(..., string Currency, ..., IReadOnlyList<OrderItemDto> Items, ...);
```

Mapping sites to update: `Application/Orders/OrderService.cs` (`MapSummary` / `MapDetail`, `:798`), `Application/Storefront/StorefrontService.cs` (the two `new OrderSummaryDto(` / detail mapping sites).

**Design decision (D1)** — expose `Currency` on order DTOs.
Rationale: without it, a client cannot render a historical order in its real unit; the snapshot would be invisible and the defect only half-fixed. This is the minimum contract addition that makes the snapshot usable. Rejected: inferring the unit client-side from "current shop currency" — that is exactly the bug being fixed.

### 3.2 Exchange-rate semantics (D2)

> `exchangeRate` direction: **1 unit of source currency = exchangeRate units of target currency (multiply)**.

```
amountTarget = amountSource * exchangeRate
```

Mandatory table (source → target = rate):

| From | To | Mode | Rate | Check |
|---|---|---|---|---|
| `IRR` | `IRT` | `AutoFixedRatio` | `0.1` | 10 IRR = 1 IRT |
| `IRT` | `IRR` | `AutoFixedRatio` | `10` | 1 IRT = 10 IRR |
| `IRR` | `USD` | `CustomExchangeRate` | `exchangeRate` | e.g. `0.0000017` (1 IRR = 0.0000017 USD) |
| `USD` | `IRR` | `CustomExchangeRate` | `exchangeRate` | e.g. `588235.29` |
| `IRT` | `USD` | `CustomExchangeRate` | `exchangeRate` | e.g. `0.000017` |
| `USD` | `IRT` | `CustomExchangeRate` | `exchangeRate` | e.g. `58823.53` |
| `USD` | `EUR` | `CustomExchangeRate` | `exchangeRate` | e.g. `0.92` |
| `EUR` | `USD` | `CustomExchangeRate` | `exchangeRate` | e.g. `1.087` |

Rules:

- `AutoFixedRatio` is the **only** permitted mode for `IRR<->IRT`; the ratio is exactly `10` and is not caller-supplied. A caller-supplied `exchangeRate` in this mode → `400 exchange_rate_not_allowed`.
- `CustomExchangeRate` is **required** for every pair involving `USD` or `EUR`. Missing/`null` rate → `400 exchange_rate_required`; rate `<= 0`, more than 6 decimal places, or `> 1_000_000` → `400 invalid_exchange_rate`.
  *Design decision (D2a):* the upper bound and 6-dp scale exist so a target amount always fits `numeric(18,2)` (16 integer digits) and the preview cannot be defeated by 20-digit noise. Rejected: unbounded `decimal`.
- `KeepRawNumbers`: `amountTarget = amountSource` (identity), `effectiveExchangeRate = 1`, no `exchangeRate` accepted.
- Same-currency (`from == to`) is never a conversion: `400 currency_unchanged` on both endpoints, and a no-op `200` on `PATCH`.

### 3.3 Conversion modes (D3)

Wire values are exact strings (enum stored/validated as `string`, consistent with `OrderStatus`/`PaymentMethod` conventions):

```csharp
public enum CurrencyConversionMode { AutoFixedRatio, CustomExchangeRate, KeepRawNumbers }
```

Mode × pair matrix (the only legal cells):

| Mode | `IRR<->IRT` | `IRT/IRR<->USD` | `IRT/IRR<->EUR` | `USD<->EUR` |
|---|---|---|---|---|
| `AutoFixedRatio` | **legal** (rate 0.1 / 10) | 400 `mode_not_supported_for_currency_pair` | 400 | 400 |
| `CustomExchangeRate` | 400 `mode_not_supported_for_currency_pair` | **legal** (`exchangeRate>0`) | **legal** | **legal** |
| `KeepRawNumbers` | **legal** (with ack) | **legal** (with ack) | **legal** (with ack) | **legal** (with ack) |

- `KeepRawNumbers` requires `acknowledgeNoConversion: true`; otherwise `400 acknowledge_no_conversion_required`. It rewrites the label only: prices keep their numeric value, `effectiveExchangeRate = 1`, `roundingStep = 0`, `roundedItems = 0`, `samples = []`. It is the explicit "I know my numbers are already in the target unit" escape hatch — and the only way to change currency without arithmetic.
- `exchangeRate` supplied with `KeepRawNumbers` → `400 exchange_rate_not_allowed`. `roundingStep` supplied with `KeepRawNumbers` → `400 invalid_rounding_step` (nothing to round).
- Any `mode` value outside the three → `400 invalid_conversion_mode`.
- `targetCurrency` outside `{IRT, IRR, USD, EUR}` → `400 unsupported_currency` (note: `PATCH /merchant/shop` keeps its existing FluentValidation `validation_failed` behaviour — no contract change there).

### 3.4 Rounding (D4)

**Step resolution**

```
step = roundingStep > 0 ? roundingStep
                        : (toCurrency ∈ {IRR, IRT} ? 1 : 0.01)
```

**Rounding**

```
rounded = decimal.Round(amountTarget / step, 0, MidpointRounding.AwayFromZero) * step
```

`decimal.Round(..., 0, AwayFromZero)` on the quotient is the single primitive; Postgres `ROUND(numeric, 0)` is *not* used so the same code path serves preview and apply.

**`roundingStep` validation**

- `roundingStep < 0` → `400 invalid_rounding_step`.
- `roundingStep == 0` means "use the default for the target currency" (it is *not* an error).
- The step must be a whole number of the target currency's minor unit, otherwise the value cannot be persisted in `numeric(18,2)` without a second, unreported rounding:
  - target `IRR`/`IRT`: `roundingStep` must have scale `0` (e.g. `1`, `1000`, `5000`). `0.5` → `400 invalid_rounding_step`.
  - target `USD`/`EUR`: `roundingStep` must have scale `<= 2` (e.g. `0.01`, `0.05`). `0.005` → `400 invalid_rounding_step`.
- `roundingStep` above `1_000_000` → `400 invalid_rounding_step` (absurd rounding destroys data; also guards overflow).

**Deterministic reporting**

| Field | Definition (exact) |
|---|---|
| `productCount` | number of `Products` rows of the tenant converted (active **and** inactive) |
| `shippingMethodCount` | number of `ShippingMethods` rows of the tenant converted (active **and** inactive) |
| `roundedItems` | number of *persisted money amounts* whose `rounded != amountTarget`. Amounts are: each product `Price` (1 per product), each shipping method `Price`, each non-null shipping method `FreeAboveAmount`. `KeepRawNumbers` ⇒ `0` |
| `samples` | up to **5** changed amounts, ordered by (`ItemType` asc with `"Product"` before `"ShippingMethod"`, `ItemId` asc, amount kind asc with `Price` before `FreeAboveAmount`). If fewer than 5 amounts changed, all of them are returned. Deterministic, therefore snapshot-testable |
| `productTotals.beforeTotal/afterTotal` | `Σ Price` before / `Σ rounded Price` after (both `decimal`, 2 dp) |
| `shippingTotals.beforeTotal/afterTotal` | `Σ (Price + coalesce(FreeAboveAmount,0))` before / after, so a free-above threshold change cannot hide from the totals report |

**Worked examples** (computed, not illustrative):

| Input | Rate | `amountTarget` (raw) | `step` | `rounded` | changed? |
|---|---|---|---|---|---|
| `1234.5` IRR → IRT | `0.1` | `123.45` | `1` | `123` | yes |
| `1235` IRR → IRT | `0.1` | `123.5` | `1` | `124` | yes (midpoint, away from zero) |
| `999999` IRR → IRT | `0.1` | `99999.9` | `1` | `100000` | yes |
| `1234` IRT → IRR | `10` | `12340` | `1` | `12340` | no |
| `19.99` USD → EUR | `0.92` | `18.3908` | `0.01` | `18.39` | yes |
| `2.345` USD → EUR | `1` | `2.345` | `0.01` | `2.35` | yes (banker's rounding would give `2.34`) |
| `12345` IRR, step `1000` | `1` | `12345` | `1000` | `12000` | yes |

**Overflow guard:** if any `rounded` value exceeds `9 999 999 999 999 999.99` (`numeric(18,2)` with 16 integer digits, verified) or is `< 0`, the whole request fails with `400 conversion_overflow` and nothing is written.

### 3.5 Conversion coverage (D5) — what is converted

| Entity/field | Converted? | Why |
|---|---|---|
| `Products.Price` (all rows, active + inactive) | **yes** | Inactive products are re-activated later and would otherwise re-introduce the old scale |
| `ShippingMethods.Price` | **yes** | Displayed in the current currency at checkout |
| `ShippingMethods.FreeAboveAmount` | **yes** (when non-null) | Same reason; a stale threshold silently changes the shipping fee |
| `Orders`, `OrderItems` | **no** | Historical record; protected by the §3.1 snapshot |
| `ShopSetting.Value` (JSON) | **no** | Free-form JSON; no typed money fields exist today. **Technical debt TD-1**, recorded here and in §6 |
| `OutboxMessages.Payload` | **no** | Already-materialised notifications are historical |
| Cart JSON in `sessionStorage` | **no** (backend) | Client-side; the checkout re-prices server-side from `Products`, so a stale cart self-corrects on validation |

*Design decision (D5):* shipping-method amounts are included. Rejected: "products only" — checkout would then charge a shipping fee in the old scale while the catalogue shows the new one, which is worse than the bug we are fixing.

### 3.6 Preview endpoint — `POST /api/v1/merchant/shop/currency-change-preview`

- Auth: policy `Merchant` (so `tenant_id` resolvable) — **no** writes, no lock, no version bump.
- Authorization: `MerchantOwner` only (see §3.9 `forbidden_role`), same as the apply endpoint, so the UI can render the confirmation without a second permission check.
- Side effects: **none**. It runs inside a read-only `DbContext` scope and never calls `SaveChangesAsync`.

**Request** (`backend/src/TelegramCrm.Application/Merchant/CurrencyChangeDtos.cs`):

```csharp
public sealed record CurrencyChangePreviewRequest(
    string TargetCurrency,
    string Mode,
    decimal? ExchangeRate = null,
    decimal? RoundingStep = null,
    bool? AcknowledgeNoConversion = null);
```

**Response `200`:**

```csharp
public sealed record CurrencyChangeSampleDto(
    string ItemType,        // "Product" | "ShippingMethod"
    Guid ItemId,
    string Name,
    string AmountKind,      // "Price" | "FreeAboveAmount"
    decimal OldAmount,
    decimal NewAmount);

public sealed record CurrencyAmountTotalsDto(
    int ItemCount,
    decimal BeforeTotal,
    decimal AfterTotal);

public sealed record CurrencyChangePreviewResponse(
    Guid TenantId,
    string FromCurrency,
    string TargetCurrency,
    string Mode,
    decimal EffectiveExchangeRate,
    decimal RoundingStep,
    int ProductCount,
    int ShippingMethodCount,
    int RoundedItems,
    IReadOnlyList<CurrencyChangeSampleDto> Samples,
    CurrencyAmountTotalsDto ProductTotals,
    CurrencyAmountTotalsDto ShippingTotals,
    bool RequiresAcknowledgeNoConversion);
```

`RequiresAcknowledgeNoConversion` is `true` when `Mode == "KeepRawNumbers"` and `AcknowledgeNoConversion != true` — the response is still `200` (it is a faithful preview) and the *apply* call is what returns `400 acknowledge_no_conversion_required`. This lets the UI show numbers first and ask for confirmation second.

Example (`IRT` → `USD`, `CustomExchangeRate` `0.000017`, default step `0.01`):

```json
{
  "tenantId": "0f2a…",
  "fromCurrency": "IRT",
  "targetCurrency": "USD",
  "mode": "CustomExchangeRate",
  "effectiveExchangeRate": 0.000017,
  "roundingStep": 0.01,
  "productCount": 42,
  "shippingMethodCount": 3,
  "roundedItems": 44,
  "samples": [
    { "itemType": "Product", "itemId": "…", "name": "کوسن مخملی", "amountKind": "Price", "oldAmount": 1250000.00, "newAmount": 21.25 }
  ],
  "productTotals": { "itemCount": 42, "beforeTotal": 48210000.00, "afterTotal": 819.57 },
  "shippingTotals": { "itemCount": 3, "beforeTotal": 260000.00, "afterTotal": 4.42 },
  "requiresAcknowledgeNoConversion": false
}
```

### 3.7 Apply endpoint — `POST /api/v1/merchant/shop/change-currency`

**Request:**

```csharp
public sealed record CurrencyChangeRequest(
    string FromCurrency,          // required: the currency the caller previewed
    string TargetCurrency,        // required
    string Mode,                  // required
    decimal? ExchangeRate = null,
    decimal? RoundingStep = null,
    bool? AcknowledgeNoConversion = null);
```

`FromCurrency` is **required** (*Design decision D7*). Rationale: a currency change is destructive and non-idempotent. Re-sending the same body must not convert twice. The apply path performs a conditional update on the tenant row:

```sql
UPDATE "Tenants"
   SET "Currency" = @target, "UpdatedAt" = @now
 WHERE "Id" = @tenantId AND "Currency" = @from;
```

`0` rows affected ⇒ `400 currency_change_stale_preview` (the shop already moved on, or a double-submit). Rejected: a `409`/`Idempotency-Key` scheme — `409` is outside the v0.2.1 deterministic envelope and an idempotency store is more machinery than the problem needs.

**Transaction sequence** (one `IDbContextTransaction`):

1. `SELECT` the tenant (tracked) → `404 shop_not_found`; role check → `403 forbidden_role`.
2. Validate mode/rate/step/ack against `from`/`to` (§3.2–§3.4) → `400`.
3. Conditional `UPDATE Tenants … WHERE Currency = @from` → `0` rows ⇒ `400 currency_change_stale_preview`.
4. Load the tenant's `Products` and `ShippingMethods`, ordered by `Id` ascending, and compute with `CurrencyConverter` (the same pure function used by preview).
5. Persist: per-row entity updates (`Price`, `FreeAboveAmount`, `UpdatedAt`) through EF, in `Id` order.
6. `SaveChangesAsync` once, then `COMMIT`. Any exception ⇒ `ROLLBACK`, no partial catalogue.

Step 4–5 are the contract with preview: same input set, same order, same function, same rounding — preview/apply divergence is impossible by construction. A `rowCount` mismatch after step 5 is a defect, not a client error ⇒ `500 internal_error`.

**Response `200`:**

```csharp
public sealed record CurrencyChangeResultDto(
    Guid TenantId,
    string FromCurrency,
    string TargetCurrency,
    string Mode,
    decimal EffectiveExchangeRate,
    decimal RoundingStep,
    int ProductCount,
    int ShippingMethodCount,
    int RoundedItems,
    IReadOnlyList<CurrencyChangeSampleDto> Samples,
    CurrencyAmountTotalsDto ProductTotals,
    CurrencyAmountTotalsDto ShippingTotals,
    DateTimeOffset AppliedAt);
```

Same field semantics as the preview (identical values for identical input), plus `appliedAt` (`IClock.UtcNow`). No audit table in v0.2.1 — **debt TD-2** (§6): the merchant can reconstruct the event from `Products.UpdatedAt`, and the outbox/`ShopSetting` audit trail is a v0.3 concern. Explicitly *not* silently skipped.

### 3.8 `PATCH /api/v1/merchant/shop` guard

In `MerchantShopService.UpdateAsync`, before any mutation:

```csharp
if (request.Currency is not null)
{
    if (string.Equals(request.Currency, tenant.Currency, StringComparison.Ordinal))
    {
        request = request with { Currency = null };   // no-op, not an error
    }
    else
    {
        throw new DomainException(
            "currency_change_requires_conversion_endpoint",
            "Changing the shop currency requires POST /api/v1/merchant/shop/change-currency.");
    }
}
```

- Same value ⇒ `200` with the unchanged shop (no write, `UpdatedAt` untouched).
- Different value ⇒ `400 currency_change_requires_conversion_endpoint`, **whole request rejected** — the name/language/payment fields in the same body are *not* applied (no partial PATCH). Rejected alternative: "apply the rest, ignore currency" — silent partial success is exactly the class of bug this ADR exists to remove.
- Omitted ⇒ unchanged behaviour.
- Unsupported code ⇒ existing `validation_failed` (FluentValidation, `MerchantPanelValidators.cs:22-25`) — unchanged.
- Precedence: `401` → `403` → `404` → `400` (§3.9).

### 3.9 Full error-code table (v0.2.1, currency surface)

Deterministic codes only. One code ⇒ exactly one status. No ranges.

| HTTP | `code` | Endpoint(s) | Trigger | Extra members |
|---|---|---|---|---|
| `400` | `validation_failed` | all | Body schema/field validation (FluentValidation shape already used repo-wide) | `errors` field map |
| `400` | `currency_change_requires_conversion_endpoint` | `PATCH /merchant/shop` | `currency` present and different from the shop's current currency | — |
| `400` | `currency_unchanged` | preview, apply | `targetCurrency == fromCurrency` (apply: as supplied; preview: current shop currency) | — |
| `400` | `unsupported_currency` | preview, apply | `targetCurrency` ∉ `{IRT,IRR,USD,EUR}` | — |
| `400` | `invalid_conversion_mode` | preview, apply | `mode` ∉ `{AutoFixedRatio,CustomExchangeRate,KeepRawNumbers}` (case-sensitive) | — |
| `400` | `mode_not_supported_for_currency_pair` | preview, apply | legal mode, illegal pair per §3.3 matrix (incl. `AutoFixedRatio` for non-IRR/IRT, `CustomExchangeRate` for `IRR<->IRT`) | — |
| `400` | `exchange_rate_required` | preview, apply | `CustomExchangeRate` with `exchangeRate` null/absent | — |
| `400` | `invalid_exchange_rate` | preview, apply | `exchangeRate <= 0`, `> 1_000_000`, or more than 6 decimal places | — |
| `400` | `exchange_rate_not_allowed` | preview, apply | `exchangeRate` supplied with `AutoFixedRatio` or `KeepRawNumbers` | — |
| `400` | `acknowledge_no_conversion_required` | apply only | `KeepRawNumbers` without `acknowledgeNoConversion: true` | — |
| `400` | `invalid_rounding_step` | preview, apply | `roundingStep < 0`, above `1_000_000`, wrong minor-unit scale for the target, or supplied with `KeepRawNumbers` | — |
| `400` | `currency_change_stale_preview` | apply only | `fromCurrency` ≠ current shop currency (includes double-submit) | `currentCurrency` |
| `400` | `conversion_overflow` | preview, apply | any rounded amount `< 0` or `> 9 999 999 999 999 999.99` | `productId`/`shippingMethodId` of the first offending row |
| `401` | *(framework bearer challenge, empty body + `WWW-Authenticate: Bearer`)* | all merchant endpoints | missing/invalid/expired JWT | — |
| `401` | `telegram_auth_required` | storefront + merchant | `Auth:EnforceTelegramMiniAppOnly=true` and the caller presents no Telegram-issued JWT (ADR-0003 §3.1) | — |
| `403` | `forbidden_role` | preview, apply | authenticated `MerchantStaff` (currency change is `MerchantOwner`-only, D8) | `requiredRole: "MerchantOwner"` |
| `403` | `tenant_isolation_violation` | all | `TenantGuardInterceptor` rejects a write without a resolvable tenant (existing) | — |
| `404` | `shop_not_found` | all merchant shop endpoints | tenant row for `tenant_id` missing/inactive (existing behaviour) | — |
| `404` | `product_not_found` | storefront product read | unknown/short-id-invalid/cross-tenant/inactive product | — |

`StatusFor` additions in `backend/src/TelegramCrm.Api/Infrastructure/ExceptionHandlingMiddleware.cs` (append to the `400` arm):

```
"currency_change_requires_conversion_endpoint", "currency_unchanged", "unsupported_currency",
"invalid_conversion_mode", "mode_not_supported_for_currency_pair", "exchange_rate_required",
"invalid_exchange_rate", "exchange_rate_not_allowed", "acknowledge_no_conversion_required",
"invalid_rounding_step", "currency_change_stale_preview", "conversion_overflow"
    => StatusCodes.Status400BadRequest,
"forbidden_role" => StatusCodes.Status403Forbidden,
```

*Design decision (D8):* the mutation (and its preview) is `MerchantOwner`-only, `403 forbidden_role` otherwise. Rationale: it rewrites every price in the shop in one shot; the existing `Merchant` policy does not distinguish owner from staff (`AuthenticationSetup.cs:73-77`), and staff re-labelling the books is an audit failure. Rejected: "any Merchant-policy holder" — simpler, but grants a destructive money operation to the least-privileged merchant role. This is a *new* restriction; `PATCH /merchant/shop` keeps its current policy for non-currency fields.

### 3.10 Pure function — single source of truth

New file `backend/src/TelegramCrm.Application/Common/CurrencyConverter.cs`:

```csharp
public static class CurrencyConverter
{
    public static decimal ResolveRoundingStep(string toCurrency, decimal? roundingStep);
    public static decimal Convert(decimal amount, decimal exchangeRate, decimal step);
    public static bool IsSupportedPair(string from, string to, CurrencyConversionMode mode);
    public static decimal ResolveRate(string from, string to, CurrencyConversionMode mode, decimal? exchangeRate);
}
```

Requirements: no I/O, no `DateTime`, no ambient state, no `CultureInfo` dependence (`decimal` arithmetic only), pure. Unit tests must cover §3.4's worked examples plus IRR/IRT/`0.1`/`10` edge cases and the midpoint case `2.345 → 2.35`.

### 3.11 Blast radius

| Area | File | Change |
|---|---|---|
| Domain | `Domain/Entities/Order.cs` | `+ Currency` |
| Persistence | `Persistence/Configurations/OrderConfigurations.cs` | mapping + check constraint |
| Persistence | `Persistence/Migrations/<ts>_AddOrderCurrencySnapshot.cs`, `CrmDbContextModelSnapshot.cs` | new migration (generated) |
| Persistence | `Persistence/OrderExpiryProcessor.cs` | **verify** it does not construct `Order` (it transitions existing rows) |
| Application | `Application/Common/CurrencyConverter.cs` | **new** |
| Application | `Application/Merchant/CurrencyChangeDtos.cs` | **new** |
| Application | `Application/Merchant/MerchantCurrencyService.cs` | **new** — preview + apply |
| Application | `Application/Merchant/MerchantShopService.cs` | PATCH guard + `MiniAppUrl` |
| Application | `Application/Orders/OrderDtos.cs`, `Orders/OrderService.cs` | `+ Currency` in DTO/mapping |
| Application | `Application/Storefront/StorefrontService.cs` | set `Order.Currency`; map `Currency`; `+ ShortId`/`MiniAppUrl` (ADR-0003) |
| API | `Api/Endpoints/MerchantShopEndpoints.cs` | `+ 2` endpoints |
| API | `Api/Infrastructure/ExceptionHandlingMiddleware.cs` | `StatusFor` arms |
| Contract | `contracts/openapi.json` | regenerated by backend (never hand-edited) |
| Frontend | `frontend/src/types/api.d.ts` | regenerated (`pnpm gen:api`) |
| Frontend | `frontend/src/features/merchant/MerchantSettingsPage.tsx` | currency field invokes preview → confirm → apply; never `PATCH` with a changed currency |
| Frontend | `frontend/src/shared/lib/format.ts` | decimals per currency (`0` for `IRR`/`IRT`, `2` for `USD`/`EUR`) |
| Frontend | `frontend/src/features/storefront/*`, `merchant/*` | render each order with `order.currency`, not the shop's current currency |

**Breaking-change review**

- `Orders.Currency NOT NULL` is additive; the backfill keeps existing rows valid. Deployment order: migration → new API. No downtime lock beyond the `UPDATE`; the table is small (single-tenant shops), and the `UPDATE … FROM` is one statement.
- Order DTO shape grows by one field (`Currency`) — additive for JSON consumers; TypeScript types regenerate.
- `ProductDto`, `StorefrontProductSummaryDto`, `StorefrontProductDetailDto` grow by `ShortId` (ADR-0003) — additive.
- `PATCH /merchant/shop` tightens one previously-allowed behaviour (currency change). Any client that did it must move to the new endpoint — that is the point of the change; the error code is self-documenting.
- Outbox payloads are untouched; a pending notification still carries the amount it was created with.

---

## 4. Alternatives considered and rejected

| # | Alternative | Why rejected |
|---|---|---|
| A1 | Keep one global currency and forbid changes | Does not meet the product need (shops legitimately switch IRT→USD); removes a shipped feature |
| A2 | Store currency only on `TenantMember`/`ShopSetting` as history | Not a snapshot at write time; any read still needs a join and a time-travel query. A column on the row is O(1) and immutable |
| A3 | Put `Currency` on `OrderItem` instead of `Order` | Redundant — items of one order are always in the order's currency. Doubles the migration surface for no invariant |
| A4 | Live FX service (e.g. a rate API) | Network dependency inside a destructive transaction; non-deterministic preview; out of scope. Manual `exchangeRate` is auditable and off-line |
| A5 | Store an exchange-rate history table for reporting | No reporting requirement in v0.2.1. Recorded as debt TD-3 rather than built speculatively |
| A6 | Recompute historical orders on currency change | Destroys the financial record — the exact defect being fixed |
| A7 | Do the conversion in raw SQL only (single `UPDATE … SET Price = ROUND(...)`) | Fast, but preview and apply would then be two implementations of the arithmetic and would drift on `roundingStep`/overflow. Rejected: one C# function, two callers |
| A8 | Round to 2 dp for every currency (drop the 0-dp rule) | Produces `123.00 IRT` noise and breaks the "IRT/IRR are integral" expectation the frontend already renders |
| A9 | Banker's rounding (`ToEven`) | Frozen decision: `AwayFromZero`. Deterministic and matches Iranian retail convention for cash rounding |
| A10 | `409` + `Idempotency-Key` for apply | More machinery (key store) than the risk warrants; `fromCurrency` precondition gives the same double-submit protection with a `400` that fits the frozen status envelope |

---

## 5. Verification plan (what `qasec` must run)

**Unit (`backend/tests/TelegramCrm.UnitTests/Currency/CurrencyConverterTests.cs`)**
1. `IRR→IRT @0.1`, `IRT→IRR @10` round-trip for a table of integers.
2. `MidpointRounding.AwayFromZero`: `2.345 → 2.35` (and prove `ToEven` would yield `2.34`).
3. Default steps: `IRR`/`IRT` → `1`; `USD`/`EUR` → `0.01`.
4. Custom step `1000` on IRR; `0.05` on USD; invalid scales rejected.
5. Pair/mode matrix: every illegal cell throws the mapped code.

**Integration — real PostgreSQL 16 (`backend/tests/TelegramCrm.IntegrationTests/Api/V021CurrencyTests.cs`)**

| # | Scenario | Expected |
|---|---|---|
| C-01 | `PATCH /merchant/shop { currency: "USD" }` on an `IRT` shop | `400 currency_change_requires_conversion_endpoint`; shop currency **unchanged** |
| C-02 | `PATCH /merchant/shop { currency: <current> }` | `200`; `updatedAt` unchanged |
| C-03 | `PATCH /merchant/shop { name, currency: <other> }` | `400`; name **not** applied |
| C-04 | Preview `IRT→USD` then apply with the previewed `fromCurrency` | identical `effectiveExchangeRate`, `roundingStep`, `roundedItems`, totals; `appliedAt` set |
| C-05 | Apply twice with the same body | second call `400 currency_change_stale_preview`; prices converted **once** |
| C-06 | Apply with `fromCurrency` ≠ current | `400 currency_change_stale_preview`, `currentCurrency` echoed |
| C-07 | `AutoFixedRatio` `IRR→IRT` on 10 products | every price is `old/10` rounded to `1`; `roundedItems` matches the reported count |
| C-08 | `CustomExchangeRate` `IRR→IRT` | `400 mode_not_supported_for_currency_pair` |
| C-09 | `KeepRawNumbers` without ack / with ack | `400 acknowledge_no_conversion_required` / `200` with `roundedItems = 0` and unchanged prices |
| C-10 | 30 products, 5 of which round | `samples.Length == 5`, deterministic order; changing input order does not change samples |
| C-11 | Merchant places order before a currency change, then changes currency | order detail still returns the **old** `currency` and old amounts; `GET /storefront/{slug}/products` shows the new scale |
| C-12 | Open orders (`Pending`, `Confirmed`) exist during change | change succeeds (`200`) — open orders do not block |
| C-13 | `MerchantStaff` token calls preview/apply | `403 forbidden_role` |
| C-14 | Conversion of an inactive product | converted (covered by `productCount`) |
| C-15 | `conversion_overflow` (price near `numeric(18,2)` max with rate `10`) | `400`, catalogue untouched |
| C-16 | Migration backfill on a seeded pre-migration DB: tenant `USD`, tenant `IRR`, tenant with empty currency | all `Orders.Currency` populated (`USD`, `IRR`, `IRT`) |
| C-17 | Tenant A calls preview while tenant B has products | only A's products counted (`productCount`), no B rows touched |

**Critical path for regression:** place order → change currency → read order (old unit) → read catalogue (new unit) → next order uses the new unit.

---

## 6. Consequences

**Positive**
- Historical amounts become interpretable forever; a currency change can no longer corrupt the books.
- Preview/apply share one arithmetic implementation, so the confirmation the merchant sees is the write that happens.
- Deterministic error codes make the frontend flow and the QA matrix mechanical.

**Negative / accepted costs**
- One extra column and a backfill migration.
- `Orders` rows created before the migration are labelled from the *current* tenant currency, which is the best available approximation (documented; no better source exists).
- The apply path is O(number of products + shipping methods) row updates in one transaction — acceptable for the shop sizes in scope (hundreds, not millions). Revisit only if a real shop exceeds ~10k products.

**Technical debt recorded (not silently skipped)**

| Id | Debt | Revisit |
|---|---|---|
| TD-1 | `ShopSetting.Value` JSON money fields are not converted | v0.3 — only if typed money settings are introduced |
| TD-2 | No `CurrencyChangeAudit` row (who/when/from/to/rate/roundedItems) | v0.3 — cheap to add (one table), valuable for disputes |
| TD-3 | No exchange-rate history; the applied rate is not stored | v0.3 — pair with TD-2 |
| TD-4 | Conversion is not resumable; a >10k-product shop holds one long transaction | only on evidence |

## 7. Open questions

| Id | Question | Owner | Default if unanswered |
|---|---|---|---|
| Q-C1 | Should `MerchantStaff` be allowed to *preview* (read-only) while apply is owner-only? | owner | No — both are owner-only (§3.9 D8). Splitting them later is a policy-only change |
| Q-C2 | Is a per-tenant rate override expected (e.g. shop-specific USD rate)? | owner | No — one explicit `exchangeRate` per request |
