using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Common;

/// <summary>
/// ADR-0003 §3.5: deep links are composed only from valid bot configuration, and the 512-character
/// Telegram Mini App <c>startapp</c> budget is enforced rather than assumed.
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
            Assert.True(StartAppLength(link) <= MiniAppLinkBuilder.MaxStartAppLength);
        }
    }

    [Theory]
    [InlineData(3)]
    [InlineData(32)]
    [InlineData(33)]
    [InlineData(40)]
    public void ProductLink_IsProducedForEveryLegalSlugLength(int slugLength)
    {
        var builder = CreateBuilder();
        var productId = Guid.NewGuid();
        var slug = new string('a', slugLength);

        var link = builder.BuildProductLink(slug, productId);

        Assert.NotNull(link);
        Assert.Equal($"https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_{slug}__p_{ProductShortId.Encode(productId)}", link);
        Assert.Equal(31 + slugLength, StartAppLength(link));
        Assert.True(StartAppLength(link) <= MiniAppLinkBuilder.MaxStartAppLength);
    }

    [Theory]
    [InlineData(41)] // first length past the 3..40 legal range
    [InlineData(50)]
    public void ProductLink_BeyondTheLegalSlugRange_IsNull_EvenThoughThePayloadWouldFit(int slugLength)
    {
        var builder = CreateBuilder();
        var productId = Guid.NewGuid();

        // The budget is not what rejects these: a 50-character slug would need 81 characters of the
        // 512 available. The 3..40 legality gate (IsValidSlug) is the bound that actually applies.
        Assert.True(31 + slugLength <= MiniAppLinkBuilder.MaxStartAppLength);

        Assert.Null(builder.BuildProductLink(new string('a', slugLength), productId));
    }

    [Fact]
    public void StartAppBudget_Is512_AndTheProductSlugCeilingIsDerivedFromIt()
    {
        Assert.Equal(512, MiniAppLinkBuilder.MaxStartAppLength);
        Assert.Equal(
            MiniAppLinkBuilder.MaxStartAppLength - 5 - 4 - ProductShortId.Length,
            MiniAppLinkBuilder.MaxProductLinkSlugLength);
        Assert.Equal(481, MiniAppLinkBuilder.MaxProductLinkSlugLength);
    }

    [Fact]
    public void ProductLink_WithATenCharacterSlug_CarriesTheRealWorld41CharacterPayload()
    {
        var builder = CreateBuilder();
        var productId = Guid.NewGuid();

        var link = builder.BuildProductLink("dsadasadca", productId);

        Assert.NotNull(link);
        Assert.Equal(41, StartAppLength(link));
        Assert.Equal(
            $"https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_dsadasadca__p_{ProductShortId.Encode(productId)}",
            link);
    }

    [Fact]
    public void ProductLink_CarriesAStartAppPayloadWithinBudget_AndDecodableToken()
    {
        var builder = CreateBuilder();
        var productId = Guid.NewGuid();
        var slug = new string('a', 40);

        var link = builder.BuildProductLink(slug, productId);

        Assert.NotNull(link);
        const string marker = "?startapp=shop_";
        var startApp = link[(link.IndexOf(marker, StringComparison.Ordinal) + marker.Length)..];

        // The marker consumes "shop_", so this slice is «slug + "__p_" + token»: 40 + 4 + 22 = 66.
        Assert.Equal(66, startApp.Length);
        Assert.Equal(71, startApp.Length + MiniAppLinkBuilder.ShopStartParamPrefix.Length);
        Assert.True(startApp.Length <= MiniAppLinkBuilder.MaxStartAppLength);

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

    private static int StartAppLength(string link)
    {
        const string marker = "?startapp=";
        var index = link.IndexOf(marker, StringComparison.Ordinal);
        Assert.True(index >= 0, $"No startapp payload in '{link}'.");
        return link.Length - index - marker.Length;
    }
}
