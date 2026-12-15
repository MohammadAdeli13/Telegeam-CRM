using TelegramCrm.Application.Common;

namespace TelegramCrm.UnitTests.Common;

/// <summary>
/// ADR-0020 / triage 1.2 — the bot-side money formatter has to match the Mini App: Persian digits
/// (U+06F0..U+06F9) for a Persian reader and the same ASCII grouping / decimal separators as
/// <c>frontend/src/shared/lib/format.ts</c>. The formatter is shared by DMs, low-stock alerts and channel captions,
/// so one case here covers every surface.
/// </summary>
public sealed class CurrencyDisplayTests
{
    [Theory]
    [InlineData(0, "IRT", true, "۰ تومان")]
    [InlineData(50000, "IRT", true, "۵۰,۰۰۰ تومان")]
    [InlineData(1250000, "IRR", true, "۱,۲۵۰,۰۰۰ ریال")]
    [InlineData(-1250, "IRT", true, "-۱,۲۵۰ تومان")]
    [InlineData(1234.5, "USD", true, "۱,۲۳۴.۵۰ دلار")]
    [InlineData(1234567890, "IRR", true, "۱,۲۳۴,۵۶۷,۸۹۰ ریال")]
    public void FormatAmount_InPersian_UsesPersianDigitsWithTheMiniAppSeparators(
        decimal amount,
        string currency,
        bool isPersian,
        string expected) =>
        Assert.Equal(expected, CurrencyDisplay.FormatAmount(amount, currency, isPersian));

    [Theory]
    [InlineData(0, "IRT", "0 Toman")]
    [InlineData(50000, "IRT", "50,000 Toman")]
    [InlineData(1234567890, "IRR", "1,234,567,890 Rial")]
    [InlineData(1234.5, "USD", "1,234.50 Dollar")]
    [InlineData(1234.5, "EUR", "1,234.50 Euro")]
    public void FormatAmount_InEnglish_StaysAscii(decimal amount, string currency, string expected) =>
        Assert.Equal(expected, CurrencyDisplay.FormatAmount(amount, currency, isPersian: false));

    [Fact]
    public void FormatAmount_ChangesOnlyTheDigitsAndTheCurrencyWord_BetweenTheTwoLanguages()
    {
        var persian = CurrencyDisplay.FormatAmount(1250000, "IRR", isPersian: true);
        var english = CurrencyDisplay.FormatAmount(1250000, "IRR", isPersian: false);

        Assert.Equal("۱,۲۵۰,۰۰۰ ریال", persian);
        Assert.Equal("1,250,000 Rial", english);

        // The grouping character is the ASCII comma in both: a full-width «،» would not match the Mini App and
        // would break copy/paste into the buyer's currency field.
        Assert.Contains(",", persian, StringComparison.Ordinal);
        Assert.DoesNotContain("،", persian, StringComparison.Ordinal);
    }
}
