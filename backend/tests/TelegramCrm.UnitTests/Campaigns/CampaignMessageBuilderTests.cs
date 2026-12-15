using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Telegram.Bot.Types.ReplyMarkups;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.UnitTests.Campaigns;

/// <summary>
/// LANE BE-2 / v0.4.0 QA sweep §1.3.1 and §1.3.2: the campaign keyboard must reach the Bot API intact, and a Persian
/// message must not let a Latin name reorder the sentence it is embedded in. Both are proven here on the composed
/// object, including the JSON round-trip the outbox performs (<c>OutboxMessage.Payload</c> is a plain string).
/// </summary>
public sealed class CampaignMessageBuilderTests
{
    private static readonly CampaignShopSnapshot _persianShop =
        new(Guid.Parse("11111111-1111-1111-1111-111111111111"), "nan-barberi", "نان بربری", "fa");

    private static readonly CampaignShopSnapshot _englishShop =
        new(Guid.Parse("22222222-2222-2222-2222-222222222222"), "nan-barberi", "Bread & Co", "en");

    private static readonly Guid _productId = Guid.Parse("33333333-3333-3333-3333-333333333333");

    private static readonly JsonSerializerOptions _webJson = new(JsonSerializerDefaults.Web);

    /// <summary>Mirrors <c>TelegramBotSender</c>'s markup options: the Bot API emits snake_case.</summary>
    private static readonly JsonSerializerOptions _botApiJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        PropertyNameCaseInsensitive = true,
    };

    private static InlineKeyboardMarkup ParseKeyboard(string json) =>
        JsonSerializer.Deserialize<InlineKeyboardMarkup>(json, _botApiJson)!;

    private static CampaignMessageBuilder NewBuilder() =>
        new(new MiniAppLinkBuilder("testbot", "shop", NullLogger<MiniAppLinkBuilder>.Instance));

    [Fact]
    public void Build_WithCta_CarriesBothTheLinkRowAndTheOptOutRow()
    {
        var message = NewBuilder().Build(
            "سلام {customer_name}، ۲۰٪ تخفیف!",
            CampaignCta.Storefront,
            ctaProductId: null,
            _persianShop,
            customerName: "سارا");

        var keyboard = ParseKeyboard(message.ReplyMarkupJson);

        Assert.Equal(2, keyboard.InlineKeyboard.Count());

        var linkRow = Assert.Single(keyboard.InlineKeyboard.First());
        Assert.Equal("ورود به فروشگاه", linkRow.Text);
        Assert.Equal("https://t.me/testbot/shop?startapp=shop_nan-barberi", linkRow.Url);

        var actionRow = Assert.Single(keyboard.InlineKeyboard.Last());
        Assert.Equal("co:" + _persianShop.TenantId.ToString("N"), actionRow.CallbackData);
    }

    [Fact]
    public void Build_WithoutCta_CarriesOnlyTheOptOutRow()
    {
        var message = NewBuilder().Build("بدون دکمه", CampaignCta.None, ctaProductId: null, _persianShop, null);

        var keyboard = ParseKeyboard(message.ReplyMarkupJson);
        var row = Assert.Single(keyboard.InlineKeyboard);
        Assert.Single(row);
        Assert.StartsWith("co:", row.First().CallbackData, StringComparison.Ordinal);
    }

    [Fact]
    public void Build_ProductCta_PointsAtTheProductDeepLink()
    {
        var message = NewBuilder().Build(
            "محصول تازه",
            CampaignCta.Product,
            _productId,
            _persianShop,
            customerName: null);

        var keyboard = ParseKeyboard(message.ReplyMarkupJson);
        var link = keyboard.InlineKeyboard.First().Single();
        Assert.Contains("startapp=shop_nan-barberi__p_", link.Url, StringComparison.Ordinal);
    }

    /// <summary>
    /// The outbox stores the payload as a JSON <em>string</em>, so the keyboard is serialised once more on the way to the
    /// dispatcher. A <c>JsonElement</c>-typed field would silently drop the markup here; this pins the round-trip.
    /// </summary>
    [Fact]
    public void Build_SurvivesTheOutboxJsonRoundTrip_WithTheKeyboardIntact()
    {
        var message = NewBuilder().Build(
            "سلام {customer_name}، {shop_name} تخفیف دارد",
            CampaignCta.Product,
            _productId,
            _persianShop,
            customerName: "Mohammad Adeli");

        var json = JsonSerializer.Serialize(message, _webJson);
        var restored = JsonSerializer.Deserialize<CampaignMessage>(json, _webJson)!;

        Assert.Equal(message.Html, restored.Html);
        Assert.Equal(message.ReplyMarkupJson, restored.ReplyMarkupJson);

        var keyboard = ParseKeyboard(restored.ReplyMarkupJson);
        Assert.Equal(2, keyboard.InlineKeyboard.Count());
        Assert.Equal("دیدن محصول", keyboard.InlineKeyboard.First().Single().Text);
        Assert.StartsWith("co:", keyboard.InlineKeyboard.Last().Single().CallbackData, StringComparison.Ordinal);
    }

    /// <summary>
    /// The regression that made the buttons disappear (v0.4.0 §1.3.1): the composed JSON is correct, but STJ's default
    /// options do not bind Telegram.Bot's PascalCase members from Bot API snake_case, so the sender received an empty
    /// keyboard. Snake_case options recover both rows.
    /// </summary>
    [Fact]
    public void BotApiMarkup_OnlyBindsWithSnakeCaseOptions()
    {
        var message = NewBuilder().Build("سلام", CampaignCta.Storefront, ctaProductId: null, _persianShop, null);

        var withDefaults = JsonSerializer.Deserialize<InlineKeyboardMarkup>(message.ReplyMarkupJson);
        Assert.Empty(withDefaults!.InlineKeyboard);

        Assert.Equal(2, ParseKeyboard(message.ReplyMarkupJson).InlineKeyboard.Count());
    }

    [Fact]
    public void Build_Persian_StartsWithRlm_AndIsolatesEverySubstitution()
    {
        var message = NewBuilder().Build(
            "{customer_name} عزیز، از {shop_name} خرید کنید.",
            CampaignCta.Storefront,
            ctaProductId: null,
            _persianShop,
            customerName: "Mohammad Adeli");

        Assert.Equal(CampaignMessageBuilder.RtlMark, message.Html[0]);
        Assert.Contains(
            string.Concat(CampaignMessageBuilder.RtlIsolate, "Mohammad Adeli", CampaignMessageBuilder.IsolatePop),
            message.Html,
            StringComparison.Ordinal);

        // The Latin name is never left bare, so the renderer cannot treat it as the paragraph's strong base.
        Assert.False(message.Html.Contains(" Mohammad Adeli ", StringComparison.Ordinal));
        Assert.True(message.Html.Contains(CampaignMessageBuilder.IsolatePop, StringComparison.Ordinal));
    }

    [Fact]
    public void Build_Persian_IsolatesTheShopNameInsideTheHeaderToo()
    {
        var latinShop = new CampaignShopSnapshot(_persianShop.TenantId, "acme", "Acme Store", "fa");

        var message = NewBuilder().Build("تخفیف ویژه", CampaignCta.None, ctaProductId: null, latinShop, null);

        Assert.Equal(
            string.Concat("📢 پیام از فروشگاه «", CampaignMessageBuilder.RtlIsolate, "Acme Store", CampaignMessageBuilder.IsolatePop, "»"),
            message.Html[1..].Split("\n\n")[0]);
    }

    [Fact]
    public void Build_English_StaysLtrClean()
    {
        var message = NewBuilder().Build(
            "{customer_name}, {shop_name} has a sale.",
            CampaignCta.Storefront,
            ctaProductId: null,
            _englishShop,
            customerName: "Mohammad Adeli");

        Assert.False(message.Html.StartsWith(CampaignMessageBuilder.RtlMark));
        Assert.False(message.Html.Contains(CampaignMessageBuilder.RtlMark, StringComparison.Ordinal));
        Assert.False(message.Html.Contains(CampaignMessageBuilder.RtlIsolate, StringComparison.Ordinal));
        Assert.False(message.Html.Contains(CampaignMessageBuilder.IsolatePop, StringComparison.Ordinal));

        // Today's intent, unchanged: header, blank line, then the encoded body with both placeholders substituted.
        Assert.Equal(
            "📢 Message from Bread &amp; Co\n\nMohammad Adeli, Bread &amp; Co has a sale.",
            message.Html);
    }

    [Fact]
    public void Build_Persian_StillEncodesHtmlBeforeAnyIsolateIsAdded()
    {
        var shop = new CampaignShopSnapshot(_persianShop.TenantId, "acme", "<b>Acme</b>", "fa");

        var message = NewBuilder().Build("از {shop_name} بخرید", CampaignCta.None, ctaProductId: null, shop, null);

        Assert.Contains("&lt;b&gt;Acme&lt;/b&gt;", message.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("<b>", message.Html, StringComparison.Ordinal);
    }
}
