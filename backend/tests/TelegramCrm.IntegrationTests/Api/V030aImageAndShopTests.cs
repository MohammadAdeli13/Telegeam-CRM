using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-a1 — the primary-image deltas and <c>Tenants.LowStockThreshold</c>. <c>PATCH .../primary</c>
/// is an alias of the existing POST, a cross-tenant promotion is a 404, deleting the primary image
/// promotes the next, a product without images falls back to the shop's default placeholder, and the
/// low-stock threshold accepts 0..999 on both shop DTOs.
/// </summary>
public sealed class V030aImageAndShopTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030aImageAndShopTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task PatchPrimary_IsAnAliasOfPost_AndBothKeepOnePrimary()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96201);
        var productId = await CreateProductAsync(tenant.Client);

        var first = await UploadImageAsync(tenant.Client, productId, "first.png");
        var second = await UploadImageAsync(tenant.Client, productId, "second.png");

        Assert.True(first.IsPrimary);
        Assert.False(second.IsPrimary);

        // PATCH spelling.
        var patched = await tenant.Client.PatchAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images/{second.Id}/primary", UriKind.Relative),
            content: null);

        Assert.Equal(HttpStatusCode.OK, patched.StatusCode);
        Assert.True((await patched.Content.ReadFromJsonAsync<ProductImageDto>(_json))!.IsPrimary);
        Assert.Equal(second.Id, await SinglePrimaryIdAsync(tenant.Client, productId));

        // POST spelling still works and swaps back.
        var posted = await tenant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images/{first.Id}/primary", UriKind.Relative),
            content: null);

        Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        Assert.Equal(first.Id, await SinglePrimaryIdAsync(tenant.Client, productId));
    }

    [PostgresFact]
    public async Task PatchPrimary_OnAnotherTenantsImage_Returns404()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96202);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96203);

        var productId = await CreateProductAsync(owner.Client);
        var image = await UploadImageAsync(owner.Client, productId, "owned.png");

        var response = await stranger.Client.PatchAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images/{image.Id}/primary", UriKind.Relative),
            content: null);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("product_not_found", problem!.Code);

        // The owner's image is untouched and still primary.
        Assert.Equal(image.Id, await SinglePrimaryIdAsync(owner.Client, productId));
    }

    [PostgresFact]
    public async Task DeletingThePrimaryImage_PromotesTheNextImage()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96204);
        var productId = await CreateProductAsync(tenant.Client);

        var first = await UploadImageAsync(tenant.Client, productId, "first.png");
        var second = await UploadImageAsync(tenant.Client, productId, "second.png");
        var third = await UploadImageAsync(tenant.Client, productId, "third.png");

        Assert.Equal(first.Id, await SinglePrimaryIdAsync(tenant.Client, productId));

        var deleted = await tenant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images/{first.Id}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);

        // The next image in sort order takes over, and there is still exactly one primary.
        var promoted = await SinglePrimaryIdAsync(tenant.Client, productId);
        Assert.Equal(second.Id, promoted);
        Assert.NotEqual(third.Id, promoted);
    }

    [PostgresFact]
    public async Task ProductWithoutImages_FallsBackToTheShopDefaultPlaceholder()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96205);

        var uploaded = await UploadDefaultProductImageAsync(tenant.Client);
        Assert.False(string.IsNullOrWhiteSpace(uploaded.DefaultProductImageUrl));

        var productId = await CreateProductAsync(tenant.Client);

        var merchantProduct = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative), _json);
        Assert.Equal(uploaded.DefaultProductImageUrl, merchantProduct!.PrimaryImageUrl);

        using var anon = _factory.CreateClient();
        var summary = await anon.GetFromJsonAsync<PagedDto<StorefrontProductSummaryDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products", UriKind.Relative), _json);

        Assert.Equal(uploaded.DefaultProductImageUrl, Assert.Single(summary!.Items).PrimaryImageUrl);

        // Once the product has its own image, the placeholder yields to it.
        var ownImage = await UploadImageAsync(tenant.Client, productId, "own.png");
        var withImage = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative), _json);

        Assert.Equal(ownImage.Url, withImage!.PrimaryImageUrl);
    }

    [PostgresFact]
    public async Task LowStockThreshold_DefaultsTo5_AcceptsTheBounds_Rejects1000_AndIsPublished()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96206);

        var initial = await tenant.Client.GetFromJsonAsync<MerchantShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json);
        Assert.Equal(5, initial!.LowStockThreshold);

        Assert.Equal(HttpStatusCode.OK, (await PatchThresholdAsync(tenant.Client, 0)).StatusCode);
        Assert.Equal(0, (await tenant.Client.GetFromJsonAsync<MerchantShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json))!.LowStockThreshold);

        Assert.Equal(HttpStatusCode.OK, (await PatchThresholdAsync(tenant.Client, 999)).StatusCode);
        Assert.Equal(999, (await tenant.Client.GetFromJsonAsync<MerchantShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json))!.LowStockThreshold);

        var rejected = await PatchThresholdAsync(tenant.Client, 1000);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        Assert.Contains(
            "between 0 and 999",
            await rejected.Content.ReadAsStringAsync(),
            StringComparison.Ordinal);

        var negative = await PatchThresholdAsync(tenant.Client, -1);
        Assert.Equal(HttpStatusCode.BadRequest, negative.StatusCode);

        // Both public projections carry the value the merchant just saved.
        using var anon = _factory.CreateClient();
        var storefront = await anon.GetFromJsonAsync<StorefrontShopDto>(
            new Uri($"/api/v1/storefront/{tenant.Slug}", UriKind.Relative), _json);
        Assert.Equal(999, storefront!.LowStockThreshold);
    }

    private static Task<HttpResponseMessage> PatchThresholdAsync(HttpClient client, int value) =>
        client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { lowStockThreshold = value });

    private static async Task<Guid> SinglePrimaryIdAsync(HttpClient client, Guid productId)
    {
        var images = await client.GetFromJsonAsync<List<ProductImageDto>>(
            new Uri($"/api/v1/merchant/products/{productId}/images", UriKind.Relative), _json);

        Assert.Single(images!, i => i.IsPrimary);
        return images!.Single(i => i.IsPrimary).Id;
    }

    private static async Task<ProductImageDto> UploadImageAsync(
        HttpClient client,
        Guid productId,
        string fileName)
    {
        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        file.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        content.Add(file, "file", fileName);

        var response = await client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images", UriKind.Relative), content);

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductImageDto>(_json))!;
    }

    private static async Task<MerchantShopDto> UploadDefaultProductImageAsync(HttpClient client)
    {
        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        file.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        content.Add(file, "file", "placeholder.png");

        var response = await client.PostAsync(
            new Uri("/api/v1/merchant/shop/default-product-image", UriKind.Relative), content);

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<MerchantShopDto>(_json))!;
    }

    private static async Task<Guid> CreateProductAsync(HttpClient client)
    {
        var category = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Images", slug = $"images-{Guid.NewGuid():N}"[..24] });
        category.EnsureSuccessStatusCode();
        var categoryId = (await category.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;

        var product = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Imaged", price = 10m, stock = 5 });
        product.EnsureSuccessStatusCode();

        return (await product.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;
    }

    private sealed record IdDto(Guid Id);

    private sealed record PagedDto<T>(List<T> Items, int Total, int Page, int PageSize);

    private sealed record ProductDto(Guid Id, string? PrimaryImageUrl);

    private sealed record StorefrontProductSummaryDto(Guid Id, string? PrimaryImageUrl);

    private sealed record ProductImageDto(Guid Id, Guid ProductId, string Url, bool IsPrimary);

    private sealed record MerchantShopDto(
        Guid Id,
        string Slug,
        string? DefaultProductImageUrl,
        int LowStockThreshold);

    private sealed record StorefrontShopDto(Guid Id, string Slug, int LowStockThreshold);

    private sealed record ProblemDto(string? Title, int? Status, string? Code);
}
