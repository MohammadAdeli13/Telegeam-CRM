using TelegramCrm.Application.Common;

namespace TelegramCrm.UnitTests.Common;

/// <summary>
/// W6-6 — Persian and Arabic-Indic digits are normalised to ASCII before the orders search compares an order
/// number, so «۱۰۰۳», «١٠٠٣» and «1003» are the same query.
/// </summary>
public sealed class DigitNormalizerTests
{
    [Theory]
    [InlineData("۱۰۰۳", "1003")]
    [InlineData("١٠٠٣", "1003")]
    [InlineData("#۱۰۰۳", "#1003")]
    [InlineData("۱۰۰۳ mixed ۱۲", "1003 mixed 12")]
    [InlineData("1010", "1010")]
    [InlineData("زهرا", "زهرا")]
    [InlineData("+۹۸۹۱۲۱۱۱۰۰۰۱", "+989121110001")]
    public void ToAsciiDigits_MapsOnlyTheDigitBlocks(string input, string expected) =>
        Assert.Equal(expected, DigitNormalizer.ToAsciiDigits(input));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void ToAsciiDigits_WithNoText_ReturnsEmpty(string? input) =>
        Assert.Equal(string.Empty, DigitNormalizer.ToAsciiDigits(input));
}
