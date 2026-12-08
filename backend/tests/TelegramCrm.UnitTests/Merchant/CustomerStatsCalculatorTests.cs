using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// W3 (ADR-0008 §3): totals are normalised to the shop currency with the only rate the system owns (IRR ⇄ IRT,
/// fixed 10:1, whole units away from zero). Every pair it cannot convert is excluded from the total and counted.
/// </summary>
public sealed class CustomerStatsCalculatorTests
{
    private static readonly DateTimeOffset _day1 = new(2026, 12, 1, 10, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset _day3 = new(2026, 12, 3, 10, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Aggregate_WithoutGroups_ReturnsTheEmptyShape()
    {
        var stats = CustomerStatsCalculator.Aggregate("IRR", []);

        Assert.Equal(0, stats.OrderCount);
        Assert.Equal(0m, stats.TotalSpent);
        Assert.Equal("IRR", stats.Currency);
        Assert.Null(stats.LastOrderAt);
        Assert.Equal(0, stats.UnconvertedOrderCount);
    }

    [Fact]
    public void Aggregate_SameCurrency_PassesTotalsThrough()
    {
        var stats = CustomerStatsCalculator.Aggregate(
            "IRR",
            [
                new CustomerStatsCalculator.CurrencyGroup("IRR", 2, 500_000m, _day3),
            ]);

        Assert.Equal(2, stats.OrderCount);
        Assert.Equal(500_000m, stats.TotalSpent);
        Assert.Equal(_day3, stats.LastOrderAt);
        Assert.Equal(0, stats.UnconvertedOrderCount);
    }

    [Fact]
    public void Aggregate_IrrShop_ConvertsIrtOrdersAtTheFixedTenToOneRatio()
    {
        // 20,000 IRT === 200,000 IRR; 1,235 IRR becomes 124 IRT (midpoint, away from zero) but here the shop is IRR.
        var stats = CustomerStatsCalculator.Aggregate(
            "IRR",
            [
                new CustomerStatsCalculator.CurrencyGroup("IRR", 1, 500_000m, _day1),
                new CustomerStatsCalculator.CurrencyGroup("IRT", 1, 20_000m, _day3),
            ]);

        Assert.Equal(2, stats.OrderCount);
        Assert.Equal(700_000m, stats.TotalSpent);
        Assert.Equal("IRR", stats.Currency);
        Assert.Equal(_day3, stats.LastOrderAt);
        Assert.Equal(0, stats.UnconvertedOrderCount);
    }

    [Fact]
    public void Aggregate_IrtShop_ConvertsIrrOrdersAtTheFixedTenToOneRatio_WithWholeUnits()
    {
        // 1,235 IRR → 123.5 IRT → 124 IRT (AwayFromZero); 500,000 IRR → 50,000 IRT.
        var stats = CustomerStatsCalculator.Aggregate(
            "IRT",
            [
                new CustomerStatsCalculator.CurrencyGroup("IRR", 1, 1_235m, _day1),
                new CustomerStatsCalculator.CurrencyGroup("IRR", 1, 500_000m, _day3),
            ]);

        Assert.Equal(2, stats.OrderCount);
        Assert.Equal(50_124m, stats.TotalSpent);
        Assert.Equal("IRT", stats.Currency);
        Assert.Equal(_day3, stats.LastOrderAt);
        Assert.Equal(0, stats.UnconvertedOrderCount);
    }

    [Fact]
    public void Aggregate_ExcludesUnconvertibleCurrencies_ButStillCountsThem()
    {
        var stats = CustomerStatsCalculator.Aggregate(
            "IRR",
            [
                new CustomerStatsCalculator.CurrencyGroup("IRR", 1, 400_000m, _day1),
                new CustomerStatsCalculator.CurrencyGroup("USD", 2, 150m, _day3),
                new CustomerStatsCalculator.CurrencyGroup("EUR", 1, 90m, null),
            ]);

        Assert.Equal(4, stats.OrderCount); // every non-cancelled order is counted
        Assert.Equal(400_000m, stats.TotalSpent); // only the convertible one
        Assert.Equal(_day3, stats.LastOrderAt); // the USD order is the newest and still sets the date
        Assert.Equal(3, stats.UnconvertedOrderCount);
    }

    [Fact]
    public void Aggregate_SaturatesInsteadOfOverflowing_WhenTheHistoryIsPathological()
    {
        var stats = CustomerStatsCalculator.Aggregate(
            "IRR",
            [
                new CustomerStatsCalculator.CurrencyGroup("IRT", 1, CurrencyConverter.MaxAmount, _day1),
                new CustomerStatsCalculator.CurrencyGroup("IRT", 1, CurrencyConverter.MaxAmount, _day3),
            ]);

        Assert.Equal(2, stats.OrderCount);
        Assert.Equal(CurrencyConverter.MaxAmount, stats.TotalSpent);
        Assert.Equal(0, stats.UnconvertedOrderCount);
    }

    [Theory]
    [InlineData("IRR", "IRR", 250_000, true, 250_000)]
    [InlineData("IRR", "IRT", 1_235, true, 124)]
    [InlineData("IRT", "IRR", 1_234, true, 12_340)]
    [InlineData("USD", "EUR", 100, false, 0)]
    [InlineData("USD", "IRR", 100, false, 0)]
    [InlineData("IRT", "USD", 100, false, 0)]
    public void TryNormalizeToShopCurrency_OnlyConvertsWhatItOwns(
        string fromCurrency,
        string shopCurrency,
        decimal amount,
        bool expectedConverted,
        decimal expectedAmount)
    {
        var converted = CustomerStatsCalculator.TryNormalizeToShopCurrency(
            amount,
            fromCurrency,
            shopCurrency,
            out var normalized);

        Assert.Equal(expectedConverted, converted);
        Assert.Equal(expectedAmount, normalized);
    }
}
