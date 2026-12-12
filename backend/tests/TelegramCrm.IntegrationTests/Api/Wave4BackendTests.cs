using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Wave 4 backend contract.
/// </summary>
/// <remarks>
/// W4-2 — <c>ShippingMethod.RequiresAddress</c> is a NOT NULL boolean with a database DEFAULT of
/// <c>true</c>: the merchant create/patch surface and the public storefront both expose it, and an order
/// whose shipping method requires an address is refused with <c>400 delivery_address_required</c> before the
/// transaction opens (no stock decrement, no order row). A digital method (<c>requiresAddress: false</c>)
/// places the same order without an address.
/// W4-6 — a merchant-entered custom key reaches the anonymous storefront payload as a normalized
/// <c>instagram</c> field with the exact value.
/// </remarks>
public sealed class Wave4BackendTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public Wave4BackendTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task ShippingMethod_RequiresAddress_RoundTripsThroughTheStorefront()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94001);

        // Created as a digital method.
        var created = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative),
            new { name = "تحویل فوری", price = 0m, requiresAddress = false, isActive = true });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var method = await created.Content.ReadFromJsonAsync<ShippingMethodDto>(_json);
        Assert.False(method!.RequiresAddress);

        var storefront = await GetStorefrontMethodsAsync(merchant.Slug);
        Assert.False(Assert.Single(storefront).RequiresAddress);

        // A patch that omits the field leaves it untouched.
        var pricePatch = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/shipping-methods/{method.Id}", UriKind.Relative),
            new { price = 12000m });
        Assert.Equal(HttpStatusCode.OK, pricePatch.StatusCode);
        Assert.False((await pricePatch.Content.ReadFromJsonAsync<ShippingMethodDto>(_json))!.RequiresAddress);
        Assert.False(Assert.Single(await GetStorefrontMethodsAsync(merchant.Slug)).RequiresAddress);

        // An explicit patch flips it back to a physical method.
        var addressPatch = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/shipping-methods/{method.Id}", UriKind.Relative),
            new { requiresAddress = true });
        Assert.Equal(HttpStatusCode.OK, addressPatch.StatusCode);
        Assert.True((await addressPatch.Content.ReadFromJsonAsync<ShippingMethodDto>(_json))!.RequiresAddress);
        Assert.True(Assert.Single(await GetStorefrontMethodsAsync(merchant.Slug)).RequiresAddress);
    }

    [PostgresFact]
    public async Task ShippingMethod_InsertedWithoutTheColumn_UsesTheDatabaseDefaultTrue()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94002);
        var methodId = Guid.NewGuid();

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

            // A row shaped exactly like a pre-migration insert: the RequiresAddress column is not mentioned,
            // so only ADD COLUMN ... NOT NULL DEFAULT true can give it a value.
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "ShippingMethods"
                    ("Id", "TenantId", "Name", "Description", "Price", "FreeAboveAmount", "IsPayAtDestination",
                     "EstimatedDaysText", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES
                    ({methodId}, {merchant.TenantId}, {"پست پیشتاز"}, NULL, {50000m}, NULL, false,
                     NULL, 0, true, now(), now())
                """);

            var columnDefault = await db.Database
                .SqlQueryRaw<string>(
                    "SELECT column_default AS \"Value\" FROM information_schema.columns " +
                    "WHERE table_name = 'ShippingMethods' AND column_name = 'RequiresAddress'")
                .SingleAsync();

            Assert.Equal("true", columnDefault);
        }

        var readBack = await merchant.Client.GetFromJsonAsync<ShippingMethodDto>(
            new Uri($"/api/v1/merchant/shipping-methods/{methodId}", UriKind.Relative), _json);

        Assert.True(readBack!.RequiresAddress);
    }

    [PostgresFact]
    public async Task Order_PhysicalShippingWithoutAddress_IsRejected_AndCreatesNoOrder()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94003);
        var productId = await CreateProductAsync(merchant, "کوله", price: 100000m, stock: 5);

        var method = await CreateShippingMethodAsync(merchant, "پست پیشتاز", requiresAddress: true);
        using var customer = await CreateCustomerClientAsync(94031);

        var ordersBefore = await CountOrdersAsync(merchant.TenantId);

        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, quantity = 2 } },
                shippingMethodId = method.Id,
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        request.Headers.Add("Idempotency-Key", $"w4-physical-{Guid.NewGuid():N}");

        var response = await customer.SendAsync(request);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("delivery_address_required", problem!.Code);

        Assert.Equal(ordersBefore, await CountOrdersAsync(merchant.TenantId));
        Assert.Equal(5, await GetProductStockAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task Order_DigitalShippingWithoutAddress_IsPlaced()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94004);
        var productId = await CreateProductAsync(merchant, "اشتراک دیجیتال", price: 50000m, stock: 5);

        var method = await CreateShippingMethodAsync(merchant, "تحویل فوری", requiresAddress: false);
        using var customer = await CreateCustomerClientAsync(94041);

        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, quantity = 1 } },
                shippingMethodId = method.Id,
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        request.Headers.Add("Idempotency-Key", $"w4-digital-{Guid.NewGuid():N}");

        var response = await customer.SendAsync(request);

        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Digital order failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        var order = await response.Content.ReadFromJsonAsync<OrderDetailDto>(_json);
        Assert.Equal(method.Name, order!.ShippingMethodNameSnapshot);
        Assert.Equal(1, await CountOrdersAsync(merchant.TenantId));
        Assert.Equal(4, await GetProductStockAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task Settings_InstagramKey_ReachesTheAnonymousStorefrontPayload()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94005);

        // W4-6 owned this as a custom key; from W6-8 `instagram` is a structured contact channel, so the same
        // merchant input must land in the dedicated field and never be repeated as a custom field.
        foreach (var typedKey in new[] { "instagram", " Instagram " })
        {
            var put = await merchant.Client.PutAsJsonAsync(
                new Uri("/api/v1/merchant/settings", UriKind.Relative),
                new
                {
                    settings = new[]
                    {
                        new { key = typedKey, value = JsonSerializer.Serialize("https://instagram.com/noor") },
                        new { key = "warranty", value = JsonSerializer.Serialize("۱۲ ماه") },
                    },
                });
            Assert.Equal(HttpStatusCode.OK, put.StatusCode);

            var shop = await GetShopAsync(merchant.Slug);
            Assert.Equal("https://instagram.com/noor", shop.Instagram);

            var field = Assert.Single(shop.CustomFields);
            Assert.Equal("warranty", field.Key);
        }
    }

    private async Task<IReadOnlyList<ShippingMethodDto>> GetStorefrontMethodsAsync(string slug)
    {
        using var anonymous = _factory.CreateClient();
        var methods = await anonymous.GetFromJsonAsync<List<ShippingMethodDto>>(
            new Uri($"/api/v1/storefront/{slug}/shipping-methods", UriKind.Relative), _json);

        return methods!;
    }

    private async Task<ShopDto> GetShopAsync(string slug)
    {
        using var anonymous = _factory.CreateClient();
        var response = await anonymous.GetAsync(new Uri($"/api/v1/storefront/{slug}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        return (await response.Content.ReadFromJsonAsync<ShopDto>(_json))!;
    }

    private static async Task<ShippingMethodDto> CreateShippingMethodAsync(
        MerchantTestClient merchant,
        string name,
        bool requiresAddress)
    {
        var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative),
            new { name, price = 0m, requiresAddress, isActive = true });

        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Shipping method creation failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return (await response.Content.ReadFromJsonAsync<ShippingMethodDto>(_json))!;
    }

    private async Task<HttpClient> CreateCustomerClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);

        return client;
    }

    private async Task<int> CountOrdersAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.Orders
            .IgnoreQueryFilters()
            .CountAsync(o => o.TenantId == tenantId);
    }

    private static async Task<Guid> CreateProductAsync(
        MerchantTestClient merchant,
        string name,
        decimal price,
        int stock)
    {
        var catSlug = $"cat-{Guid.NewGuid():N}"[..16];
        var catResp = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = catSlug, slug = catSlug, isActive = true });
        catResp.EnsureSuccessStatusCode();
        var cat = await catResp.Content.ReadFromJsonAsync<IdDto>(_json);

        var prodResp = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = cat!.Id, name, nameEn = name, price, stock, isActive = true });
        prodResp.EnsureSuccessStatusCode();
        var prod = await prodResp.Content.ReadFromJsonAsync<IdDto>(_json);
        return prod!.Id;
    }

    private static async Task<int> GetProductStockAsync(MerchantTestClient merchant, Guid productId)
    {
        var product = await merchant.Client.GetFromJsonAsync<ProductStockDto>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative), _json);
        return product!.Stock;
    }

    private sealed record AuthDto(string AccessToken);

    private sealed record IdDto(Guid Id);

    private sealed record ProductStockDto(Guid Id, int Stock);

    private sealed record ShippingMethodDto(
        Guid Id,
        string Name,
        decimal Price,
        bool IsPayAtDestination,
        bool RequiresAddress);

    private sealed record ShopDto(string Slug, string? Instagram, List<CustomFieldDto> CustomFields);

    private sealed record CustomFieldDto(string Key, string Value);

    private sealed record ProblemDto(string? Code);

    private sealed record OrderDetailDto(Guid Id, string? ShippingMethodNameSnapshot);
}
