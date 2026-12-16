namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Request body of <c>POST /merchant/shop/currency-change-preview</c> (ADR-0002 §3.6). Read-only:
/// nothing is written, so this is safe to call while the merchant is still deciding.
/// </summary>
public sealed record CurrencyChangePreviewRequest(
    string TargetCurrency,
    string Mode,
    decimal? ExchangeRate = null,
    decimal? RoundingStep = null,
    bool? AcknowledgeNoConversion = null);

/// <summary>
/// Request body of <c>POST /merchant/shop/change-currency</c> (ADR-0002 §3.7).
/// <see cref="FromCurrency"/> is the currency the caller previewed: it is a precondition, so a
/// replayed or double-submitted request can never convert the catalogue twice.
/// </summary>
public sealed record CurrencyChangeRequest(
    string FromCurrency,
    string TargetCurrency,
    string Mode,
    decimal? ExchangeRate = null,
    decimal? RoundingStep = null,
    bool? AcknowledgeNoConversion = null);

/// <summary>One money amount whose persisted value changed.</summary>
public sealed record CurrencyChangeSampleDto(
    string ItemType,
    Guid ItemId,
    string Name,
    string AmountKind,
    decimal OldAmount,
    decimal NewAmount);

/// <summary>Before/after aggregate for one entity family.</summary>
public sealed record CurrencyAmountTotalsDto(
    int ItemCount,
    decimal BeforeTotal,
    decimal AfterTotal);

/// <summary>What a currency change would do. Identical arithmetic to the apply call.</summary>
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
    bool RequiresAcknowledgeNoConversion,
    // v0.7.0 PR-1 residual L2: the same integer the apply result reports (§2.3) — how many variant rows
    // this plan would rewrite (0 for a variant-less shop or an identity plan, exact for a mixed batch),
    // so a merchant can confirm the real blast radius before committing. Trailing optional keeps every
    // existing construction source-compatible.
    int AffectedVariantCount = 0);

/// <summary>What a currency change did.</summary>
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
    DateTimeOffset AppliedAt,
    // v0.7.0 PR-1 corrective F2 (§2.4): how many variant rows this conversion actually rewrote
    // (0 when the shop has no variants, or when an identity plan wrote nothing). Trailing optional
    // keeps every existing construction source-compatible.
    int AffectedVariantCount = 0);
