using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-b2 FR-10…13 — shop channel settings, publishing a product post to that channel through the
/// Bot API transport, and the anonymous QR artifact routes (PNG download + SVG preview, masked 404).
/// </summary>
/// <remarks>
/// The channel path is proven end-to-end through <see cref="FakeTelegramBotSender"/>: the chat the
/// transport receives, the caption the merchant would publish, and the media count are the contract.
/// The QR routes are public by design (the bytes encode an already-public deep link), so they are called
/// without a bearer token exactly like Telegram WebView would.
/// </remarks>
public sealed class V030b2ChannelAndPublicQrTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030b2ChannelAndPublicQrTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task ShopChannel_IsNormalised_RejectedWhenMalformed_AndCleared()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96401);

        using (var response = await PatchShopAsync(merchant.Client, "https://t.me/My_shop_1"))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            // Telegram handles are case-insensitive, so the canonical form is lower-case: storing both spellings
            // would let one channel be linked or matched twice.
            Assert.Equal("@my_shop_1", await ReadChannelAsync(response));
        }

        using (var response = await PatchShopAsync(merchant.Client, "t.me/second_shop"))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("@second_shop", await ReadChannelAsync(response));
        }

        using (var response = await PatchShopAsync(merchant.Client, "-1001234567890"))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("-1001234567890", await ReadChannelAsync(response));
        }

        using (var response = await PatchShopAsync(merchant.Client, "not a channel!"))
        {
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            Assert.Equal("channel_invalid", await ReadProblemCodeAsync(response));
        }

        using (var omitted = await merchant.Client.PatchAsJsonAsync(
                   new Uri("/api/v1/merchant/shop/", UriKind.Relative), new { name = "Shop name retained" }))
        {
            Assert.Equal(HttpStatusCode.OK, omitted.StatusCode);
            Assert.Equal("-1001234567890", await ReadChannelAsync(omitted));
        }

        using (var response = await PatchShopAsync(merchant.Client, null))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Null(await ReadChannelAsync(response));
        }
    }

    [PostgresFact]
    public async Task SendToChannel_PublishesThePost_AndReportsMissingChannelOrDeniedPermission()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96402);
        var category = await CreateCategoryAsync(merchant.Client, "Channel send");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Cast iron pan", 1_500m);
        using (var update = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
                   new
                   {
                       description = "A <durable> pan & oven safe.",
                       globalCategoryId = await OtherProductsCategoryIdAsync(merchant.TenantId),
                       customSpecifications = new[]
                       {
                           new { title = "Material", value = "Cast iron" },
                           new { title = "Finish", value = "Matte black" },
                       },
                   }))
        {
            Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        }
        await UploadImageAsync(merchant.Client, product.Id, "first.png");
        await UploadImageAsync(merchant.Client, product.Id, "second.png");

        // No channel yet: the merchant gets a precise, actionable code instead of a generic failure.
        using (var missing = await merchant.Client.PostAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}/channel-post/send", UriKind.Relative), null))
        {
            Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
            Assert.Equal("channel_not_configured", await ReadProblemCodeAsync(missing));
        }

        using (var patch = await PatchShopAsync(merchant.Client, "@my_shop_channel"))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        var before = _factory.TelegramSender.ChannelPosts.Count;

        using (var sent = await merchant.Client.PostAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}/channel-post/send", UriKind.Relative), null))
        {
            Assert.Equal(HttpStatusCode.OK, sent.StatusCode);
            var result = await sent.Content.ReadFromJsonAsync<ChannelSendResultDto>(_json);
            Assert.NotNull(result);
            Assert.Equal(12345, result.MessageId);
            Assert.Equal("Test channel", result.ChatTitle);
            Assert.Equal(2, result.MediaCount);
        }

        var published = Assert.Single(_factory.TelegramSender.ChannelPosts.Skip(before));
        Assert.Equal("@my_shop_channel", published.Chat);

        // §A grammar: bold title, every specification as one quoted bullet, the description in its own quote and the
        // CTA outside all of them. LRMs are stripped before matching: the composer isolates latin values inside a
        // Persian post on purpose, and that bidi control character is not what this test is about.
        var caption = published.CaptionHtml.Replace("\u200E", string.Empty, StringComparison.Ordinal);
        Assert.Contains("<b>Cast iron pan</b>", caption, StringComparison.Ordinal);
        Assert.Contains("• <b>Material:</b> Cast iron", caption, StringComparison.Ordinal);
        Assert.Contains("• <b>Finish:</b> Matte black", caption, StringComparison.Ordinal);
        Assert.Contains("A &lt;durable&gt; pan &amp; oven safe.", caption, StringComparison.Ordinal);
        Assert.Contains("startapp=shop_", caption, StringComparison.Ordinal);
        Assert.EndsWith("</a>", caption, StringComparison.Ordinal);
        Assert.Equal(2, published.Photos.Count);
        Assert.All(published.Photos, bytes => Assert.NotEmpty(bytes));
        Assert.All(published.Photos, bytes => Assert.True(bytes.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })));

        // The Bot API's verdict is mapped to a stable code, not passed through as a 500.
        _factory.TelegramSender.ChannelFailure =
            new DomainException("channel_permission_denied", "The bot cannot publish here.");
        try
        {
            using var denied = await merchant.Client.PostAsync(
                new Uri($"/api/v1/merchant/products/{product.Id}/channel-post/send", UriKind.Relative), null);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            Assert.Equal("channel_permission_denied", await ReadProblemCodeAsync(denied));
        }
        finally
        {
            _factory.TelegramSender.ChannelFailure = null;
        }
    }

    [PostgresFact]
    public async Task SendToChannel_ForeignTenantProductIsMaskedAndNeverCallsSender()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96404);
        var foreign = await MerchantTestClient.CreateAsync(_factory, 96405);
        var category = await CreateCategoryAsync(foreign.Client, "Foreign channel");
        var product = await CreateProductAsync(foreign.Client, category.Id, "Foreign product", 777m);
        using (var channel = await PatchShopAsync(owner.Client, "@owner_channel"))
        {
            Assert.Equal(HttpStatusCode.OK, channel.StatusCode);
        }

        var before = _factory.TelegramSender.ChannelPosts.Count;
        using var response = await owner.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}/channel-post/send", UriKind.Relative), null);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("product_not_found", await ReadProblemCodeAsync(response));
        Assert.Equal(before, _factory.TelegramSender.ChannelPosts.Count);
    }

    [PostgresFact]
    public async Task PublicQr_IgnoresLegacyCategoryVisibility_AndMasksInactiveProducts()
    {
        // v0.11.0 §4.5: the legacy category-visibility gate is deleted in PR-1 — a product's own
        // IsActive flag is the only public predicate, so hiding its legacy category no longer masks
        // the QR artifact; withdrawing the product still does.
        var slug = $"qhidden-{Guid.NewGuid():N}"[..20];
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96406, slug);
        var category = await CreateCategoryAsync(merchant.Client, "Hidden QR category");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Hidden category product", 999m);
        using (var hideCategory = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/categories/{category.Id}", UriKind.Relative), new { isActive = false }))
        {
            Assert.Equal(HttpStatusCode.OK, hideCategory.StatusCode);
        }

        using (var visible = await _factory.CreateClient().GetAsync(
                   new Uri($"/api/v1/public/shops/{slug}/products/{product.ShortId}/qr.png", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.OK, visible.StatusCode);
        }

        using (var deactivate = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative), new { isActive = false }))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        using var response = await _factory.CreateClient().GetAsync(
            new Uri($"/api/v1/public/shops/{slug}/products/{product.ShortId}/qr.png", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [PostgresFact]
    public async Task PublicQr_ServesPngDownloadAndSvgPreview_WithMaskedMisses()
    {
        var slug = $"qr-{Guid.NewGuid():N}"[..20];
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96403, slug);
        var category = await CreateCategoryAsync(merchant.Client, "QR");
        var product = await CreateProductAsync(merchant.Client, category.Id, "QR product", 900m);

        using (var png = await _factory.CreateClient().GetAsync(
                   new Uri($"/api/v1/public/shops/{slug}/qr.png?download=1", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.OK, png.StatusCode);
            Assert.Equal("image/png", png.Content.Headers.ContentType?.MediaType);
            var disposition = png.Content.Headers.ContentDisposition;
            Assert.Equal("attachment", disposition?.DispositionType);
            Assert.Equal($"shop-{slug}-qr.png", disposition?.FileName?.Trim('"'));

            var bytes = await png.Content.ReadAsByteArrayAsync();
            Assert.True(bytes.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }));
            Assert.Equal("IHDR", System.Text.Encoding.ASCII.GetString(bytes, 12, 4));
            Assert.Equal("public, max-age=86400", png.Headers.CacheControl?.ToString());
        }

        using (var svg = await _factory.CreateClient().GetAsync(
                   new Uri($"/api/v1/public/shops/{slug}/qr.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.OK, svg.StatusCode);
            Assert.Equal("image/svg+xml", svg.Content.Headers.ContentType?.MediaType);
            Assert.Contains("<svg", await svg.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        using (var productQr = await _factory.CreateClient().GetAsync(
                   new Uri($"/api/v1/public/shops/{slug}/products/{product.ShortId}/qr.png", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.OK, productQr.StatusCode);
            Assert.Equal("image/png", productQr.Content.Headers.ContentType?.MediaType);
            Assert.Equal("inline", productQr.Content.Headers.ContentDisposition?.DispositionType);
        }

        using (var unknownShop = await _factory.CreateClient().GetAsync(
                   new Uri("/api/v1/public/shops/does-not-exist/qr.png", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, unknownShop.StatusCode);
            Assert.Equal(string.Empty, await unknownShop.Content.ReadAsStringAsync());
        }

        using (var unknownProduct = await _factory.CreateClient().GetAsync(
                   new Uri($"/api/v1/public/shops/{slug}/products/AAAAAAAAAAAAAAAAAAAAAA/qr.png", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, unknownProduct.StatusCode);
        }

        // Withdrawn products disappear from the public artifact too, not just the storefront listing.
        using (var deactivate = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative), new { isActive = false }))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        using (var hidden = await _factory.CreateClient().GetAsync(
                   new Uri($"/api/v1/public/shops/{slug}/products/{product.ShortId}/qr.png", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        }
    }

    private async Task<Guid> OtherProductsCategoryIdAsync(Guid tenantId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.GlobalCategories
            .Where(category => category.Slug == "other-products")
            .Select(category => category.Id)
            .SingleAsync();
    }

    private static async Task UploadImageAsync(HttpClient client, Guid productId, string fileName)
    {
        var pngBytes = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC");
        using var form = new MultipartFormDataContent();
        using var image = new ByteArrayContent(pngBytes);
        image.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("image/png");
        form.Add(image, "file", fileName);
        using var response = await client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images", UriKind.Relative), form);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    private static Task<HttpResponseMessage> PatchShopAsync(HttpClient client, string? channel) =>
        client.PatchAsJsonAsync(new Uri("/api/v1/merchant/shop/", UriKind.Relative), new { telegramChannel = channel });

    private static async Task<string?> ReadChannelAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.TryGetProperty("telegramChannel", out var value) &&
               value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;
    }

    private static async Task<string?> ReadProblemCodeAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.TryGetProperty("code", out var value) ? value.GetString() : null;
    }

    private static async Task<CategoryDto> CreateCategoryAsync(HttpClient client, string name)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new
            {
                name,
                slug = $"{name.Replace(' ', '-').ToLowerInvariant()}-{Guid.NewGuid():N}"[..24],
            });
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CategoryDto>(_json))!;
    }

    private static async Task<ProductDto> CreateProductAsync(HttpClient client, Guid categoryId, string name, decimal price)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock = 5 });
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductDto>(_json))!;
    }
}
