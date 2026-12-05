using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Wave 9 — the catalogue filter/sort contract consumed by both Mini App lanes.
/// Storefront: <c>discount_desc</c> orders by <c>(CompareAtPrice - Price)</c> with no-discount rows
/// last, and <c>minPrice</c>/<c>maxPrice</c>/<c>onSaleOnly</c> are filtered server-side; an inverted
/// or negative price range is a 400 <c>invalid_price_range</c>. Merchant:
/// <c>sortBy</c>/<c>onSaleOnly</c>/<c>lowStockBelow</c> with the exact <c>0 &lt; Stock &lt;= n</c>
/// boundary. Every case runs against real PostgreSQL.
/// </summary>
public sealed class Wave9ProductFilterSortTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private static readonly string[] _discountDescOrder = ["Depth60", "Depth50", "Depth10", "NoDiscount"];

    private static readonly string[] _storefrontSaleNames = ["Depth50", "Depth60"];

    private static readonly string[] _merchantSaleNames = ["Cheap", "Pricy"];

    private static readonly string[] _priceAscending = ["Cheap", "Plain", "Pricy"];

    private static readonly string[] _priceDescending = ["Pricy", "Plain", "Cheap"];

    private readonly CrmApiFactory _factory;

    public Wave9ProductFilterSortTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task Storefront_DiscountDesc_OrdersByDepth_WithNoDiscountLast()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96001);
        var categoryId = await CreateCategoryAsync(tenant);

        await CreateProductAsync(tenant, categoryId, "Depth60", price: 200.00m, compareAtPrice: 260.00m, stock: 3);
        await CreateProductAsync(tenant, categoryId, "Depth50", price: 100.00m, compareAtPrice: 150.00m, stock: 3);
        await CreateProductAsync(tenant, categoryId, "Depth10", price: 300.00m, compareAtPrice: 310.00m, stock: 3);
        await CreateProductAsync(tenant, categoryId, "NoDiscount", price: 50.00m, compareAtPrice: null, stock: 3);

        using var anon = _factory.CreateClient();
        var page = await anon.GetFromJsonAsync<PagedDto<StorefrontProductDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?sortBy=discount_desc&pageSize=50", UriKind.Relative),
            _json);

        Assert.Equal(
            _discountDescOrder,
            page!.Items.Select(p => p.Name).ToArray());
    }

    [PostgresFact]
    public async Task Storefront_PriceRangeAndOnSaleOnly_FilterServerSide()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96002);
        var categoryId = await CreateCategoryAsync(tenant);

        await CreateProductAsync(tenant, categoryId, "Depth60", price: 200.00m, compareAtPrice: 260.00m, stock: 3);
        await CreateProductAsync(tenant, categoryId, "Depth50", price: 100.00m, compareAtPrice: 150.00m, stock: 3);
        await CreateProductAsync(tenant, categoryId, "NoDiscount", price: 50.00m, compareAtPrice: null, stock: 3);

        using var anon = _factory.CreateClient();

        var ranged = await anon.GetFromJsonAsync<PagedDto<StorefrontProductDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?minPrice=60&maxPrice=250&pageSize=50", UriKind.Relative),
            _json);
        Assert.Equal(
            _storefrontSaleNames,
            ranged!.Items.Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal).ToArray());

        var onSale = await anon.GetFromJsonAsync<PagedDto<StorefrontProductDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?onSaleOnly=true&pageSize=50", UriKind.Relative),
            _json);
        Assert.Equal(
            _storefrontSaleNames,
            onSale!.Items.Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal).ToArray());

        var inverted = await anon.GetAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?minPrice=250&maxPrice=100", UriKind.Relative));
        Assert.Equal(HttpStatusCode.BadRequest, inverted.StatusCode);
        Assert.Equal("invalid_price_range", (await inverted.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);

        var negative = await anon.GetAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?minPrice=-1", UriKind.Relative));
        Assert.Equal(HttpStatusCode.BadRequest, negative.StatusCode);
        Assert.Equal("invalid_price_range", (await negative.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);

        var badSort = await anon.GetAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?sortBy=bogus", UriKind.Relative));
        Assert.Equal(HttpStatusCode.BadRequest, badSort.StatusCode);
        var problem = await badSort.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("invalid_sort_by", problem!.Code);
        Assert.Contains("newest", problem.Detail, StringComparison.Ordinal);
        Assert.Contains("price_asc", problem.Detail, StringComparison.Ordinal);
        Assert.Contains("price_desc", problem.Detail, StringComparison.Ordinal);
        Assert.Contains("discount_desc", problem.Detail, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task Merchant_LowStockBelowHonoursTheBoundary_AndExcludesOutOfStock()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96003);
        var categoryId = await CreateCategoryAsync(tenant);

        await CreateProductAsync(tenant, categoryId, "AtBoundary", price: 10.00m, compareAtPrice: null, stock: 5);
        await CreateProductAsync(tenant, categoryId, "AboveBoundary", price: 20.00m, compareAtPrice: null, stock: 6);
        await CreateProductAsync(tenant, categoryId, "OutOfStock", price: 30.00m, compareAtPrice: null, stock: 0);

        var lowStock = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products?lowStockBelow=5&pageSize=50", UriKind.Relative), _json);

        // stock == 5 is included, stock == 6 and stock == 0 are not.
        Assert.Equal("AtBoundary", Assert.Single(lowStock!.Items).Name);
    }

    [PostgresFact]
    public async Task Merchant_OnSaleOnlySortAndInvalidSortBy_BehaveAsSpecified()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96004);
        var categoryId = await CreateCategoryAsync(tenant);

        await CreateProductAsync(tenant, categoryId, "Pricy", price: 300.00m, compareAtPrice: 400.00m, stock: 9);
        await CreateProductAsync(tenant, categoryId, "Cheap", price: 100.00m, compareAtPrice: 140.00m, stock: 9);
        await CreateProductAsync(tenant, categoryId, "Plain", price: 200.00m, compareAtPrice: null, stock: 9);

        var onSale = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products?onSaleOnly=true&pageSize=50", UriKind.Relative), _json);
        Assert.Equal(
            _merchantSaleNames,
            onSale!.Items.Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal).ToArray());

        var ascending = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products?sortBy=price_asc&pageSize=50", UriKind.Relative), _json);
        Assert.Equal(
            _priceAscending,
            ascending!.Items.Select(p => p.Name).ToArray());

        var descending = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products?sortBy=price_desc&pageSize=50", UriKind.Relative), _json);
        Assert.Equal(
            _priceDescending,
            descending!.Items.Select(p => p.Name).ToArray());

        var badSort = await tenant.Client.GetAsync(
            new Uri("/api/v1/merchant/products?sortBy=bogus", UriKind.Relative));
        Assert.Equal(HttpStatusCode.BadRequest, badSort.StatusCode);
        Assert.Equal("invalid_sort_by", (await badSort.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);
    }

    private static async Task<Guid> CreateCategoryAsync(MerchantTestClient tenant)
    {
        var slug = $"cat-{Guid.NewGuid():N}"[..16];
        var response = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, isActive = true });

        response.EnsureSuccessStatusCode();
        var created = await response.Content.ReadFromJsonAsync<IdDto>(_json);
        return created!.Id;
    }

    private static async Task<Guid> CreateProductAsync(
        MerchantTestClient tenant,
        Guid categoryId,
        string name,
        decimal price,
        decimal? compareAtPrice,
        int stock)
    {
        var response = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, compareAtPrice, stock, isActive = true });

        response.EnsureSuccessStatusCode();
        var created = await response.Content.ReadFromJsonAsync<IdDto>(_json);
        return created!.Id;
    }

    private sealed record IdDto(Guid Id);

    private sealed record PagedDto<T>(List<T> Items, int Total, int Page, int PageSize);

    private sealed record StorefrontProductDto(Guid Id, string Name, decimal Price, decimal? CompareAtPrice);

    private sealed record ProductDto(Guid Id, string Name, decimal Price, decimal? CompareAtPrice, int Stock);

    private sealed record ProblemDto(string? Title, int? Status, string? Detail, string? Code);
}
