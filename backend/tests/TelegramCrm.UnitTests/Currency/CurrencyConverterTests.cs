using System.Globalization;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Currency;

/// <summary>
/// ADR-0002 §3.2–§3.4: rate direction, default steps, AwayFromZero rounding, the mode/pair matrix,
/// and the deterministic 400 codes. These are the worked examples the ADR promises are computed.
/// </summary>
public sealed class CurrencyConverterTests
{
    [Fact]
    public void AutoFixedRatio_WorkedExamples()
    {
        // (from, to, amount, expectedRate, expectedStep, expected)
        (string From, string To, decimal Amount, decimal Rate, decimal Step, decimal Expected)[] cases =
        [
            ("IRR", "IRT", 1234.5m, 0.1m, 1m, 123m),
            ("IRR", "IRT", 1235m, 0.1m, 1m, 124m), // midpoint, away from zero
            ("IRR", "IRT", 999999m, 0.1m, 1m, 100000m),
            ("IRT", "IRR", 1234m, 10m, 1m, 12340m),
        ];

        foreach (var (from, to, amount, rate, step, expected) in cases)
        {
            var plan = CurrencyConverter.CreatePlan(from, to, "AutoFixedRatio", exchangeRate: null, roundingStep: null);

            Assert.Equal(rate, plan.ExchangeRate);
            Assert.Equal(step, plan.RoundingStep);
            Assert.Equal(expected, CurrencyConverter.Convert(amount, plan.ExchangeRate, plan.RoundingStep));
        }
    }

    [Fact]
    public void Convert_RoundsMidpointAwayFromZero_NotToEven()
    {
        var away = CurrencyConverter.Convert(2.345m, 1m, 0.01m);
        var even = decimal.Round(2.345m, 2, MidpointRounding.ToEven);

        Assert.Equal(2.35m, away);
        Assert.Equal(2.34m, even); // proves the choice of rounding mode matters
    }

    [Fact]
    public void Convert_UsdToEur_WorkedExample()
    {
        var plan = CurrencyConverter.CreatePlan("USD", "EUR", "CustomExchangeRate", 0.92m, null);

        Assert.Equal(0.92m, plan.ExchangeRate);
        Assert.Equal(0.01m, plan.RoundingStep);
        Assert.Equal(18.39m, CurrencyConverter.Convert(19.99m, plan.ExchangeRate, plan.RoundingStep));
    }

    [Fact]
    public void Convert_CustomStep_RoundsToStep()
    {
        Assert.Equal(12000m, CurrencyConverter.Convert(12345m, 1m, 1000m));
    }

    [Fact]
    public void ResolveRoundingStep_DefaultsPerCurrency()
    {
        Assert.Equal(1m, CurrencyConverter.ResolveRoundingStep("IRR", null));
        Assert.Equal(1m, CurrencyConverter.ResolveRoundingStep("IRT", 0m));
        Assert.Equal(0.01m, CurrencyConverter.ResolveRoundingStep("USD", null));
        Assert.Equal(0.01m, CurrencyConverter.ResolveRoundingStep("EUR", 0m));
        Assert.Equal(1000m, CurrencyConverter.ResolveRoundingStep("IRR", 1000m));
        Assert.Equal(0.05m, CurrencyConverter.ResolveRoundingStep("USD", 0.05m));
    }

    [Fact]
    public void CreatePlan_IrRToIrt_IsTheOnlyLegalAutoRatioPair()
    {
        Assert.True(CurrencyConverter.IsSupportedPair("IRR", "IRT", CurrencyConversionMode.AutoFixedRatio));
        Assert.True(CurrencyConverter.IsSupportedPair("IRT", "IRR", CurrencyConversionMode.AutoFixedRatio));
        Assert.False(CurrencyConverter.IsSupportedPair("IRR", "USD", CurrencyConversionMode.AutoFixedRatio));
        Assert.False(CurrencyConverter.IsSupportedPair("USD", "EUR", CurrencyConversionMode.AutoFixedRatio));
        Assert.False(CurrencyConverter.IsSupportedPair("IRR", "IRT", CurrencyConversionMode.CustomExchangeRate));
        Assert.True(CurrencyConverter.IsSupportedPair("USD", "EUR", CurrencyConversionMode.CustomExchangeRate));
        Assert.True(CurrencyConverter.IsSupportedPair("IRT", "USD", CurrencyConversionMode.CustomExchangeRate));
        Assert.True(CurrencyConverter.IsSupportedPair("EUR", "IRR", CurrencyConversionMode.CustomExchangeRate));
        Assert.True(CurrencyConverter.IsSupportedPair("USD", "EUR", CurrencyConversionMode.KeepRawNumbers));
    }

    [Fact]
    public void CreatePlan_RejectionsAreDeterministic()
    {
        // (from, to, mode, rate, step, expected code)
        (string From, string To, string Mode, string? Rate, string? Step, string Code)[] cases =
        [
            ("IRT", "IRT", "AutoFixedRatio", null, null, "currency_unchanged"),
            ("IRT", "GBP", "AutoFixedRatio", null, null, "unsupported_currency"),
            ("IRT", "USD", "auto_fixed_ratio", null, null, "invalid_conversion_mode"),
            ("IRT", "EUR", "1", null, null, "invalid_conversion_mode"),
            ("IRR", "USD", "AutoFixedRatio", null, null, "mode_not_supported_for_currency_pair"),
            ("IRR", "IRT", "CustomExchangeRate", "10", null, "mode_not_supported_for_currency_pair"),
            ("IRT", "USD", "CustomExchangeRate", null, null, "exchange_rate_required"),
            ("IRT", "USD", "CustomExchangeRate", "0", null, "invalid_exchange_rate"),
            ("IRT", "USD", "CustomExchangeRate", "-1", null, "invalid_exchange_rate"),
            ("IRT", "USD", "CustomExchangeRate", "1000001", null, "invalid_exchange_rate"),
            ("IRT", "USD", "CustomExchangeRate", "0.0000001", null, "invalid_exchange_rate"),
            ("IRR", "IRT", "AutoFixedRatio", "0.1", null, "exchange_rate_not_allowed"),
            ("IRT", "USD", "KeepRawNumbers", "2", null, "exchange_rate_not_allowed"),
            ("IRT", "USD", "KeepRawNumbers", null, "1", "invalid_rounding_step"),
            ("IRT", "USD", "CustomExchangeRate", "1", "-1", "invalid_rounding_step"),
            ("IRT", "USD", "CustomExchangeRate", "1", "0.005", "invalid_rounding_step"),
            ("IRR", "IRT", "AutoFixedRatio", null, "0.5", "invalid_rounding_step"),
            ("IRR", "IRT", "AutoFixedRatio", null, "1000001", "invalid_rounding_step"),
        ];

        foreach (var (from, to, mode, rate, step, expectedCode) in cases)
        {
            var exception = Assert.Throws<DomainException>(() => CurrencyConverter.CreatePlan(
                from,
                to,
                mode,
                Parse(rate),
                Parse(step)));

            Assert.Equal(expectedCode, exception.Code);
        }
    }

    [Fact]
    public void CreatePlan_KeepRawNumbers_IsIdentity()
    {
        var plan = CurrencyConverter.CreatePlan("IRT", "USD", "KeepRawNumbers", null, null);

        Assert.True(plan.IsIdentity);
        Assert.Equal(1m, plan.ExchangeRate);
        Assert.Equal(0m, plan.RoundingStep);
        Assert.Equal(1250000m, CurrencyConverter.Convert(1250000m, plan.ExchangeRate, plan.RoundingStep));
    }

    [Fact]
    public void IsOutOfRange_GuardsNumeric18_2()
    {
        Assert.False(CurrencyConverter.IsOutOfRange(9_999_999_999_999_999.99m));
        Assert.True(CurrencyConverter.IsOutOfRange(10_000_000_000_000_000m));
        Assert.True(CurrencyConverter.IsOutOfRange(-0.01m));
    }

    private static decimal? Parse(string? value) =>
        value is null ? null : decimal.Parse(value, CultureInfo.InvariantCulture);
}
