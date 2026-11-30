using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Common;

/// <summary>
/// ADR-0003 §3.5: deep links are composed only from valid bot configuration, and the 64-character
/// Telegram <c>startapp</c> budget is enforced rather than assumed.
/// </summary>
public sealed class MiniAppLinkBuilderTests
{
    private static MiniAppLinkBuilder CreateBuilder(string? bot = "Tlgrm_CRM_bot", string? shortName = "SHOP") =>
        new(bot, shortName, NullLogger<MiniAppLinkBuilder>.Instance);

    [Fact]
    public void BaseLink_UsesBotAndShortName()
    {
        Assert.Equal("https://t.me/Tlgrm_CRM_bot/SHOP", CreateBuilder().BaseLink);
    }

    [Fact]
    public void ShopLink_AlwaysFitsTheStartAppBudget()
    {
        var builder = CreateBuilder();

        foreach (var slug in new[] { new string('a', 3), new string('a', 40) })
        {
            var link = builder.BuildShopLink(slug);

            Assert.NotNull(link);
            Assert.Equal($"https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_{slug}", link);
            Assert.True(link.Length - "https://t.me/Tlgrm_CRM_bot/SHOP?startapp=".Length <= 64);
        }
    }

    [Fact]
    public void ProductLink_IsProducedUpTo32Characters_AndNullBeyond()
    {
        var builder = CreateBuilder();
        var productId = Guid.NewGuid();

        Assert.NotNull(builder.BuildProductLink(new string('a', 3), productId));
        Assert.NotNull(builder.BuildProductLink(new string('a', 32), productId));
        Assert.Null(builder.BuildProductLink(new string('a', 33), productId));
        Assert.Null(builder.BuildProductLink(new string('a', 40), productId));
    }

    [Fact]
    public void ProductLink_CarriesAStartAppPayloadWithinBudget_AndDecodableToken()
    {
        var builder = CreateBuilder();
        var productId = Guid.NewGuid();
        var slug = new string('a', 32);

        var link = builder.BuildProductLink(slug, productId);

        Assert.NotNull(link);
        const string marker = "?startapp=shop_";
        var startApp = link[(link.IndexOf(marker, StringComparison.Ordinal) + marker.Length)..];
        Assert.True(startApp.Length <= 64);

        var token = startApp[(startApp.IndexOf("__p_", StringComparison.Ordinal) + 4)..];
        Assert.Equal(22, token.Length);
        Assert.True(ProductShortId.TryDecode(token, out var decoded));
        Assert.Equal(productId, decoded);
    }

    [Theory]
    [InlineData(null, "SHOP")]
    [InlineData("", "SHOP")]
    [InlineData("1nvalid", "SHOP")]
    [InlineData("Tlgrm_CRM_bot", null)]
    [InlineData("Tlgrm_CRM_bot", "bad short name")]
    public void MissingOrInvalidConfiguration_YieldsNoLink(string? bot, string? shortName)
    {
        var builder = CreateBuilder(bot, shortName);

        Assert.Null(builder.BaseLink);
        Assert.Null(builder.BuildShopLink("shop-abc"));
        Assert.Null(builder.BuildProductLink("shop-abc", Guid.NewGuid()));
    }

    [Fact]
    public void ShortSlug_IsRejected()
    {
        Assert.Null(CreateBuilder().BuildShopLink("ab"));
        Assert.Null(CreateBuilder().BuildShopLink(null));
    }
}
