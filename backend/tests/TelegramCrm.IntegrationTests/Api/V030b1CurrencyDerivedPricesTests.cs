using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// ADR-0009 §2.8/§6.6: a currency change also converts <c>CompareAtPrice</c> and
/// <c>DiscountBasePrice</c> with the price's plan/rounding, nulling a strike price that is no longer
/// strictly greater than the converted price and clearing a discount base at or below it — in both
/// directions (IRR→IRT and IRT→IRR).
/// </summary>
public sealed class V030b1CurrencyDerivedPricesTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030b1CurrencyDerivedPricesTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task ChangeCurrency_ConvertsOrClearsCompareAtAndDiscountBase_InBothDirections()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96501);
        var categoryId = await CreateCategoryAsync(merchant);

        // IRR prices: 1000 / 1001 compare-at rounds to 100 / 100 — no longer a strike.
        var staleSale = await CreateProductAsync(merchant, categoryId, "Stale sale", 1000m, compareAt: 1001m);
        // IRR 1000 / 5000 compare-at stays representable in both directions.
        var realSale = await CreateProductAsync(merchant, categoryId, "Real sale", 1000m, compareAt: 5000m);
        // Bulk fixed 200 on 2000: price 1800, captured base 2000 → 180 / 200 after conversion.
        var discounted = await CreateProductAsync(merchant, categoryId, "Discounted", 2000m);
        using (var bulk = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
            new { productIds = new[] { discounted }, mode = "fixed", value = 200m }))
        {
            Assert.Equal(HttpStatusCode.OK, bulk.StatusCode);
        }

        var forward = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRR",
            targetCurrency = "IRT",
            mode = "AutoFixedRatio",
        });
        Assert.Equal(HttpStatusCode.OK, forward.StatusCode);
        var forwardResult = await forward.Content.ReadFromJsonAsync<ResultDto>(_json);

        var afterForward = await GetProductsAsync(merchant);
        AssertPrice(afterForward, staleSale, price: 100m, compareAt: null, discountBase: null);
        AssertPrice(afterForward, realSale, price: 100m, compareAt: 500m, discountBase: null);
        AssertPrice(afterForward, discounted, price: 180m, compareAt: null, discountBase: 200m);
        Assert.Equal("IRT", await GetCurrencyAsync(merchant));

        // The nulled compare-at is reported as a rounded sample, never silently dropped.
        Assert.Equal(1, forwardResult!.RoundedItems);
        var compareAtSample = Assert.Single(forwardResult.Samples, sample => sample.AmountKind == "CompareAtPrice");
        Assert.Equal(staleSale, compareAtSample.ItemId);
        Assert.Equal(1001m, compareAtSample.OldAmount);
        Assert.Equal(0m, compareAtSample.NewAmount);

        var backward = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRT",
            targetCurrency = "IRR",
            mode = "AutoFixedRatio",
        });
        Assert.Equal(HttpStatusCode.OK, backward.StatusCode);

        var afterBackward = await GetProductsAsync(merchant);
        AssertPrice(afterBackward, staleSale, price: 1000m, compareAt: null, discountBase: null);
        AssertPrice(afterBackward, realSale, price: 1000m, compareAt: 5000m, discountBase: null);
        AssertPrice(afterBackward, discounted, price: 1800m, compareAt: null, discountBase: 2000m);
        Assert.Equal("IRR", await GetCurrencyAsync(merchant));

        // A second apply with the now-stale from-currency is refused, so prices are converted once.
        var stale = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRT",
            targetCurrency = "IRR",
            mode = "AutoFixedRatio",
        });
        Assert.Equal(HttpStatusCode.BadRequest, stale.StatusCode);
    }

    private static void AssertPrice(
        Dictionary<Guid, JsonElement> products,
        Guid id,
        decimal price,
        decimal? compareAt,
        decimal? discountBase)
    {
        var product = products[id];
        Assert.Equal(price, product.GetProperty("price").GetDecimal());
        Assert.Equal(compareAt, ReadNullableDecimal(product, "compareAtPrice"));
        Assert.Equal(discountBase, ReadNullableDecimal(product, "discountBasePrice"));
    }

    private static decimal? ReadNullableDecimal(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.Number
            ? value.GetDecimal()
            : null;

    private static async Task<Dictionary<Guid, JsonElement>> GetProductsAsync(MerchantTestClient merchant)
    {
        var page = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri("/api/v1/merchant/products?pageSize=50", UriKind.Relative), _json);

        return page.GetProperty("items").EnumerateArray()
            .ToDictionary(row => row.GetProperty("id").GetGuid(), row => row.Clone());
    }

    private static async Task<string> GetCurrencyAsync(MerchantTestClient merchant)
    {
        var shop = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json);
        return shop.GetProperty("currency").GetString()!;
    }

    private static Task<HttpResponseMessage> PostChangeAsync(MerchantTestClient merchant, object body) =>
        merchant.Client.PostAsJsonAsync(new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative), body);

    private static async Task<Guid> CreateCategoryAsync(MerchantTestClient merchant)
    {
        var slug = $"cat-{Guid.NewGuid():N}"[..16];
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, isActive = true });
        response.EnsureSuccessStatusCode();

        var created = await response.Content.ReadFromJsonAsync<JsonElement>(_json);
        return created.GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateProductAsync(
        MerchantTestClient merchant,
        Guid categoryId,
        string name,
        decimal price,
        decimal? compareAt = null)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, compareAtPrice = compareAt, stock = 5, isActive = true });
        response.EnsureSuccessStatusCode();

        var created = await response.Content.ReadFromJsonAsync<JsonElement>(_json);
        return created.GetProperty("id").GetGuid();
    }

    private sealed record SampleDto(
        string ItemType,
        Guid ItemId,
        string Name,
        string AmountKind,
        decimal OldAmount,
        decimal NewAmount);

    private sealed record TotalsDto(int ItemCount, decimal BeforeTotal, decimal AfterTotal);

    private sealed record ResultDto(
        Guid TenantId,
        string FromCurrency,
        string TargetCurrency,
        string Mode,
        decimal EffectiveExchangeRate,
        decimal RoundingStep,
        int ProductCount,
        int ShippingMethodCount,
        int RoundedItems,
        List<SampleDto> Samples,
        TotalsDto ProductTotals,
        TotalsDto ShippingTotals,
        DateTimeOffset AppliedAt);
}
