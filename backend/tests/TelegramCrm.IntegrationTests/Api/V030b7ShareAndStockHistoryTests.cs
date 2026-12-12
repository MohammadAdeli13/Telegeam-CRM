using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-b7 §1–§1.4 — runtime bot identity, the public Open Graph share page, the merchant share card
/// and the stock ledger wired into every stock-changing path.
/// </summary>
/// <remarks>
/// All of this runs against the real host and, under <c>[PostgresFact]</c>, a real PostgreSQL 16
/// database, because the ledger is written inside the same transaction as the conditional stock update.
/// </remarks>
public sealed class V030b7ShareAndStockHistoryTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);
    private const string _crawlerUserAgent = "TelegramBot (like TwitterBot)";

    private readonly CrmApiFactory _factory;

    public V030b7ShareAndStockHistoryTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task PublicConfig_ExposesRuntimeBotIdentity_AndForbidsCaching()
    {
        var client = _factory.CreateClient();

        using var response = await client.GetAsync(new Uri("/api/v1/public/config", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("no-store", response.Headers.CacheControl?.ToString() ?? string.Empty, StringComparison.Ordinal);

        var body = await ReadJsonAsync(response);
        Assert.Equal("jarasapp_bot", body.GetProperty("botUsername").GetString());
        Assert.Equal("shop", body.GetProperty("miniAppShortName").GetString());
        Assert.Equal("https://t.me/jarasapp_bot/shop", body.GetProperty("miniAppBaseLink").GetString());
        Assert.False(string.IsNullOrWhiteSpace(body.GetProperty("publicBaseUrl").GetString()));
    }

    [PostgresFact]
    public async Task SharePage_ServesOpenGraphToCrawler_AndRedirectsBrowsers()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 97101);
        var client = _factory.CreateClient();

        using (var crawler = await GetSharePageAsync(client, merchant.Slug, _crawlerUserAgent))
        {
            Assert.Equal(HttpStatusCode.OK, crawler.StatusCode);
            Assert.Equal("text/html", crawler.Content.Headers.ContentType?.MediaType);
            Assert.Contains("max-age=300", crawler.Headers.CacheControl?.ToString() ?? string.Empty, StringComparison.Ordinal);

            var html = await crawler.Content.ReadAsStringAsync();
            Assert.Contains("property=\"og:title\"", html, StringComparison.Ordinal);
            Assert.Contains("property=\"og:image\" content=\"http", html, StringComparison.Ordinal);
            Assert.Contains("/share/assets/jaras-default.png", html, StringComparison.Ordinal);
            Assert.Contains("property=\"og:type\" content=\"website\"", html, StringComparison.Ordinal);

            // The crawler must see metadata only: a redirect here kills the preview.
            Assert.DoesNotContain("http-equiv=\"refresh\"", html, StringComparison.Ordinal);
        }

        using (var browser = await GetSharePageAsync(client, merchant.Slug, "Mozilla/5.0 (Linux; Android 14)"))
        {
            Assert.Equal(HttpStatusCode.OK, browser.StatusCode);
            var html = await browser.Content.ReadAsStringAsync();
            Assert.Contains("http-equiv=\"refresh\"", html, StringComparison.Ordinal);
            Assert.Contains("location.replace(", html, StringComparison.Ordinal);
            Assert.Contains($"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}", html, StringComparison.Ordinal);
            Assert.Contains("ورود به فروشگاه در تلگرام", html, StringComparison.Ordinal);
        }

        using var missing = await GetSharePageAsync(client, "no-such-shop-here", "Mozilla/5.0");
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);

        using var icon = await client.GetAsync(new Uri("/share/assets/jaras-default.png", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, icon.StatusCode);
        Assert.Equal("image/png", icon.Content.Headers.ContentType?.MediaType);
        Assert.True((await icon.Content.ReadAsByteArrayAsync()).Length > 1024);
    }

    [PostgresFact]
    public async Task ShopPreparedShare_ReturnsCardAndShareUrl_AndDegradesSafely()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 97111);

        using (var response = await merchant.Client.PostAsync(
                   new Uri("/api/v1/merchant/shop/prepared-share", UriKind.Relative),
                   content: null))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJsonAsync(response);
            var shareUrl = body.GetProperty("shareUrl").GetString();
            Assert.NotNull(shareUrl);
            Assert.EndsWith($"/share/s/{merchant.Slug}", shareUrl, StringComparison.Ordinal);
            Assert.Equal("prepared-message-test-id", body.GetProperty("preparedMessageId").GetString());
        }

        var command = Assert.Single(_factory.PreparedMessageSender.Commands);
        Assert.Equal($"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}", command.ButtonUrl);
        Assert.Equal("ورود به فروشگاه", command.ButtonText);

        _factory.PreparedMessageSender.Clear();
        _factory.PreparedMessageSender.Fail = true;
        try
        {
            using var degraded = await merchant.Client.PostAsync(
                new Uri("/api/v1/merchant/shop/prepared-share", UriKind.Relative),
                content: null);
            Assert.Equal(HttpStatusCode.OK, degraded.StatusCode);
            var body = await ReadJsonAsync(degraded);
            Assert.False(IsPresent(body, "preparedMessageId") && body.GetProperty("preparedMessageId").ValueKind is not JsonValueKind.Null);
            Assert.EndsWith($"/share/s/{merchant.Slug}", body.GetProperty("shareUrl").GetString(), StringComparison.Ordinal);
        }
        finally
        {
            _factory.PreparedMessageSender.Fail = false;
        }
    }

    [PostgresFact]
    public async Task StockHistory_RecordsEveryPath_Filters_AndIsTenantScoped()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 97121);
        var productId = await CreateProductAsync(merchant.Client, stock: 20);

        using (var adjust = await merchant.Client.PostAsJsonAsync(
                   $"/api/v1/merchant/products/{productId}/stock-adjust",
                   new { delta = 5, reason = "قفسه‌شماری" }))
        {
            Assert.Equal(HttpStatusCode.OK, adjust.StatusCode);
        }

        var buyer = await LoginAsync(_factory.CreateClient(), 97122);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        using var orderRequest = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/storefront/{merchant.Slug}/orders")
        {
            Content = JsonContent.Create(new { items = new[] { new { productId, quantity = 2 } }, addressId, phone = StorefrontOrderTestData.BuyerPhone }, options: _json),
        };
        orderRequest.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString("N"));
        using var placed = await buyer.SendAsync(orderRequest);
        Assert.Equal(HttpStatusCode.Created, placed.StatusCode);
        var placedJson = await ReadJsonAsync(placed);
        var orderId = placedJson.GetProperty("id").GetGuid();
        var orderNumber = placedJson.GetProperty("orderNumber").GetInt32();

        using (var cancel = await buyer.PostAsJsonAsync(
                   $"/api/v1/storefront/{merchant.Slug}/orders/{orderId}/cancel",
                   new { reason = "customer_request" }))
        {
            Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);
        }

        var all = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/products/{productId}/stock-history?pageSize=50", _json);
        var items = all.GetProperty("items").EnumerateArray().ToArray();
        Assert.Equal(3, all.GetProperty("total").GetInt32());
        Assert.Equal(3, items.Length);

        // Newest first: cancel (+2 → 25), order (−2 → 23), manual (+5 → 25).
        Assert.Equal("OrderCancelled", items[0].GetProperty("source").GetString());
        Assert.Equal(2, items[0].GetProperty("delta").GetInt32());
        Assert.Equal(23, items[0].GetProperty("stockBefore").GetInt32());
        Assert.Equal(25, items[0].GetProperty("stockAfter").GetInt32());
        Assert.Equal("OrderPlaced", items[1].GetProperty("source").GetString());
        Assert.Equal(-2, items[1].GetProperty("delta").GetInt32());
        Assert.Equal(25, items[1].GetProperty("stockBefore").GetInt32());
        Assert.Equal(23, items[1].GetProperty("stockAfter").GetInt32());
        Assert.Equal("ManualAdjustment", items[2].GetProperty("source").GetString());
        Assert.Equal(5, items[2].GetProperty("delta").GetInt32());
        Assert.Equal(20, items[2].GetProperty("stockBefore").GetInt32());
        Assert.Equal(25, items[2].GetProperty("stockAfter").GetInt32());
        Assert.Equal("قفسه‌شماری", items[2].GetProperty("reason").GetString());

        foreach (var orderDriven in items.Where(i => IsPresent(i, "orderId")))
        {
            Assert.Equal(orderId, orderDriven.GetProperty("orderId").GetGuid());
            // §1.4: the order number is the integer the order actually carries, not a formatted string.
            Assert.Equal(orderNumber, orderDriven.GetProperty("orderNumber").GetInt32());
        }

        var manual = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/products/{productId}/stock-history?filter=manual", _json);
        Assert.Equal(1, manual.GetProperty("total").GetInt32());
        Assert.Equal("ManualAdjustment", manual.GetProperty("items")[0].GetProperty("source").GetString());

        var orders = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/products/{productId}/stock-history?filter=orders", _json);
        Assert.Equal(2, orders.GetProperty("total").GetInt32());

        using (var invalid = await merchant.Client.GetAsync(
                   new Uri($"/api/v1/merchant/products/{productId}/stock-history?filter=everything", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            Assert.Equal("invalid_stock_filter", (await ReadJsonAsync(invalid)).GetProperty("code").GetString());
        }

        var stranger = await MerchantTestClient.CreateAsync(_factory, 97123);
        using (var masked = await stranger.Client.GetAsync(
                   new Uri($"/api/v1/merchant/products/{productId}/stock-history", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, masked.StatusCode);
        }

        buyer.Dispose();
    }

    private static async Task<HttpResponseMessage> GetSharePageAsync(HttpClient client, string slug, string userAgent)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/share/s/{slug}");
        request.Headers.TryAddWithoutValidation("User-Agent", userAgent);
        return await client.SendAsync(request);
    }

    private static async Task<Guid> CreateProductAsync(HttpClient client, int stock)
    {
        using var categoryResponse = await client.PostAsJsonAsync(
            "/api/v1/merchant/categories",
            new { name = "History", slug = $"hs-{Guid.NewGuid():N}"[..10] });
        Assert.Equal(HttpStatusCode.Created, categoryResponse.StatusCode);
        var categoryId = (await ReadJsonAsync(categoryResponse)).GetProperty("id").GetGuid();

        using var productResponse = await client.PostAsJsonAsync("/api/v1/merchant/products", new
        {
            categoryId,
            name = "Ledger item",
            price = 50m,
            stock,
        });
        Assert.Equal(HttpStatusCode.Created, productResponse.StatusCode);
        return (await ReadJsonAsync(productResponse)).GetProperty("id").GetGuid();
    }

    private static async Task<HttpClient> LoginAsync(HttpClient client, long telegramUserId)
    {
        using var login = await client.PostAsJsonAsync("/api/v1/auth/telegram", new
        {
            initData = InitDataBuilder.Build(telegramUserId: telegramUserId),
        });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        var token = (await ReadJsonAsync(login)).GetProperty("accessToken").GetString();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    /// <summary>The API omits null members (WhenWritingNull), so absence means null here.</summary>
    private static bool IsPresent(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind is not JsonValueKind.Null;

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());
}
