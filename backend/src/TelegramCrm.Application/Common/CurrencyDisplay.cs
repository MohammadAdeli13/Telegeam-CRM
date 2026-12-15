using System.Globalization;

namespace TelegramCrm.Application.Common;

/// <summary>Telegram display only: never use labels as API values or currency snapshots.</summary>
public static class CurrencyDisplay
{
    public static string Label(string currency, bool isPersian) => (currency.ToUpperInvariant(), isPersian) switch
    {
        ("IRT", true) => "تومان",
        ("IRT", false) => "Toman",
        ("IRR", true) => "ریال",
        ("IRR", false) => "Rial",
        ("USD", true) => "دلار",
        ("USD", false) => "Dollar",
        ("EUR", true) => "یورو",
        ("EUR", false) => "Euro",
        _ => currency,
    };

    /// <summary>
    /// Formats an amount exactly the way the Mini App does (<c>frontend/src/shared/lib/format.ts</c>): invariant
    /// grouping — an ASCII <c>,</c> between groups, an ASCII <c>.</c> before the decimals — and Persian digits
    /// (U+06F0..U+06F9) whenever the message itself is Persian. DMs, low-stock alerts and channel captions all share
    /// this formatter on purpose: one number, one shape, on every surface the merchant and the buyer can see.
    /// </summary>
    public static string FormatAmount(decimal amount, string currency, bool isPersian)
    {
        var integral = string.Equals(currency, "IRT", StringComparison.OrdinalIgnoreCase)
            || string.Equals(currency, "IRR", StringComparison.OrdinalIgnoreCase);
        var numeric = amount.ToString(integral ? "N0" : "N2", CultureInfo.InvariantCulture);
        return $"{(isPersian ? ToPersianDigits(numeric) : numeric)} {Label(currency, isPersian)}";
    }

    /// <summary>Maps ASCII digits to U+06F0..U+06F9; separators, signs and letters are left untouched.</summary>
    private static string ToPersianDigits(string value) =>
        string.Create(value.Length, value, static (span, source) =>
        {
            for (var index = 0; index < source.Length; index++)
            {
                span[index] = source[index] is >= '0' and <= '9'
                    ? (char)('\u06F0' + (source[index] - '0'))
                    : source[index];
            }
        });
}
