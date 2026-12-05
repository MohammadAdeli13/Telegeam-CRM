using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Wave 9 — <c>Product.CompareAtPrice</c> end to end: it survives the merchant create → list → detail
/// round-trip, is projected by both storefront product DTOs, and a compare-at price that is not
/// strictly greater than <c>Price</c> is refused with HTTP 400 and <c>code = invalid_compare_at_price</c>
/// on create as well as on a PATCH that lowers <c>Price</c> underneath the stored value.
/// </summary>
public sealed class Wave9CompareAtPriceTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public Wave9CompareAtPriceTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task MerchantProduct_CompareAtPrice_RoundTripsThroughCreateListAndDetail()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 95001);
        var categoryId = await CreateCategoryAsync(tenant);

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Discounted kettle", price = 100.00m, compareAtPrice = 140.00m, stock = 5 });

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);
        Assert.NotNull(product);
        Assert.Equal(100.00m, product!.Price);
        Assert.Equal(140.00m, product.CompareAtPrice);

        var list = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products?page=1&pageSize=20", UriKind.Relative), _json);
        var listed = Assert.Single(list!.Items, p => p.Id == product.Id);
        Assert.Equal(140.00m, listed.CompareAtPrice);

        var detail = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative), _json);
        Assert.Equal(140.00m, detail!.CompareAtPrice);
    }

    [PostgresFact]
    public async Task StorefrontSummaryAndDetail_CarryTheCompareAtPrice()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 95002);
        var categoryId = await CreateCategoryAsync(tenant);

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Storefront kettle", price = 250.00m, compareAtPrice = 300.00m, stock = 4 });
        created.EnsureSuccessStatusCode();
        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);

        using var anon = _factory.CreateClient();

        var summary = await anon.GetFromJsonAsync<PagedDto<StorefrontProductSummaryDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products", UriKind.Relative), _json);
        var listed = Assert.Single(summary!.Items, p => p.Id == product!.Id);
        Assert.Equal(250.00m, listed.Price);
        Assert.Equal(300.00m, listed.CompareAtPrice);

        var detail = await anon.GetFromJsonAsync<StorefrontProductDetailDto>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products/{product!.Id}", UriKind.Relative), _json);
        Assert.Equal(300.00m, detail!.CompareAtPrice);

        // And a product without a compare-at price stays null through the same projections.
        var plain = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Plain kettle", price = 250.00m, stock = 1 });
        plain.EnsureSuccessStatusCode();

        var plainSummary = await anon.GetFromJsonAsync<PagedDto<StorefrontProductSummaryDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?q=Plain", UriKind.Relative), _json);
        Assert.Null(plainSummary!.Items.Single().CompareAtPrice);
    }

    [PostgresFact]
    public async Task Create_WithCompareAtPriceNotAbovePrice_Returns400InvalidCompareAtPrice()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 95003);
        var categoryId = await CreateCategoryAsync(tenant);

        var response = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Bad discount", price = 100.00m, compareAtPrice = 100.00m, stock = 1 });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("invalid_compare_at_price", problem!.Code);
    }

    [PostgresFact]
    public async Task Update_LoweringPriceUnderTheStoredCompareAtPrice_Returns400InvalidCompareAtPrice()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 95004);
        var categoryId = await CreateCategoryAsync(tenant);

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Kettle", price = 100.00m, compareAtPrice = 120.00m, stock = 1 });
        created.EnsureSuccessStatusCode();
        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);

        var response = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product!.Id}", UriKind.Relative),
            new { price = 130.00m });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("invalid_compare_at_price", problem!.Code);

        // Nothing was persisted by the refused patch.
        var unchanged = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative), _json);
        Assert.Equal(100.00m, unchanged!.Price);
        Assert.Equal(120.00m, unchanged.CompareAtPrice);
    }

    [PostgresFact]
    public async Task Update_ClearAndSetCompareAtPrice_WorkThroughTheApi()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 95005);
        var categoryId = await CreateCategoryAsync(tenant);

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Kettle", price = 100.00m, stock = 1 });
        created.EnsureSuccessStatusCode();
        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);

        // Set it.
        var set = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product!.Id}", UriKind.Relative),
            new { compareAtPrice = 180.00m });
        Assert.Equal(HttpStatusCode.OK, set.StatusCode);
        Assert.Equal(180.00m, (await set.Content.ReadFromJsonAsync<ProductDto>(_json))!.CompareAtPrice);

        // Clear it while raising the price above the stored compare-at price.
        var clear = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
            new { price = 200.00m, clearCompareAtPrice = true });
        Assert.Equal(HttpStatusCode.OK, clear.StatusCode);
        var cleared = await clear.Content.ReadFromJsonAsync<ProductDto>(_json);
        Assert.Equal(200.00m, cleared!.Price);
        Assert.Null(cleared.CompareAtPrice);
    }

    private static async Task<Guid> CreateCategoryAsync(MerchantTestClient tenant)
    {
        var category = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Kitchen", slug = $"kitchen-{Guid.NewGuid():N}"[..24] });

        category.EnsureSuccessStatusCode();
        var created = await category.Content.ReadFromJsonAsync<CategoryDto>(_json);
        return created!.Id;
    }

    private sealed record CategoryDto(Guid Id);

    private sealed record ProductDto(Guid Id, string Name, decimal Price, decimal? CompareAtPrice);

    private sealed record StorefrontProductSummaryDto(Guid Id, decimal Price, decimal? CompareAtPrice);

    private sealed record StorefrontProductDetailDto(Guid Id, decimal Price, decimal? CompareAtPrice);

    private sealed record PagedDto<T>(List<T> Items, int Total, int Page, int PageSize);

    private sealed record ProblemDto(string? Title, int? Status, string? Code);
}
