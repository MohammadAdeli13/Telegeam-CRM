using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §8.1 routes 1–8: the buyer wishlist. The heart is optimistic in the Mini App, so every
/// save must be idempotent, every route must be tenant-scoped, and «my shops» must never leak a closed shop.
/// </summary>
public sealed class V060WishlistTests
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task FavoriteProduct_SaveTwice_IsIdempotent_AndListedOnce()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910601);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کوله پشتی", stock: 5);
        var customer = await CreateCustomerClientAsync(factory, 920601);

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var post = await PostFavoriteProductAsync(customer, merchant.Slug, productId);
            Assert.Equal(HttpStatusCode.OK, post.StatusCode);
            Assert.True((await V040TestSupport.ReadJsonAsync(post)).GetProperty("isFavorite").GetBoolean());
        }

        using var list = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/favorites/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);

        var page = await V040TestSupport.ReadJsonAsync(list);
        Assert.Equal(1, page.GetProperty("total").GetInt32());
        var item = page.GetProperty("items").EnumerateArray().Single();
        Assert.Equal(productId, item.GetProperty("id").GetGuid());
        Assert.True(item.GetProperty("isFavorite").GetBoolean());
        Assert.Equal(productId, page.GetProperty("productIds").EnumerateArray().Single().GetGuid());
    }

    [PostgresFact]
    public async Task FavoriteProduct_RemoveTwice_IsIdempotent()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910602);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کلاه", stock: 3);
        var customer = await CreateCustomerClientAsync(factory, 920602);

        using (var add = await PostFavoriteProductAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, add.StatusCode);
        }

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var delete = await customer.DeleteAsync(
                new Uri($"/api/v1/storefront/{merchant.Slug}/favorites/products/{productId}", UriKind.Relative));
            Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
        }

        using var list = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/favorites/products", UriKind.Relative));
        Assert.Equal(0, (await V040TestSupport.ReadJsonAsync(list)).GetProperty("total").GetInt32());
    }

    [PostgresFact]
    public async Task FavoriteProducts_AreScopedToTheShopThatHeartedThem()
    {
        await using var factory = new CrmApiFactory();
        var shopA = await MerchantTestClient.CreateAsync(factory, 910603);
        var shopB = await MerchantTestClient.CreateAsync(factory, 910604);
        var productOfA = await V040TestSupport.SeedProductAsync(factory, shopA.TenantId, "کفش", stock: 2);
        await V040TestSupport.SeedProductAsync(factory, shopB.TenantId, "جوراب", stock: 2);
        var customer = await CreateCustomerClientAsync(factory, 920603);

        using (var add = await PostFavoriteProductAsync(customer, shopA.Slug, productOfA))
        {
            Assert.Equal(HttpStatusCode.OK, add.StatusCode);
        }

        using var listOfB = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{shopB.Slug}/favorites/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, listOfB.StatusCode);
        Assert.Equal(0, (await V040TestSupport.ReadJsonAsync(listOfB)).GetProperty("total").GetInt32());

        using var summaryOfB = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{shopB.Slug}/favorites/summary", UriKind.Relative));
        var summary = await V040TestSupport.ReadJsonAsync(summaryOfB);
        Assert.False(summary.GetProperty("isFavoriteShop").GetBoolean());
        Assert.Equal(0, summary.GetProperty("favoriteProductCount").GetInt32());
    }

    [PostgresFact]
    public async Task FavoriteProduct_OfAnotherShop_IsANotFound()
    {
        await using var factory = new CrmApiFactory();
        var shopA = await MerchantTestClient.CreateAsync(factory, 910605);
        var shopB = await MerchantTestClient.CreateAsync(factory, 910606);
        var productOfA = await V040TestSupport.SeedProductAsync(factory, shopA.TenantId, "عینک", stock: 2);
        var customer = await CreateCustomerClientAsync(factory, 920604);

        using var post = await PostFavoriteProductAsync(customer, shopB.Slug, productOfA);
        Assert.Equal(HttpStatusCode.NotFound, post.StatusCode);

        Assert.Equal(0, await CountFavoritesAsync(factory, shopB.TenantId));
        Assert.Equal(0, await CountFavoritesAsync(factory, shopA.TenantId));
    }

    [PostgresFact]
    public async Task FavoriteShop_SaveListRemove_AndSummary()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910607);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "دفتر", stock: 1);
        var customer = await CreateCustomerClientAsync(factory, 920605);

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var save = await customer.PostAsync(
                new Uri($"/api/v1/storefront/{merchant.Slug}/favorite", UriKind.Relative), content: null);
            Assert.Equal(HttpStatusCode.OK, save.StatusCode);
        }

        using (var add = await PostFavoriteProductAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, add.StatusCode);
        }

        using var summaryResponse = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/favorites/summary", UriKind.Relative));
        var summary = await V040TestSupport.ReadJsonAsync(summaryResponse);
        Assert.True(summary.GetProperty("isFavoriteShop").GetBoolean());
        Assert.Equal(1, summary.GetProperty("favoriteProductCount").GetInt32());

        using var shopsResponse = await customer.GetAsync(new Uri("/api/v1/customer/favorite-shops", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, shopsResponse.StatusCode);
        var shops = await V040TestSupport.ReadJsonAsync(shopsResponse);
        var saved = shops.GetProperty("items").EnumerateArray().Single();
        Assert.Equal(merchant.Slug, saved.GetProperty("slug").GetString());

        using var unsave = await customer.DeleteAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/favorite", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NoContent, unsave.StatusCode);

        using var afterResponse = await customer.GetAsync(new Uri("/api/v1/customer/favorite-shops", UriKind.Relative));
        Assert.Empty((await V040TestSupport.ReadJsonAsync(afterResponse)).GetProperty("items").EnumerateArray());
    }

    [PostgresFact]
    public async Task FavoriteShops_ExcludeDeactivatedShop()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910608);
        var customer = await CreateCustomerClientAsync(factory, 920606);

        using (var save = await customer.PostAsync(
                   new Uri($"/api/v1/storefront/{merchant.Slug}/favorite", UriKind.Relative), content: null))
        {
            Assert.Equal(HttpStatusCode.OK, save.StatusCode);
        }

        await DeactivateShopAsync(factory, merchant.TenantId);

        using var shopsResponse = await customer.GetAsync(new Uri("/api/v1/customer/favorite-shops", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, shopsResponse.StatusCode);
        Assert.Empty((await V040TestSupport.ReadJsonAsync(shopsResponse)).GetProperty("items").EnumerateArray());
    }

    [PostgresFact]
    public async Task FavoriteProducts_BeyondTheQuota_Return429()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910609);
        const long buyerTelegramId = 920607;
        var customer = await CreateCustomerClientAsync(factory, buyerTelegramId);
        var extraProduct = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "محصول مازاد", stock: 1);

        await FillWishlistAsync(factory, merchant.TenantId, buyerTelegramId, count: 500);

        using var post = await PostFavoriteProductAsync(customer, merchant.Slug, extraProduct);
        Assert.Equal(HttpStatusCode.TooManyRequests, post.StatusCode);

        var problem = await V040TestSupport.ReadJsonAsync(post);
        Assert.Equal("favorite_limit_reached", problem.GetProperty("code").GetString());
    }

    private static Task<HttpResponseMessage> PostFavoriteProductAsync(
        HttpClient customer,
        string shopSlug,
        Guid productId) =>
        customer.PostAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/favorites/products/{productId}", UriKind.Relative),
            content: null);

    private static async Task<HttpClient> CreateCustomerClientAsync(CrmApiFactory factory, long telegramUserId)
    {
        var client = factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return client;
    }

    private static async Task<int> CountFavoritesAsync(CrmApiFactory factory, Guid tenantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.CustomerFavoriteProducts.CountAsync();
    }

    private static async Task DeactivateShopAsync(CrmApiFactory factory, Guid tenantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var tenant = await db.Tenants.FirstAsync(t => t.Id == tenantId);
        tenant.IsActive = false;
        await db.SaveChangesAsync();
    }

    /// <summary>
    /// Pre-fills the buyer's wishlist up to <paramref name="count"/> with real rows (the quota is enforced on
    /// the insert, so the fixture has to be honest about both the products and the hearts).
    /// </summary>
    private static async Task FillWishlistAsync(
        CrmApiFactory factory,
        Guid tenantId,
        long buyerTelegramId,
        int count)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var userId = await db.Users.Where(u => u.TelegramUserId == buyerTelegramId).Select(u => u.Id).FirstAsync();
        var now = DateTimeOffset.UtcNow;

        var category = new Category
        {
            TenantId = tenantId,
            Name = "quota fixture",
            Slug = $"quota-{Guid.NewGuid():N}"[..20],
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Categories.Add(category);
        await db.SaveChangesAsync();

        var products = Enumerable.Range(0, count)
            .Select(index => new Product
            {
                TenantId = tenantId,
                CategoryId = category.Id,
                Name = $"محصول {index}",
                Price = 10m,
                Stock = 1,
                CreatedAt = now,
                UpdatedAt = now,
            })
            .ToList();

        db.Products.AddRange(products);
        await db.SaveChangesAsync();

        db.CustomerFavoriteProducts.AddRange(products.Select(product => new CustomerFavoriteProduct
        {
            TenantId = tenantId,
            UserId = userId,
            ProductId = product.Id,
            CreatedAtUtc = now,
            CreatedAt = now,
            UpdatedAt = now,
        }));

        await db.SaveChangesAsync();
    }

    private sealed record AuthDto(string AccessToken, DateTimeOffset ExpiresAt);
}
