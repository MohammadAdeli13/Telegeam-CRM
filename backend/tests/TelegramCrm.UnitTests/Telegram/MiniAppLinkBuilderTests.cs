using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// ADR-0003 §3.3 / §3.5 link composition and the 512-character Mini App <c>startapp</c> budget: every
/// legal slug (3..40) produces a shop and a product link, and a broken bot configuration degrades to
/// "no link" instead of a half-built URL.
/// </summary>
/// <remarks>
/// Complements <c>Common.MiniAppLinkBuilderTests</c> with the exact-string and boundary-length
/// assertions: 31 + len(slug) for a product payload, 5 + len(slug) for a shop payload, and the
/// real-world 41-character payload <c>shop_dsadasadca__p_{token}</c>.
/// </remarks>
public sealed partial class MiniAppLinkBuilderTests
{
    private const string _baseUrl = "https://t.me/Tlgrm_CRM_bot/SHOP";

    private static MiniAppLinkBuilder Builder(string? bot = "Tlgrm_CRM_bot", string? shortName = "SHOP") =>
        new(bot, shortName, NullLogger<MiniAppLinkBuilder>.Instance);

    [Fact]
    public void BaseShopAndProductLinks_HaveTheFrozenFormat()
    {
        var builder = Builder();
        var productId = Guid.NewGuid();

        Assert.Equal(_baseUrl, builder.BaseLink);
        Assert.Equal($"{_baseUrl}?startapp=shop_noor-gallery", builder.BuildShopLink("noor-gallery"));

        var productLink = builder.BuildProductLink("noor-gallery", productId);
        Assert.Equal(
            $"{_baseUrl}?startapp=shop_noor-gallery__p_{ProductShortId.Encode(productId)}",
            productLink);
    }

    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(16)]
    [InlineData(31)]
    [InlineData(32)]
    [InlineData(33)]
    [InlineData(40)]
    public void ShopLink_AlwaysFitsTheStartAppBudget_ForEveryLegalSlugLength(int length)
    {
        var slug = new string('a', length);

        var link = Builder().BuildShopLink(slug);

        Assert.NotNull(link);
        Assert.Equal(5 + length, StartAppOf(link!).Length); // "shop_" + slug, <= 45
        Assert.True(StartAppOf(link).Length <= MiniAppLinkBuilder.MaxStartAppLength);
    }

    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(31)]
    [InlineData(32)]
    [InlineData(33)]
    [InlineData(40)]
    public void ProductLink_IsProducedForEveryLegalSlugLength_AndFitsTheBudget(int slugLength)
    {
        var slug = new string('b', slugLength);
        var productId = Guid.NewGuid();

        var link = Builder().BuildProductLink(slug, productId);

        Assert.NotNull(link);
        var startApp = StartAppOf(link!);
        Assert.Equal($"shop_{slug}__p_{ProductShortId.Encode(productId)}", startApp);
        Assert.Equal(ProductPayloadLengthFor(slugLength), startApp.Length);
        Assert.True(startApp.Length <= MiniAppLinkBuilder.MaxStartAppLength);
    }

    [Fact]
    public void StartAppBudget_IsThe512CharacterMiniAppLimit_AndTheSlugCeilingIsDerivedFromIt()
    {
        // 512 is the documented Mini App `startapp` limit ([A-Za-z0-9_-]); 64 belongs to the legacy
        // `start` referral payload and is not the budget this builder composes against.
        Assert.Equal(512, MiniAppLinkBuilder.MaxStartAppLength);

        // 512 - len("shop_") - len("__p_") - 22 encoded token characters = 481.
        Assert.Equal(
            MiniAppLinkBuilder.MaxStartAppLength
                - MiniAppLinkBuilder.ShopStartParamPrefix.Length
                - MiniAppLinkBuilder.ProductStartParamSeparator.Length
                - ProductShortId.Length,
            MiniAppLinkBuilder.MaxProductLinkSlugLength);
        Assert.Equal(481, MiniAppLinkBuilder.MaxProductLinkSlugLength);

        // The derived ceiling is unreachable for legal slugs: the longest legal one (40) needs 71 chars.
        Assert.True(MiniAppLinkBuilder.MaxProductLinkSlugLength > 40);
        Assert.Equal(512, ProductPayloadLengthFor(MiniAppLinkBuilder.MaxProductLinkSlugLength));
    }

    [Fact]
    public void ProductLink_WithATenCharacterSlug_ProducesTheObserved41CharacterPayload()
    {
        // The real-world payload from the incident: shop_dsadasadca__p_{token} — 5 + 10 + 4 + 22 = 41.
        var productId = Guid.NewGuid();

        var link = Builder().BuildProductLink("dsadasadca", productId);

        Assert.NotNull(link);
        var startApp = StartAppOf(link!);

        Assert.Equal($"shop_dsadasadca__p_{ProductShortId.Encode(productId)}", startApp);
        Assert.Equal(41, startApp.Length);
        Assert.True(startApp.Length <= MiniAppLinkBuilder.MaxStartAppLength);
    }

    [Theory]
    [InlineData(41)] // first length beyond the legal range
    [InlineData(50)]
    [InlineData(80)]
    public void ProductLink_BeyondTheLegalSlugRange_IsRejectedByTheLegalityGate_NotByTheBudget(int slugLength)
    {
        // The budget is nowhere near: an 80-character slug would still only need a 111-character
        // payload. These slugs are refused by IsValidSlug (3..40), which keeps the derived ceiling a
        // purely defensive guard.
        Assert.True(ProductPayloadLengthFor(slugLength) <= MiniAppLinkBuilder.MaxStartAppLength);

        Assert.Null(Builder().BuildProductLink(new string('c', slugLength), Guid.NewGuid()));
    }

    [Fact]
    public void ProductLink_TokenRoundTripsToTheSameProduct()
    {
        var productId = Guid.NewGuid();
        var link = Builder().BuildProductLink("noor-gallery", productId);

        var startApp = StartAppOf(link!);
        var token = startApp[("shop_noor-gallery__p_".Length)..];

        Assert.Equal(22, token.Length);
        Assert.True(MiniAppLinkBuilder.TryDecodeProductId(token, out var decoded));
        Assert.Equal(productId, decoded);
    }

    [Fact]
    public void ShopSlug_IsNormalisedToLowerCase_ButTheTokenIsPassedThroughVerbatim()
    {
        // Pick a product whose token really contains a lowercase character, so the
        // case-sensitivity assertion below cannot be vacuous.
        Guid productId = Guid.Empty;
        string token = string.Empty;
        for (var attempt = 0; attempt < 64; attempt++)
        {
            productId = Guid.NewGuid();
            token = ProductShortId.Encode(productId);
            if (!string.Equals(token, token.ToUpperInvariant(), StringComparison.Ordinal))
            {
                break;
            }
        }

        Assert.NotEqual(token, token.ToUpperInvariant());

        var link = Builder().BuildProductLink("  Noor-Gallery  ", productId);

        Assert.NotNull(link);
        var startApp = StartAppOf(link!);

        // The slug is normalised for the link, and the token is forwarded byte for byte.
        Assert.StartsWith("shop_noor-gallery__p_", startApp, StringComparison.Ordinal);
        Assert.Equal(token, startApp[^22..]);

        // Uppercasing is a different token: it must never resolve back to this product
        // (it either fails to decode or describes a different product).
        var upperToken = token.ToUpperInvariant();
        Assert.True(ProductShortId.TryDecode(token, out var same));
        Assert.Equal(productId, same);

        if (ProductShortId.TryDecode(upperToken, out var other))
        {
            Assert.NotEqual(productId, other);
        }
    }

    [Theory]
    [InlineData("ab")] // too short
    [InlineData("")] // blank
    [InlineData("   ")] // whitespace only
    public void IllegalSlugLengths_ProduceNoLink(string slug)
    {
        var builder = Builder();

        Assert.Null(builder.BuildShopLink(slug));
        Assert.Null(builder.BuildProductLink(slug, Guid.NewGuid()));
    }

    [Fact]
    public void OverlongSlug_ProducesNoLink()
    {
        var slug = new string('c', 41);

        Assert.Null(Builder().BuildShopLink(slug));
        Assert.Null(Builder().BuildProductLink(slug, Guid.NewGuid()));
    }

    [Theory]
    [InlineData(null, "SHOP")]
    [InlineData("", "SHOP")]
    [InlineData("   ", "SHOP")]
    [InlineData("1lgrm_CRM_bot", "SHOP")] // must start with a letter
    [InlineData("bad-bot-name", "SHOP")] // hyphen is not allowed in a bot username
    [InlineData("Tlgrm_CRM_bot", null)]
    [InlineData("Tlgrm_CRM_bot", "")]
    [InlineData("Tlgrm_CRM_bot", "bad short name")]
    [InlineData("Tlgrm_CRM_bot", "SHOP/evil")]
    public void UnusableBotConfiguration_YieldsNoLink(string? bot, string? shortName)
    {
        var builder = Builder(bot, shortName);

        Assert.Null(builder.BaseLink);
        Assert.Null(builder.BuildShopLink("noor-gallery"));
        Assert.Null(builder.BuildProductLink("noor-gallery", Guid.NewGuid()));
    }

    [Theory]
    [InlineData(4, true)] // minimum accepted bot username length
    [InlineData(32, true)] // maximum accepted bot username length
    [InlineData(3, false)]
    [InlineData(33, false)]
    public void BotUsername_LengthBoundaries(int length, bool valid)
    {
        var bot = "b" + new string('x', length - 1);

        var link = Builder(bot, "SHOP").BuildShopLink("noor-gallery");

        Assert.Equal(valid, link is not null);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(64, true)]
    [InlineData(65, false)]
    public void MiniAppShortName_LengthBoundaries(int length, bool valid)
    {
        var shortName = new string('s', length);

        var link = Builder("Tlgrm_CRM_bot", shortName).BuildShopLink("noor-gallery");

        Assert.Equal(valid, link is not null);
    }

    [Fact]
    public void EncodedToken_UsesOnlyTheBase64UrlAlphabet_AndIsTwentyTwoCharacters()
    {
        for (var i = 0; i < 250; i++)
        {
            var token = ProductShortId.Encode(Guid.NewGuid());

            Assert.Equal(ProductShortId.Length, token.Length);
            Assert.Equal(22, token.Length);
            Assert.Matches(TokenPattern(), token);
            Assert.DoesNotContain('+', token);
            Assert.DoesNotContain('/', token);
            Assert.DoesNotContain('=', token);
        }
    }

    [Fact]
    public void EncodedToken_RoundTripsThroughDecode()
    {
        for (var i = 0; i < 250; i++)
        {
            var id = Guid.NewGuid();
            var token = ProductShortId.Encode(id);

            Assert.True(ProductShortId.TryDecode(token, out var decoded), $"Token '{token}' failed to decode.");
            Assert.Equal(id, decoded);
            Assert.Equal(token, ProductShortId.Encode(decoded)); // canonical
        }
    }

    /// <summary>Length of <c>shop_{slug}__p_{22-char token}</c>: 5 + slug + 4 + 22.</summary>
    private static int ProductPayloadLengthFor(int slugLength) =>
        MiniAppLinkBuilder.ShopStartParamPrefix.Length
            + slugLength
            + MiniAppLinkBuilder.ProductStartParamSeparator.Length
            + ProductShortId.Length;

    private static string StartAppOf(string link)
    {
        const string marker = "?startapp=";
        var index = link.IndexOf(marker, StringComparison.Ordinal);
        Assert.True(index >= 0, $"No startapp payload in '{link}'.");
        return link[(index + marker.Length)..];
    }

    [GeneratedRegex("^[A-Za-z0-9_-]{22}$")]
    private static partial Regex TokenPattern();
}
