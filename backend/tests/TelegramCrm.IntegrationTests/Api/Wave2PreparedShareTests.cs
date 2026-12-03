using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>API host whose Mini App link configuration is unusable (empty bot username).</summary>
public sealed class NoMiniAppLinkApiFactory : CrmApiFactory
{
    public NoMiniAppLinkApiFactory()
        : base(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["Telegram:BotUsername"] = string.Empty,
            ["Telegram:MiniAppShortName"] = string.Empty,
        })
    {
    }
}

/// <summary>API host with the Mini App gate on, to prove prepared-share is not an exemption.</summary>
public sealed class PreparedShareTmaApiFactory : CrmApiFactory
{
    public PreparedShareTmaApiFactory()
        : base(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["AppAccess:EnforceTelegramMiniAppOnly"] = "true",
        })
    {
    }
}

/// <summary>
/// ADR D-W2-3 / D-W2-4 end-to-end: Bearer auth on <c>POST /api/v1/telegram/prepared-share</c>, the frozen
/// error matrix (401/404/422/429/503), the recorded Bot API command, and the wave-2 <c>showStockCount</c>
/// read contract on both the merchant and the storefront surface.
/// </summary>
public sealed class Wave2PreparedShareTests : IClassFixture<CrmApiFactory>
{
    private const string _botBaseLink = "https://t.me/Tlgrm_CRM_bot/SHOP";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public Wave2PreparedShareTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task ShopShare_Authenticated_ReturnsPreparedMessageId_AndTheFrozenCommand()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99101);
        var commandsBefore = _factory.PreparedMessageSender.Commands.Count;

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "shop", shopSlug = merchant.Slug });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var dto = await response.Content.ReadFromJsonAsync<PreparedShareDto>(_json);

        Assert.Equal(_factory.PreparedMessageSender.PreparedMessageId, dto!.PreparedMessageId);
        Assert.Equal(_factory.PreparedMessageSender.ExpiresAt, dto.ExpiresAt);

        var command = _factory.PreparedMessageSender.Commands[commandsBefore];
        var shopName = $"Shop {merchant.Slug}";

        Assert.Equal(99101, command.TargetUserId);
        Assert.Equal(shopName, command.Title);
        Assert.Equal(
            $"<a href=\"{_botBaseLink}?startapp=shop_{merchant.Slug}\">{WebUtility.HtmlEncode(shopName)}</a>",
            command.MessageTextHtml);
        Assert.StartsWith("ps_shop_", command.ArticleId, StringComparison.Ordinal);
        Assert.True(command.ArticleId.Length <= 64);
    }

    [PostgresFact]
    public async Task ProductShare_Authenticated_EscapesTheMessageText_ButKeepsTheRawTitle()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99102);
        const string productName = "<b>Charm</b> & \"co\"";
        var productId = await CreateProductAsync(merchant, productName, price: 1250000m);
        var commandsBefore = _factory.PreparedMessageSender.Commands.Count;

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "product", shopSlug = merchant.Slug, productId });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var command = _factory.PreparedMessageSender.Commands[commandsBefore];

        // The href is verbatim what MiniAppLinkBuilder returns — never composed by the caller.
        var expectedUrl = new MiniAppLinkBuilder(
                "Tlgrm_CRM_bot",
                "SHOP",
                NullLogger<MiniAppLinkBuilder>.Instance)
            .BuildProductLink(merchant.Slug, productId);

        Assert.Equal(productName, command.Title);
        Assert.Equal(
            $"<a href=\"{expectedUrl}\">{WebUtility.HtmlEncode(productName)}</a>\n" +
            $"{WebUtility.HtmlEncode("1,250,000 ریال")}",
            command.MessageTextHtml);

        // The message text cannot close the anchor: one opening tag, one closing tag, and the decoded
        // inner text is exactly the raw product name.
        Assert.Equal(1, command.MessageTextHtml.Split("<a ").Length - 1);
        Assert.Equal(1, command.MessageTextHtml.Split("</a>").Length - 1);
        Assert.Contains(WebUtility.HtmlEncode(productName), command.MessageTextHtml, StringComparison.Ordinal);
        Assert.StartsWith("ps_product_", command.ArticleId, StringComparison.Ordinal);
        Assert.True(command.ArticleId.Length <= 64);
    }

    [Fact]
    public async Task PreparedShare_WithoutABearer_Is401()
    {
        using var client = _factory.CreateClient();

        var response = await PostShareAsync(client, new { kind = "shop", shopSlug = "noor-gallery" });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task PreparedShare_IsNotExemptFromTheMiniAppGate()
    {
        using var factory = new PreparedShareTmaApiFactory();
        using var client = factory.CreateClient();

        var response = await PostShareAsync(client, new { kind = "shop", shopSlug = "noor-gallery" });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_UnknownShop_Is404_ShopNotFound()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99103);

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "shop", shopSlug = "never-existed-shop" });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("shop_not_found", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_UnknownProduct_Is404_ProductNotFound()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99104);

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "product", shopSlug = merchant.Slug, productId = Guid.NewGuid() });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("product_not_found", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_UnknownKind_Is422_InvalidShareKind()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99105);

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "banner", shopSlug = merchant.Slug });

        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal("invalid_share_kind", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_ProductWithoutId_Is422_ProductIdRequired()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99106);

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "product", shopSlug = merchant.Slug });

        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal("product_id_required", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_11thRequestInsideTheWindow_Is429_RateLimited()
    {
        // A dedicated host: the limiter's fixed window lives in it, so no other test can consume permits.
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 99107);

        for (var attempt = 1; attempt <= 10; attempt++)
        {
            var allowed = await PostShareAsync(
                merchant.Client,
                new { kind = "shop", shopSlug = merchant.Slug });

            Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        }

        var rejected = await PostShareAsync(
            merchant.Client,
            new { kind = "shop", shopSlug = merchant.Slug });

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.Contains("retry-after", rejected.Headers.Select(h => h.Key), StringComparer.OrdinalIgnoreCase);

        var problem = await ReadProblemAsync(rejected);
        Assert.Equal("rate_limited", problem.Code);
        Assert.InRange(problem.RetryAfterSeconds!.Value, 1, 60);
    }

    [PostgresFact]
    public async Task PreparedShare_RateLimitBucketsAreIndependentPerTelegramUser()
    {
        // A dedicated host: both fixed windows live inside this factory, so no other test shares the buckets.
        using var factory = new CrmApiFactory();
        var first = await MerchantTestClient.CreateAsync(factory, 99111);
        var second = await MerchantTestClient.CreateAsync(factory, 99112);

        // Exhaust the first user's 10-per-60 s window.
        for (var attempt = 1; attempt <= 10; attempt++)
        {
            var allowed = await PostShareAsync(
                first.Client,
                new { kind = "shop", shopSlug = first.Slug });

            Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        }

        var firstRejected = await PostShareAsync(
            first.Client,
            new { kind = "shop", shopSlug = first.Slug });

        Assert.Equal(HttpStatusCode.TooManyRequests, firstRejected.StatusCode);
        Assert.Equal("rate_limited", (await ReadProblemAsync(firstRejected)).Code);

        // The partition key is telegram_user_id, not "the caller": a second merchant still has a full
        // window even though the first one is exhausted.
        for (var attempt = 1; attempt <= 10; attempt++)
        {
            var allowed = await PostShareAsync(
                second.Client,
                new { kind = "shop", shopSlug = second.Slug });

            Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        }

        // And their budget is counted separately: the second user's 11th request is now over its own limit.
        var secondRejected = await PostShareAsync(
            second.Client,
            new { kind = "shop", shopSlug = second.Slug });

        Assert.Equal(HttpStatusCode.TooManyRequests, secondRejected.StatusCode);
        Assert.Equal("rate_limited", (await ReadProblemAsync(secondRejected)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_MiniAppLinkUnavailable_Is503_ShareUnavailable()
    {
        // Unusable link configuration (no bot username): fail closed, never a half-built or substituted URL.
        using var factory = new NoMiniAppLinkApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 99108);

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "shop", shopSlug = merchant.Slug });

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("share_unavailable", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task PreparedShare_ProductWithA41CharacterStartAppPayload_Is200()
    {
        // The payload from the incident: shop_dsadasadca__p_{token} — 5 + 10 + 4 + 22 = 41 characters,
        // well inside Telegram's 512-character Mini App startapp limit. It used to be refused as
        // "unusable" (503) because the code applied the legacy 64-character `start` cap; it must now
        // return a prepared message whose text is the clean single-anchor share.
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 99113, slug: "dsadasadca");
        const string productName = "Charm & <br>";
        var productId = await CreateProductAsync(merchant, productName, price: 1250000m);
        var commandsBefore = factory.PreparedMessageSender.Commands.Count;

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "product", shopSlug = merchant.Slug, productId });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var dto = await response.Content.ReadFromJsonAsync<PreparedShareDto>(_json);
        Assert.Equal(factory.PreparedMessageSender.PreparedMessageId, dto!.PreparedMessageId);

        var expectedUrl = new MiniAppLinkBuilder(
                "Tlgrm_CRM_bot",
                "SHOP",
                NullLogger<MiniAppLinkBuilder>.Instance)
            .BuildProductLink(merchant.Slug, productId);

        Assert.NotNull(expectedUrl);
        var startApp = expectedUrl![(expectedUrl.IndexOf('=') + 1)..];
        Assert.Equal($"shop_dsadasadca__p_{ProductShortId.Encode(productId)}", startApp);
        Assert.Equal(41, startApp.Length);

        var command = factory.PreparedMessageSender.Commands[commandsBefore];
        var expectedMessageText =
            $"<a href=\"{expectedUrl}\">{WebUtility.HtmlEncode(productName)}</a>\n" +
            $"{WebUtility.HtmlEncode("1,250,000 ریال")}";

        Assert.Equal(expectedMessageText, command.MessageTextHtml);

        // No raw URL line: the second line is the price only.
        var lines = command.MessageTextHtml.Split('\n');
        Assert.Equal(2, lines.Length);
        Assert.DoesNotContain("https://", lines[1], StringComparison.Ordinal);
        Assert.Equal(1, command.MessageTextHtml.Split("<a ").Length - 1);
        Assert.Equal(1, command.MessageTextHtml.Split("</a>").Length - 1);
    }

    [PostgresFact]
    public async Task PreparedShare_ProductWithAMaximumLengthShopSlug_Is200()
    {
        // The longest legal shop slug the API accepts is 40 characters (validation is ^[a-z0-9-]{3,40}$),
        // so a 50-character slug cannot be created through POST /api/v1/merchants. At 40 the product
        // payload is 5 + 40 + 4 + 22 = 71 characters — still far inside the 512-character budget.
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 99114, slug: new string('s', 40));
        var productId = await CreateProductAsync(merchant, "Widget", price: 1000m);
        var commandsBefore = factory.PreparedMessageSender.Commands.Count;

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "product", shopSlug = merchant.Slug, productId });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var command = factory.PreparedMessageSender.Commands[commandsBefore];
        var payload = command.MessageTextHtml[
            (command.MessageTextHtml.IndexOf("startapp=", StringComparison.Ordinal) + "startapp=".Length)..
            command.MessageTextHtml.IndexOf("\">", StringComparison.Ordinal)];

        Assert.Equal(71, payload.Length);
        Assert.StartsWith($"shop_{merchant.Slug}__p_", payload, StringComparison.Ordinal);
        Assert.True(payload.Length <= MiniAppLinkBuilder.MaxStartAppLength);
    }

    [PostgresFact]
    public async Task PreparedShare_ProductMiniAppLinkUnavailable_Is503_ShareUnavailable()
    {
        // Fail closed for products too: with an unusable link configuration the product share is 503
        // share_unavailable and the Bot API is never called — never a prepared message carrying a
        // shop link instead of the product link.
        using var factory = new NoMiniAppLinkApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 99115);
        var productId = await CreateProductAsync(merchant, "Widget", price: 1000m);
        var commandsBefore = factory.PreparedMessageSender.Commands.Count;

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "product", shopSlug = merchant.Slug, productId });

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("share_unavailable", (await ReadProblemAsync(response)).Code);
        Assert.Equal(commandsBefore, factory.PreparedMessageSender.Commands.Count);
    }

    [PostgresFact]
    public async Task PreparedShare_BotApiFailure_Is503_ShareUnavailable()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 99109);
        factory.PreparedMessageSender.Fail = true;

        var response = await PostShareAsync(
            merchant.Client,
            new { kind = "shop", shopSlug = merchant.Slug });

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("share_unavailable", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task ShowStockCount_DefaultsFalse_InBothReads_AndPatchFlipsThem()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99110);

        Assert.False(await ReadShowStockCountAsync(
            merchant.Client,
            $"/api/v1/merchant/shop"));
        Assert.False(await ReadShowStockCountAsync(
            merchant.Client,
            $"/api/v1/storefront/{merchant.Slug}"));

        var patch = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { showStockCount = true });

        patch.EnsureSuccessStatusCode();

        Assert.True(await ReadShowStockCountAsync(merchant.Client, "/api/v1/merchant/shop"));
        Assert.True(await ReadShowStockCountAsync(merchant.Client, $"/api/v1/storefront/{merchant.Slug}"));
    }

    private static async Task<bool> ReadShowStockCountAsync(HttpClient client, string path)
    {
        var body = await client.GetStringAsync(new Uri(path, UriKind.Relative));
        using var document = JsonDocument.Parse(body);

        // GetProperty throws when the member is absent: presence and value are both asserted.
        return document.RootElement.GetProperty("showStockCount").GetBoolean();
    }

    private static async Task<HttpResponseMessage> PostShareAsync(HttpClient client, object body) =>
        await client.PostAsJsonAsync(new Uri("/api/v1/telegram/prepared-share", UriKind.Relative), body);

    private static async Task<ProblemDto> ReadProblemAsync(HttpResponseMessage response) =>
        await response.Content.ReadFromJsonAsync<ProblemDto>(_json)
        ?? throw new InvalidOperationException("Expected a ProblemDetails body.");

    private static async Task<Guid> CreateProductAsync(
        MerchantTestClient merchant,
        string name,
        decimal price)
    {
        var slug = $"cat-{Guid.NewGuid():N}"[..16];
        var categoryResponse = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, isActive = true });
        categoryResponse.EnsureSuccessStatusCode();
        var category = await categoryResponse.Content.ReadFromJsonAsync<IdDto>(_json);

        var productResponse = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = category!.Id, name, price, stock = 5, isActive = true });
        productResponse.EnsureSuccessStatusCode();

        var product = await productResponse.Content.ReadFromJsonAsync<IdDto>(_json);
        return product!.Id;
    }

    private sealed record IdDto(Guid Id);

    private sealed record ProblemDto(string? Code, int? RetryAfterSeconds);
}
