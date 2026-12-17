using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Auth;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Staff;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// ADR-0002 end-to-end: the PATCH guard, preview/apply parity, deterministic rounding, the
/// double-submit precondition, KeepRawNumbers acknowledgement, owner-only authorization, and the
/// fact that a currency change never rewrites historical orders.
/// </summary>
public sealed class V021CurrencyTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V021CurrencyTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task Patch_WithDifferentCurrency_IsRefused_AndTheWholeBodyIsRejected()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98101);
        var originalName = $"Shop {merchant.Slug}";

        var response = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { name = "Renamed Shop", currency = "IRT" });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("currency_change_requires_conversion_endpoint", problem!.Code);

        // No partial PATCH: the name in the same body was not applied either.
        var shop = await merchant.Client.GetFromJsonAsync<ShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json);
        Assert.Equal(originalName, shop!.Name);
        Assert.Equal("IRR", shop.Currency);
    }

    [PostgresFact]
    public async Task Patch_WithTheCurrentCurrency_IsANoOp()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98102);
        var before = await merchant.Client.GetFromJsonAsync<ShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json);

        var response = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { currency = "IRR" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var after = await response.Content.ReadFromJsonAsync<ShopDto>(_json);
        Assert.Equal("IRR", after!.Currency);
        Assert.Equal(before!.UpdatedAt, after.UpdatedAt); // no write happened
    }

    [PostgresFact]
    public async Task Preview_ThenApply_IrRToIrt_ParityRoundingAndTotals()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98103);
        await CreateProductAsync(merchant, "Round down", price: 1234.50m);
        await CreateProductAsync(merchant, "Round up", price: 1235m);
        await CreateProductAsync(merchant, "Big", price: 999999m);
        await CreateShippingMethodAsync(merchant, price: 50000m, freeAbove: 100000m);

        var preview = await PostPreviewAsync(merchant, new
        {
            targetCurrency = "IRT",
            mode = "AutoFixedRatio",
        });

        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var before = await preview.Content.ReadFromJsonAsync<PreviewDto>(_json);
        Assert.NotNull(before);
        Assert.Equal("IRR", before!.FromCurrency);
        Assert.Equal("IRT", before.TargetCurrency);
        Assert.Equal(0.1m, before.EffectiveExchangeRate);
        Assert.Equal(1m, before.RoundingStep);
        Assert.Equal(3, before.ProductCount);
        Assert.Equal(1, before.ShippingMethodCount);
        Assert.Equal(3, before.RoundedItems);
        Assert.Equal(1002468.50m, before.ProductTotals.BeforeTotal);
        Assert.Equal(100247m, before.ProductTotals.AfterTotal);
        Assert.Equal(150000m, before.ShippingTotals.BeforeTotal);
        Assert.Equal(15000m, before.ShippingTotals.AfterTotal);
        Assert.Equal(3, before.Samples.Count);
        Assert.All(before.Samples, s => Assert.Equal("Product", s.ItemType));

        var apply = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRR",
            targetCurrency = "IRT",
            mode = "AutoFixedRatio",
        });

        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        var result = await apply.Content.ReadFromJsonAsync<ResultDto>(_json);
        Assert.NotNull(result);

        // Field-by-field parity between the confirmation and the write (C-04).
        Assert.Equal(before.FromCurrency, result!.FromCurrency);
        Assert.Equal(before.TargetCurrency, result.TargetCurrency);
        Assert.Equal(before.EffectiveExchangeRate, result.EffectiveExchangeRate);
        Assert.Equal(before.RoundingStep, result.RoundingStep);
        Assert.Equal(before.ProductCount, result.ProductCount);
        Assert.Equal(before.RoundedItems, result.RoundedItems);
        Assert.Equal(before.ProductTotals.AfterTotal, result.ProductTotals.AfterTotal);
        Assert.Equal(before.ShippingTotals.AfterTotal, result.ShippingTotals.AfterTotal);

        var shop = await merchant.Client.GetFromJsonAsync<ShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json);
        Assert.Equal("IRT", shop!.Currency);

        var products = await merchant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products?pageSize=50", UriKind.Relative), _json);
        var prices = products!.Items.Select(p => p.Price).OrderBy(p => p).ToList();
        Assert.Equal([123m, 124m, 100000m], prices);

        var shipping = await merchant.Client.GetFromJsonAsync<List<ShippingMethodDto>>(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative), _json);
        Assert.Equal(5000m, shipping![0].Price);
        Assert.Equal(10000m, shipping[0].FreeAboveAmount);
    }

    [PostgresFact]
    public async Task Apply_Twice_SecondCallIsStale_AndPricesAreConvertedOnce()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98104);
        await CreateProductAsync(merchant, "Single", price: 5000m);

        var body = new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" };

        var first = await PostChangeAsync(merchant, body);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);

        var second = await PostChangeAsync(merchant, body);
        Assert.Equal(HttpStatusCode.BadRequest, second.StatusCode);
        var problem = await second.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("currency_change_stale_preview", problem!.Code);

        var products = await merchant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products", UriKind.Relative), _json);
        Assert.Equal(500m, products!.Items.Single().Price); // 5000 -> 500, not 50
    }

    [PostgresFact]
    public async Task Apply_WithMismatchedFromCurrency_ReportsTheCurrentCurrency()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98105);
        await CreateProductAsync(merchant, "Anything", price: 1000m);

        var response = await PostChangeAsync(merchant, new
        {
            fromCurrency = "USD",
            targetCurrency = "IRT",
            mode = "AutoFixedRatio",
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("currency_change_stale_preview", problem!.Code);
        Assert.Equal("IRR", problem.CurrentCurrency);
    }

    [PostgresFact]
    public async Task KeepRawNumbers_RequiresAcknowledgement_AndNeverRounds()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98106);
        await CreateProductAsync(merchant, "Kept", price: 1250000m);

        var preview = await PostPreviewAsync(merchant, new
        {
            targetCurrency = "USD",
            mode = "KeepRawNumbers",
        });
        var previewDto = await preview.Content.ReadFromJsonAsync<PreviewDto>(_json);
        Assert.True(previewDto!.RequiresAcknowledgeNoConversion);
        Assert.Equal(0, previewDto.RoundedItems);
        Assert.Empty(previewDto.Samples);

        var refused = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRR",
            targetCurrency = "USD",
            mode = "KeepRawNumbers",
        });
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Equal(
            "acknowledge_no_conversion_required",
            (await refused.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);

        var applied = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRR",
            targetCurrency = "USD",
            mode = "KeepRawNumbers",
            acknowledgeNoConversion = true,
        });
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);

        var products = await merchant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri("/api/v1/merchant/products", UriKind.Relative), _json);
        Assert.Equal(1250000m, products!.Items.Single().Price); // label only
    }

    [PostgresFact]
    public async Task MerchantStaff_CannotPreviewOrApply()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98107);
        await CreateProductAsync(merchant, "Staff proof", price: 1000m);

        // v0.8.0-contract §4.1: authority is the TenantMember row, not the token's role claim, so the staff member below
        // is seeded as a real row holding the WHOLE catalogue — settings.write included — and must still be refused the
        // owner-only currency plane. A token-only staff (old world) is a different case, proven as `not_a_tenant_member`.
        string staffToken;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);

            var now = DateTimeOffset.UtcNow;
            var staff = new User
            {
                TelegramUserId = 981_000_000L + Random.Shared.Next(1_000, 999_999),
                FirstName = "Staff",
                CreatedAt = now,
                UpdatedAt = now,
            };
            db.Users.Add(staff);
            db.TenantMembers.Add(new TenantMember
            {
                TenantId = merchant.TenantId,
                UserId = staff.Id,
                Role = MemberRole.MerchantStaff,
                PermissionsJson = JsonSerializer.Serialize(PermissionCatalog.All),
                CreatedAt = now,
                UpdatedAt = now,
            });
            await db.SaveChangesAsync();

            var tokens = scope.ServiceProvider.GetRequiredService<IJwtTokenService>();
            (staffToken, _) = tokens.Issue(new AccessTokenClaims(
                staff.Id,
                TelegramUserId: staff.TelegramUserId,
                merchant.TenantId,
                "MerchantStaff"));
        }

        using var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", staffToken);

        var preview = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/currency-change-preview", UriKind.Relative),
            new { targetCurrency = "IRT", mode = "AutoFixedRatio" });
        Assert.Equal(HttpStatusCode.Forbidden, preview.StatusCode);
        Assert.Equal("permission_denied", (await preview.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);
        using (var problem = JsonDocument.Parse(await preview.Content.ReadAsStringAsync()))
        {
            Assert.Equal(
                "owner",
                problem.RootElement.GetProperty("details").GetProperty("required").GetString());
        }

        var apply = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" });
        Assert.Equal(HttpStatusCode.Forbidden, apply.StatusCode);
    }

    [PostgresFact]
    public async Task CurrencyChange_PreservesHistoricalOrderCurrency()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98108);
        var productId = await CreateProductAsync(merchant, "Snapshot", price: 1000m);

        using var customer = await CreateCustomerClientAsync(98180);
        using var orderRequest = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, quantity = 1 } },
                addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug),
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        orderRequest.Headers.Add("Idempotency-Key", $"snap-{Guid.NewGuid():N}");

        var placed = await customer.SendAsync(orderRequest);
        Assert.Equal(HttpStatusCode.Created, placed.StatusCode);
        var order = await placed.Content.ReadFromJsonAsync<OrderDto>(_json);
        Assert.Equal("IRR", order!.Currency);
        Assert.Equal(1000m, order.TotalAmount);

        var applied = await PostChangeAsync(merchant, new
        {
            fromCurrency = "IRR",
            targetCurrency = "IRT",
            mode = "AutoFixedRatio",
        });
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);

        // The historical order still reports the unit it was placed in…
        var reread = await customer.GetFromJsonAsync<OrderDto>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{order.Id}", UriKind.Relative), _json);
        Assert.Equal("IRR", reread!.Currency);
        Assert.Equal(1000m, reread.TotalAmount);

        // …while the catalogue moved to the new scale.
        var products = await customer.GetFromJsonAsync<PagedDto<StorefrontProductDto>>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative), _json);
        Assert.Equal(100m, products!.Items.Single().Price);
    }

    private static Task<HttpResponseMessage> PostPreviewAsync(MerchantTestClient merchant, object body) =>
        merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/currency-change-preview", UriKind.Relative),
            body);

    private static Task<HttpResponseMessage> PostChangeAsync(MerchantTestClient merchant, object body) =>
        merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            body);

    private async Task<HttpClient> CreateCustomerClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthTokenDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return client;
    }

    private static async Task<Guid> CreateProductAsync(MerchantTestClient merchant, string name, decimal price)
    {
        var categoryId = await CreateCategoryAsync(merchant);
        var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock = 5, isActive = true });
        response.EnsureSuccessStatusCode();

        var created = await response.Content.ReadFromJsonAsync<IdDto>(_json);
        return created!.Id;
    }

    private static async Task<Guid> CreateCategoryAsync(MerchantTestClient merchant)
    {
        var slug = $"cat-{Guid.NewGuid():N}"[..16];
        var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, isActive = true });
        response.EnsureSuccessStatusCode();

        var created = await response.Content.ReadFromJsonAsync<IdDto>(_json);
        return created!.Id;
    }

    private static async Task CreateShippingMethodAsync(MerchantTestClient merchant, decimal price, decimal? freeAbove)
    {
        var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative),
            new { name = "Post", price, freeAboveAmount = freeAbove, isActive = true });
        response.EnsureSuccessStatusCode();
    }

    private sealed record AuthTokenDto(string AccessToken);

    private sealed record IdDto(Guid Id);

    private sealed record ShopDto(string Name, string Currency, DateTimeOffset UpdatedAt);

    private sealed record ProductDto(Guid Id, decimal Price, string ShortId);

    private sealed record StorefrontProductDto(Guid Id, decimal Price);

    private sealed record ShippingMethodDto(Guid Id, decimal Price, decimal? FreeAboveAmount);

    private sealed record PagedDto<T>(List<T> Items, int Total);

    private sealed record SampleDto(
        string ItemType,
        Guid ItemId,
        string Name,
        string AmountKind,
        decimal OldAmount,
        decimal NewAmount);

    private sealed record TotalsDto(int ItemCount, decimal BeforeTotal, decimal AfterTotal);

    private sealed record PreviewDto(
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
        bool RequiresAcknowledgeNoConversion);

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

    private sealed record ProblemDto(string Code, string? CurrentCurrency);

    private sealed record OrderDto(Guid Id, string Currency, decimal TotalAmount);
}
