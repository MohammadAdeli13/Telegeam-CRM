using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// v0.4.0 lane B2 — caption parsing and duplicate-title normalisation (contract §4.3).
/// </summary>
public sealed class ChannelCaptionParserTests
{
    [Fact]
    public void Parse_ExtractsTitlePriceAndDescription_FromPersianCaption()
    {
        var parsed = ChannelCaptionParser.Parse("قهوه اسپرسو\n۱٬۲۰۰٬۰۰۰ تومان\nدانه تازه رست، بسته ۲۵۰ گرمی");

        Assert.Equal("قهوه اسپرسو", parsed.Title);
        Assert.Equal(1_200_000m, parsed.Price);
        Assert.Equal("دانه تازه رست، بسته ۲۵۰ گرمی", parsed.Description);
    }

    [Theory]
    [InlineData("۴۵۰,۰۰۰ تومان", 450_000)]
    [InlineData("1200000 ریال", 1_200_000)]
    [InlineData("۲.۵۰۰.۰۰۰", 2_500_000)]
    [InlineData("199.99", 199.99)]
    public void Parse_HandlesSeparatorsAndDigits(string priceLine, decimal expected)
    {
        var parsed = ChannelCaptionParser.Parse("محصول\n" + priceLine);

        Assert.Equal(expected, parsed.Price);
    }

    [Fact]
    public void Parse_EmptyCaption_ReturnsNullTitle()
    {
        var parsed = ChannelCaptionParser.Parse("   \n\n  ");

        Assert.Null(parsed.Title);
        Assert.Null(parsed.Price);
        Assert.Null(parsed.Description);
    }

    [Fact]
    public void Parse_WithoutPrice_KeepsWholeBodyAsDescription()
    {
        var parsed = ChannelCaptionParser.Parse("کتاب صوتی\nنسخه کامل");

        Assert.Equal("کتاب صوتی", parsed.Title);
        Assert.Null(parsed.Price);
        Assert.Equal("نسخه کامل", parsed.Description);
    }

    [Fact]
    public void Parse_TruncatesTitleToTwoHundredCharacters()
    {
        var parsed = ChannelCaptionParser.Parse(new string('م', 260));

        Assert.NotNull(parsed.Title);
        Assert.Equal(200, parsed.Title!.Length);
        Assert.True(parsed.Description is null || parsed.Description.Length <= 4000);
    }

    [Fact]
    public void NormalizeTitle_FoldsDigitsZeroWidthAndCase()
    {
        var left = ChannelDraftFinalizer.NormalizeTitle("  محصول\u200cآزمایشی ۱۲۳  ");
        var right = ChannelDraftFinalizer.NormalizeTitle("محصول آزمایشی 123");

        Assert.Equal("محصول آزمایشی 123", left);
        Assert.Equal(left, right);
    }

    [Fact]
    public void NormalizeTitle_EmptyForWhitespace()
    {
        Assert.Equal(string.Empty, ChannelDraftFinalizer.NormalizeTitle(" \u200f\t "));
        Assert.Equal(string.Empty, ChannelDraftFinalizer.NormalizeTitle(null));
    }
}
