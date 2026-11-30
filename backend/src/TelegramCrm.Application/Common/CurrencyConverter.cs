using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Common;

/// <summary>
/// The fully validated arithmetic for one currency change: which pair, which mode, the effective
/// rate and the resolved rounding step. Produced once and used by both the preview and the apply
/// path so the numbers the merchant confirms are exactly the numbers that get written
/// (ADR-0002 §3.10).
/// </summary>
public sealed record CurrencyConversionPlan(
    string FromCurrency,
    string ToCurrency,
    CurrencyConversionMode Mode,
    decimal ExchangeRate,
    decimal RoundingStep,
    bool IsIdentity);

/// <summary>
/// Pure currency arithmetic (ADR-0002 §3.2–§3.4): no I/O, no clock, no ambient culture. Every
/// method is deterministic and safe to call from preview and apply alike.
/// </summary>
public static class CurrencyConverter
{
    /// <summary>Largest amount that still fits <c>numeric(18,2)</c> (16 integer digits).</summary>
    public const decimal MaxAmount = 9_999_999_999_999_999.99m;

    /// <summary>The fixed <c>IRR</c> ⇄ <c>IRT</c> ratio expressed as 1 IRR = 0.1 IRT.</summary>
    public const decimal IrrToIrtRate = 0.1m;

    /// <summary>The fixed <c>IRR</c> ⇄ <c>IRT</c> ratio expressed as 1 IRT = 10 IRR.</summary>
    public const decimal IrtToIrrRate = 10m;

    private const decimal _maxExchangeRate = 1_000_000m;
    private const decimal _maxRoundingStep = 1_000_000m;
    private const int _maxExchangeRateScale = 6;

    /// <summary>Default rounding step: whole units for IRR/IRT, cents for USD/EUR.</summary>
    public static decimal ResolveRoundingStep(string toCurrency, decimal? roundingStep)
    {
        if (roundingStep is > 0m)
        {
            return roundingStep.Value;
        }

        return IsIntegralCurrency(toCurrency) ? 1m : 0.01m;
    }

    /// <summary><c>rounded = Round(amount × rate / step, 0, AwayFromZero) × step</c>.</summary>
    public static decimal Convert(decimal amount, decimal exchangeRate, decimal roundingStep)
    {
        var target = amount * exchangeRate;
        if (roundingStep <= 0m)
        {
            return target;
        }

        return decimal.Round(target / roundingStep, 0, MidpointRounding.AwayFromZero) * roundingStep;
    }

    /// <summary>True for the only legal mode/pair combinations of ADR-0002 §3.3.</summary>
    public static bool IsSupportedPair(string from, string to, CurrencyConversionMode mode) =>
        mode switch
        {
            CurrencyConversionMode.AutoFixedRatio => IsIranianPair(from, to),
            CurrencyConversionMode.CustomExchangeRate => IsCustomRatePair(from, to),
            CurrencyConversionMode.KeepRawNumbers => true,
            _ => false,
        };

    /// <summary>Resolves the effective multiplier: 1 unit of source = rate units of target.</summary>
    public static decimal ResolveRate(
        string from,
        string to,
        CurrencyConversionMode mode,
        decimal? exchangeRate) =>
        mode switch
        {
            CurrencyConversionMode.AutoFixedRatio => from == "IRR" ? IrrToIrtRate : IrtToIrrRate,
            CurrencyConversionMode.CustomExchangeRate => exchangeRate
                ?? throw new DomainException(
                    "exchange_rate_required",
                    "An exchangeRate is required for the CustomExchangeRate mode."),
            CurrencyConversionMode.KeepRawNumbers => 1m,
            _ => 1m,
        };

    /// <summary>
    /// Validates the whole request and returns the arithmetic plan. Every rejection is a
    /// deterministic <c>400</c> code from ADR-0002 §3.9.
    /// </summary>
    public static CurrencyConversionPlan CreatePlan(
        string? fromCurrency,
        string? toCurrency,
        string? mode,
        decimal? exchangeRate,
        decimal? roundingStep)
    {
        var from = Normalize(fromCurrency);
        var to = Normalize(toCurrency);

        if (!ShopCurrencies.IsSupported(from) || !ShopCurrencies.IsSupported(to))
        {
            throw new DomainException(
                "unsupported_currency",
                "Currency must be one of: IRT, IRR, USD, EUR.");
        }

        if (string.Equals(from, to, StringComparison.Ordinal))
        {
            throw new DomainException(
                "currency_unchanged",
                "The target currency is already the shop's currency.");
        }

        if (mode is not ("AutoFixedRatio" or "CustomExchangeRate" or "KeepRawNumbers"))
        {
            throw new DomainException(
                "invalid_conversion_mode",
                "Mode must be one of: AutoFixedRatio, CustomExchangeRate, KeepRawNumbers.");
        }

        var parsedMode = Enum.Parse<CurrencyConversionMode>(mode, ignoreCase: false);

        if (!IsSupportedPair(from, to, parsedMode))
        {
            throw new DomainException(
                "mode_not_supported_for_currency_pair",
                $"The {parsedMode} mode does not support the {from} -> {to} pair.");
        }

        if (parsedMode == CurrencyConversionMode.KeepRawNumbers)
        {
            if (exchangeRate.HasValue)
            {
                throw new DomainException(
                    "exchange_rate_not_allowed",
                    "exchangeRate is not allowed with the KeepRawNumbers mode.");
            }

            if (roundingStep.HasValue)
            {
                throw new DomainException(
                    "invalid_rounding_step",
                    "roundingStep is not allowed with the KeepRawNumbers mode.");
            }

            return new CurrencyConversionPlan(from, to, parsedMode, 1m, 0m, IsIdentity: true);
        }

        if (parsedMode == CurrencyConversionMode.AutoFixedRatio)
        {
            if (exchangeRate.HasValue)
            {
                throw new DomainException(
                    "exchange_rate_not_allowed",
                    "exchangeRate is not allowed with the AutoFixedRatio mode.");
            }

            var fixedStep = ValidateRoundingStep(to, roundingStep);
            var fixedRate = from == "IRR" ? IrrToIrtRate : IrtToIrrRate;
            return new CurrencyConversionPlan(from, to, parsedMode, fixedRate, fixedStep, IsIdentity: false);
        }

        // CustomExchangeRate.
        if (!exchangeRate.HasValue)
        {
            throw new DomainException(
                "exchange_rate_required",
                "An exchangeRate is required for the CustomExchangeRate mode.");
        }

        var rate = exchangeRate.Value;
        if (rate <= 0m || rate > _maxExchangeRate || GetScale(rate) > _maxExchangeRateScale)
        {
            throw new DomainException(
                "invalid_exchange_rate",
                "exchangeRate must be greater than 0, at most 1000000, and have at most 6 decimal places.");
        }

        var step = ValidateRoundingStep(to, roundingStep);
        return new CurrencyConversionPlan(from, to, parsedMode, rate, step, IsIdentity: false);
    }

    /// <summary>True when <paramref name="amount"/> is outside what <c>numeric(18,2)</c> can store.</summary>
    public static bool IsOutOfRange(decimal amount) => amount < 0m || amount > MaxAmount;

    /// <summary>Number of decimal places in <paramref name="value"/>.</summary>
    public static int GetScale(decimal value) => (decimal.GetBits(value)[3] >> 16) & 0xFF;

    private static decimal ValidateRoundingStep(string toCurrency, decimal? roundingStep)
    {
        if (!roundingStep.HasValue || roundingStep.Value == 0m)
        {
            return ResolveRoundingStep(toCurrency, roundingStep);
        }

        var step = roundingStep.Value;
        if (step < 0m || step > _maxRoundingStep)
        {
            throw new DomainException(
                "invalid_rounding_step",
                "roundingStep must be between 0 and 1000000.");
        }

        var maxScale = IsIntegralCurrency(toCurrency) ? 0 : 2;
        if (GetScale(step) > maxScale)
        {
            throw new DomainException(
                "invalid_rounding_step",
                IsIntegralCurrency(toCurrency)
                    ? $"roundingStep must be a whole number for {toCurrency}."
                    : $"roundingStep must have at most 2 decimal places for {toCurrency}.");
        }

        return step;
    }

    private static bool IsIntegralCurrency(string currency) =>
        string.Equals(currency, "IRR", StringComparison.Ordinal) ||
        string.Equals(currency, "IRT", StringComparison.Ordinal);

    private static bool IsIranianPair(string from, string to) =>
        (from == "IRR" && to == "IRT") || (from == "IRT" && to == "IRR");

    private static bool IsCustomRatePair(string from, string to) =>
        !IsIranianPair(from, to) &&
        (IsForeignCurrency(from) || IsForeignCurrency(to));

    private static bool IsForeignCurrency(string currency) =>
        string.Equals(currency, "USD", StringComparison.Ordinal) ||
        string.Equals(currency, "EUR", StringComparison.Ordinal);

    private static string Normalize(string? value) => value?.Trim() ?? string.Empty;
}
