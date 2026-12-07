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

    public static string FormatAmount(decimal amount, string currency, bool isPersian)
    {
        var integral = string.Equals(currency, "IRT", StringComparison.OrdinalIgnoreCase)
            || string.Equals(currency, "IRR", StringComparison.OrdinalIgnoreCase);
        var numeric = amount.ToString(integral ? "N0" : "N2", CultureInfo.InvariantCulture);
        return $"{numeric} {Label(currency, isPersian)}";
    }
}
