using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §7.2 / §8.1 routes 9–11: «خبرم کن موجود شد». A subscription is intent only; the message is
/// fired by the stock hook inside the very transaction that restocks the product, which is what makes
/// «exactly once per subscriber» (AC-13) true even when two merchants restock at the same time.
/// </summary>
public sealed class V060BackInStockTests
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task Subscribe_WhileOutOfStock_IsIdempotent_AndCreatesOnePendingRow()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910701);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کابل", stock: 0);
        var customer = await CreateCustomerClientAsync(factory, 920701);

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var post = await SubscribeAsync(customer, merchant.Slug, productId);
            Assert.Equal(HttpStatusCode.OK, post.StatusCode);
            Assert.True((await V040TestSupport.ReadJsonAsync(post)).GetProperty("subscribed").GetBoolean());
        }

        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        using var status = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock", UriKind.Relative));
        Assert.True((await V040TestSupport.ReadJsonAsync(status)).GetProperty("subscribed").GetBoolean());
    }

    [PostgresFact]
    public async Task Subscribe_WhileInStock_IsAConflict()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910702);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "شارژر", stock: 4);
        var customer = await CreateCustomerClientAsync(factory, 920702);

        using var post = await SubscribeAsync(customer, merchant.Slug, productId);
        Assert.Equal(HttpStatusCode.Conflict, post.StatusCode);
        Assert.Equal("product_in_stock", (await V040TestSupport.ReadJsonAsync(post)).GetProperty("code").GetString());
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    [PostgresFact]
    public async Task Subscribe_OfAnotherShopsProduct_IsANotFound()
    {
        await using var factory = new CrmApiFactory();
        var shopA = await MerchantTestClient.CreateAsync(factory, 910703);
        var shopB = await MerchantTestClient.CreateAsync(factory, 910704);
        var productOfA = await V040TestSupport.SeedProductAsync(factory, shopA.TenantId, "هدفون", stock: 0);
        var customer = await CreateCustomerClientAsync(factory, 920703);

        using var post = await SubscribeAsync(customer, shopB.Slug, productOfA);
        Assert.Equal(HttpStatusCode.NotFound, post.StatusCode);
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, shopA.TenantId, productOfA));
    }

    [PostgresFact]
    public async Task Restock_NotifiesEachSubscriberExactlyOnce_AndAMagnitudeOnlyRestockDoesNotRepeat()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910705);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "پاوربانک", stock: 0);
        var first = await CreateCustomerClientAsync(factory, 920704);
        var second = await CreateCustomerClientAsync(factory, 920705);

        foreach (var customer in new[] { first, second })
        {
            using var post = await SubscribeAsync(customer, merchant.Slug, productId);
            Assert.Equal(HttpStatusCode.OK, post.StatusCode);
        }

        Assert.Equal(2, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        Assert.Equal(2, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.BackInStockAvailable));
        Assert.Equal(5, await V040TestSupport.StockOfAsync(merchant, productId));
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // Drain again and refill: the two earlier subscribers were already told, so nothing may be re-sent.
        using (var drain = await AdjustStockAsync(merchant, productId, delta: -5))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var refill = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, refill.StatusCode);
        }

        Assert.Equal(2, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.BackInStockAvailable));
    }

    /// <summary>
    /// ADR-0020 D4 / §7.3: a delisted product is refused as <c>422 product_not_available</c>, never as the 409
    /// <c>product_in_stock</c>. «It is in stock» and «the shop took it down» are different answers — reading the
    /// delisting as a stock conflict would make the client render «موجود است» for something nobody can buy.
    /// </summary>
    [PostgresFact]
    public async Task Subscribe_OfADelistedProduct_IsA422ProductNotAvailable()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910707);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کیف چرم", stock: 0);
        var customer = await CreateCustomerClientAsync(factory, 920707);

        using (var delist = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new { isActive = false, globalCategoryId = TestLeaves.Other }))
        {
            Assert.Equal(HttpStatusCode.OK, delist.StatusCode);
        }

        using var post = await SubscribeAsync(customer, merchant.Slug, productId);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, post.StatusCode);
        Assert.Equal(
            "product_not_available",
            (await V040TestSupport.ReadJsonAsync(post)).GetProperty("code").GetString());
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    [PostgresFact]
    public async Task Unsubscribe_RemovesThePendingRow_AndStaysASuccess()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910706);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "موس", stock: 0);
        var customer = await CreateCustomerClientAsync(factory, 920706);

        using (var post = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, post.StatusCode);
        }

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var delete = await customer.DeleteAsync(
                new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock", UriKind.Relative));
            Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
        }

        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        using var status = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock", UriKind.Relative));
        Assert.False((await V040TestSupport.ReadJsonAsync(status)).GetProperty("subscribed").GetBoolean());
    }

    private static Task<HttpResponseMessage> SubscribeAsync(HttpClient customer, string shopSlug, Guid productId) =>
        customer.PostAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/products/{productId}/back-in-stock", UriKind.Relative),
            content: null);

    private static Task<HttpResponseMessage> AdjustStockAsync(MerchantTestClient merchant, Guid productId, int delta) =>
        merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/stock-adjust", UriKind.Relative),
            new { delta, reason = "v0.6.0 test" });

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

    private static async Task<int> PendingSubscriptionCountAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.BackInStockSubscriptions
            .CountAsync(row => row.ProductId == productId && row.NotifiedAtUtc == null);
    }

    private static async Task<int> OutboxCountAsync(CrmApiFactory factory, Guid tenantId, string type)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.OutboxMessages.CountAsync(message => message.Type == type);
    }

    private sealed record AuthDto(string AccessToken, DateTimeOffset ExpiresAt);
}
