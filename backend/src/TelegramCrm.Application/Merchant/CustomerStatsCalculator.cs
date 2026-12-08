using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Pure aggregation of a customer's purchase statistics (W3, ADR-0008 §3). The only rate the system owns is
/// IRR ⇄ IRT (fixed 10:1 via <see cref="CurrencyConverter"/>); every other mismatch is excluded from the total
/// and counted instead, because a mixed-currency sum labelled with the shop unit would be wrong by design.
/// </summary>
public static class CustomerStatsCalculator
{
    /// <summary>One <c>(CustomerId, Currency)</c> group of non-cancelled orders as returned by the database.</summary>
    public readonly record struct CurrencyGroup(
        string Currency,
        int OrderCount,
        decimal TotalAmount,
        DateTimeOffset? LastOrderAt);

    /// <summary>
    /// Folds the per-currency groups of one customer into a single stats row. <c>OrderCount</c> and
    /// <c>LastOrderAt</c> always cover every non-cancelled order; <c>TotalSpent</c> only the convertible ones.
    /// </summary>
    public static CustomerStatsDto Aggregate(string shopCurrency, IEnumerable<CurrencyGroup> groups)
    {
        var orderCount = 0;
        var totalSpent = 0m;
        var unconvertedOrderCount = 0;
        DateTimeOffset? lastOrderAt = null;

        foreach (var group in groups)
        {
            orderCount += group.OrderCount;

            if (group.LastOrderAt is { } groupLastOrderAt &&
                (lastOrderAt is null || groupLastOrderAt > lastOrderAt.Value))
            {
                lastOrderAt = groupLastOrderAt;
            }

            if (!TryNormalizeToShopCurrency(group.TotalAmount, group.Currency, shopCurrency, out var normalized))
            {
                unconvertedOrderCount += group.OrderCount;
                continue;
            }

            totalSpent = SaturatingAdd(totalSpent, normalized);
        }

        return new CustomerStatsDto(orderCount, totalSpent, shopCurrency, lastOrderAt, unconvertedOrderCount);
    }

    /// <summary>
    /// Normalises one order total to the shop currency. Identical currencies pass through untouched; IRR ⇄ IRT uses
    /// the fixed 10:1 ratio with whole-unit <see cref="MidpointRounding.AwayFromZero"/> rounding. Any other pair
    /// returns <c>false</c> (the caller counts the order as unconverted instead of inventing a rate).
    /// </summary>
    public static bool TryNormalizeToShopCurrency(
        decimal amount,
        string fromCurrency,
        string shopCurrency,
        out decimal normalized)
    {
        if (string.Equals(fromCurrency, shopCurrency, StringComparison.Ordinal))
        {
            normalized = amount;
            return true;
        }

        if (IsIranianPair(fromCurrency, shopCurrency))
        {
            // IRR → IRT multiplies by 0.1, IRT → IRR by 10; both round to whole units, the only rate the
            // system owns (ADR-0002 §3.3).
            var rate = string.Equals(fromCurrency, "IRR", StringComparison.Ordinal)
                ? CurrencyConverter.IrrToIrtRate
                : CurrencyConverter.IrtToIrrRate;
            normalized = CurrencyConverter.Convert(amount, rate, CurrencyConverter.ResolveRoundingStep(shopCurrency, null));
            return true;
        }

        normalized = 0m;
        return false;
    }

    /// <summary>
    /// Adds two money values without ever throwing: the result saturates at <see cref="CurrencyConverter.MaxAmount"/>,
    /// the largest value <c>numeric(18,2)</c> can hold, so a pathological history returns a clamped total instead of
    /// a 500 (the <c>conversion_overflow</c> guard).
    /// </summary>
    private static decimal SaturatingAdd(decimal total, decimal value) =>
        value > CurrencyConverter.MaxAmount - total
            ? CurrencyConverter.MaxAmount
            : total + value;

    private static bool IsIranianPair(string from, string to) =>
        (string.Equals(from, "IRR", StringComparison.Ordinal) && string.Equals(to, "IRT", StringComparison.Ordinal)) ||
        (string.Equals(from, "IRT", StringComparison.Ordinal) && string.Equals(to, "IRR", StringComparison.Ordinal));
}
