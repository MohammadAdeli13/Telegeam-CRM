using TelegramCrm.Application.Common;

namespace TelegramCrm.UnitTests.Common;

/// <summary>
/// v0.5.0 item 2D — one canonical buyer-phone form. Every spelling a Mini App keyboard can produce collapses to
/// <c>+989xxxxxxxxx</c>; everything that is not an Iranian mobile collapses to <c>null</c> (never to a guess).
/// </summary>
public sealed class PhoneNumberTests
{
    private const string _canonical = "+989121234567";

    [Theory]
    [InlineData("09121234567")] // national trunk prefix
    [InlineData("9121234567")] // bare national number
    [InlineData("989121234567")] // country code without '+'
    [InlineData("+989121234567")] // already canonical
    [InlineData("00989121234567")] // international access prefix
    [InlineData("  0912 123 4567  ")] // surrounding whitespace
    [InlineData("0912 123 4567")]
    [InlineData("0912-123-4567")]
    [InlineData("0912.123.4567")]
    [InlineData("(0912) 123-4567")]
    [InlineData("+98 912 123 4567")]
    [InlineData("0912\u00A0123\u00A04567")] // non-breaking space from a Persian keyboard
    [InlineData("0912\u200C123\u200C4567")] // zero-width non-joiner
    [InlineData("۰۹۱۲۱۲۳۴۵۶۷")] // Persian digits
    [InlineData("٠٩١٢١٢٣٤٥٦٧")] // Arabic-Indic digits
    public void Normalize_CollapsesEveryAcceptedSpelling_ToTheCanonicalForm(string raw) =>
        Assert.Equal(_canonical, PhoneNumber.Normalize(raw));

    [Theory]
    [InlineData("۰۹۱۲۱۲۳۴۵۶۷")]
    [InlineData("0912 123 4567")]
    [InlineData("9121234567")]
    public void IsValid_AgreesWithNormalize_OnTheAcceptedShapes(string raw) => Assert.True(PhoneNumber.IsValid(raw));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\u200C")]
    public void Normalize_ReturnsNullForAbsentInput(string? raw)
    {
        Assert.Null(PhoneNumber.Normalize(raw));
        Assert.False(PhoneNumber.IsValid(raw));
    }

    [Theory]
    [InlineData("0912123")] // too short
    [InlineData("0912123456789012")] // too long
    [InlineData("08121234567")] // not a mobile operator prefix
    [InlineData("02112345678")] // Tehran landline
    [InlineData("912123456")] // nine digits
    [InlineData("091212345678")] // twelve digits without a country code
    [InlineData("+14155550100")] // foreign mobile: the shop ships to Iran only
    [InlineData("+971501234567")] // foreign mobile
    [InlineData("0912abc4567")] // letters are a typo, never ignored
    [InlineData("۰۹۱۲ test")] // mixed digits and letters
    [InlineData("--")] // separators only
    public void Normalize_RejectsAnythingThatIsNotAnIranianMobile(string raw)
    {
        Assert.Null(PhoneNumber.Normalize(raw));
        Assert.False(PhoneNumber.IsValid(raw));
    }

    [Fact]
    public void CanonicalForm_HasTheDocumentedShape()
    {
        var normalized = PhoneNumber.Normalize("09121234567");

        Assert.NotNull(normalized);
        Assert.Equal(PhoneNumber.CanonicalLength, normalized!.Length);
        Assert.StartsWith(PhoneNumber.IranDialCode, normalized, StringComparison.Ordinal);
        Assert.Equal("+98" + "9121234567", normalized);
    }

    [Fact]
    public void Normalize_IsIdempotent()
    {
        var once = PhoneNumber.Normalize(_canonical);

        Assert.Equal(_canonical, once);
        Assert.Equal(once, PhoneNumber.Normalize(once));
    }
}
