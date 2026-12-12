using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// v0.5.0 item 2A — <see cref="TelegramChannelSetting.Normalize"/> accepts every spelling a client sends for a
/// channel and canonicalises it to <c>@name</c>, so a bare handle (what the Mini App used to post) no longer
/// produces <c>400 channel_invalid</c> before the Bot API is even asked.
/// </summary>
public sealed class TelegramChannelSettingTests
{
    private const string _canonical = "@jarasapp_official";

    [Theory]
    [InlineData("@jarasapp_official")]
    [InlineData("jarasapp_official")]
    [InlineData("   @jarasapp_official   ")]
    [InlineData("https://t.me/jarasapp_official")]
    [InlineData("http://t.me/jarasapp_official")]
    [InlineData("//t.me/jarasapp_official")]
    [InlineData("t.me/jarasapp_official")]
    [InlineData("https://t.me/jarasapp_official/")]
    [InlineData("t.me/jarasapp_official/")]
    [InlineData("https://t.me/@jarasapp_official")]
    [InlineData("t.me/@jarasapp_official")]
    // A pasted share link carries a query or a fragment; neither changes which channel is meant.
    [InlineData("https://t.me/jarasapp_official?start=abc")]
    [InlineData("https://t.me/jarasapp_official/#top")]
    [InlineData("HTTPS://T.ME/JARASAPP_OFFICIAL")]
    public void Normalize_CanonicalisesEveryAcceptedHandleShape_ToTheAtHandle(string raw) =>
        Assert.Equal(_canonical, TelegramChannelSetting.Normalize(raw));

    [Theory]
    [InlineData(" -1001234567890 ")]
    [InlineData("-1001234567890")]
    public void Normalize_PassesANumericChannelIdThrough(string raw) =>
        Assert.Equal("-1001234567890", TelegramChannelSetting.Normalize(raw));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\t\r\n")]
    public void Normalize_ReturnsNullForAnAbsentValue(string? raw) =>
        Assert.Null(TelegramChannelSetting.Normalize(raw));

    [Theory]
    [InlineData("jarasapp official")]
    [InlineData("jarasapp_official!")]
    [InlineData("jarasapp_official?start=1")]
    [InlineData("@")]
    [InlineData("t.me")]
    [InlineData("t.me/")]
    [InlineData("https://example.com/jarasapp_official")]
    // A host that merely starts with "t.me" is not a link target: it must not be mangled into a handle.
    [InlineData("https://t.me.example.com/jarasapp_official")]
    [InlineData("-100123")]
    [InlineData("123456789")]
    public void Normalize_RejectsAnythingElse_WithChannelInvalid(string raw)
    {
        var exception = Assert.Throws<DomainException>(() => TelegramChannelSetting.Normalize(raw));

        Assert.Equal("channel_invalid", exception.Code);
    }

    [Fact]
    public void Normalize_AcceptsTheBoundaryHandleLengths()
    {
        Assert.Equal("@abcde", TelegramChannelSetting.Normalize("abcde"));
        Assert.Equal("@" + new string('a', 32), TelegramChannelSetting.Normalize(new string('a', 32)));

        Assert.Throws<DomainException>(() => TelegramChannelSetting.Normalize("abcd"));
        Assert.Throws<DomainException>(() => TelegramChannelSetting.Normalize(new string('a', 33)));
    }
}
