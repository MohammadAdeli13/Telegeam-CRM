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
    bool RequiresAcknowledgeNoConversion);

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
    DateTimeOffset AppliedAt);
