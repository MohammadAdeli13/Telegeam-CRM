using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Telegram;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §7.2: the monotonic seller alert machine behind <c>Product.LowStockAlertState</c>.
/// Threshold 3, driven through the real merchant stock endpoint so the assertions cover the hook, the ledger and
/// the outbox in one transaction. Every count is read back from PostgreSQL, never inferred from the response.
/// </summary>
public sealed class V060LowStockStateTests
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task EachCrossing_ProducesExactlyOneAlert_AndATopUpReArmsTheMachine()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910801);
        await SetThresholdAsync(factory, merchant.TenantId, threshold: 3);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "لپ‌تاپ", stock: 0);
        var customer = await CreateCustomerClientAsync(factory, 920801);

        // Start at zero so a buyer can subscribe. The 0 → 4 restock is contract §7.2 row 1 (waiter told, state
        // back to None) and must not consume the low-stock crossing that follows.
        using (var subscribe = await customer.PostAsync(
                   new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock", UriKind.Relative),
                   content: null))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        await SetStockAsync(merchant, productId, target: 4);
        Assert.Equal(
            ProductLowStockAlertState.None,
            await AlertStateAsync(factory, merchant.TenantId, productId));
        Assert.Equal(0, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));

        // 4 → 3 crosses into the 1..threshold band while the state is None: exactly one low alert (§7.2 row 3).
        await AdjustAsync(merchant, productId, delta: -1);
        Assert.Equal(1, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));
        Assert.Equal(
            ProductLowStockAlertState.LowNotified,
            await AlertStateAsync(factory, merchant.TenantId, productId));

        // 3 → 2 stays inside the band while LowNotified, so the anti-spam guard holds.
        await AdjustAsync(merchant, productId, delta: -1);
        Assert.Equal(1, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));
        Assert.Equal(2, await V040TestSupport.StockOfAsync(merchant, productId));

        // 2 → 0 is the out-of-stock crossing: one message, state advances monotonically.
        await AdjustAsync(merchant, productId, delta: -2);
        Assert.Equal(1, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.OutOfStockAlert));
        Assert.Equal(
            ProductLowStockAlertState.OutOfStockNotified,
            await AlertStateAsync(factory, merchant.TenantId, productId));

        var outOfStockPayload = await LastPayloadAsync(factory, merchant.TenantId, OutboxEventTypes.OutOfStockAlert);
        Assert.Equal(productId, outOfStockPayload.GetProperty("productId").GetGuid());
        Assert.Equal(0, outOfStockPayload.GetProperty("stock").GetInt32());
        Assert.Equal(3, outOfStockPayload.GetProperty("threshold").GetInt32());
        Assert.Equal(
            await PendingWaiterCountAsync(factory, merchant.TenantId, productId),
            outOfStockPayload.GetProperty("backInStockWaiterCount").GetInt32());

        // A top-up above the threshold re-arms the machine…
        await SetStockAsync(merchant, productId, target: 6);
        Assert.Equal(
            ProductLowStockAlertState.None,
            await AlertStateAsync(factory, merchant.TenantId, productId));

        // …so the next downward crossing alerts again — exactly once more.
        await AdjustAsync(merchant, productId, delta: -3);
        Assert.Equal(2, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));
        Assert.Equal(
            ProductLowStockAlertState.LowNotified,
            await AlertStateAsync(factory, merchant.TenantId, productId));

        // Repeated downward edits inside the band must not duplicate the low alert.
        await AdjustAsync(merchant, productId, delta: -1);
        await AdjustAsync(merchant, productId, delta: -1);
        Assert.Equal(2, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));
    }

    [PostgresFact]
    public async Task RestockBelowTheThreshold_StillReArmsTheMachine()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910802);
        await SetThresholdAsync(factory, merchant.TenantId, threshold: 3);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کیبورد", stock: 1);

        await AdjustAsync(merchant, productId, delta: -1);
        Assert.Equal(1, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.OutOfStockAlert));

        // Contract §7.2 row 1: a 0 → >0 restock resets the state even when the new level is still under the
        // threshold — the machine is re-armed, and nothing new is sent until the next downward crossing.
        await SetStockAsync(merchant, productId, target: 2);
        Assert.Equal(
            ProductLowStockAlertState.None,
            await AlertStateAsync(factory, merchant.TenantId, productId));
        Assert.Equal(0, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));
        Assert.Equal(1, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.OutOfStockAlert));
    }

    [PostgresFact]
    public async Task ZeroThreshold_DisablesEveryAlert()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910803);
        await SetThresholdAsync(factory, merchant.TenantId, threshold: 0);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "پرینتر", stock: 4);

        await AdjustAsync(merchant, productId, delta: -4);

        Assert.Equal(0, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.LowStockAlert));
        Assert.Equal(0, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.OutOfStockAlert));
        Assert.Equal(
            ProductLowStockAlertState.None,
            await AlertStateAsync(factory, merchant.TenantId, productId));
    }

    [PostgresFact]
    public async Task OutOfStockAlert_ReachesTheOwnerAsAUrlButton_AndTheRowIsDrained()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 910804);
        await SetThresholdAsync(factory, merchant.TenantId, threshold: 2);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "هدفون", stock: 2);

        await AdjustAsync(merchant, productId, delta: -2);
        Assert.Equal(1, await OutboxCountAsync(factory, merchant.TenantId, OutboxEventTypes.OutOfStockAlert));

        // v0.6.2 §1 — production dropped exactly this DM: the owner alert wrapped the shop deep link in web_app.url and
        // the Bot API answered «400 BUTTON_URL_INVALID», so the outbox row burned its budget and the seller never heard
        // about the sold-out product. The fake rejects a non-https button the way the wire does, so a regression throws
        // here instead of silently marking the row sent.
        await DrainOutboxAsync(factory);

        var ownerMessages = factory.TelegramSender.Messages.Where(message => message.ChatId == 910804).ToArray();
        Assert.NotEmpty(ownerMessages);
        Assert.All(
            ownerMessages,
            message =>
            {
                Assert.Equal("مدیریت محصول", message.ButtonText);
                Assert.NotNull(message.ButtonUrl);
                Assert.StartsWith("https://t.me/", message.ButtonUrl, StringComparison.Ordinal);
                Assert.EndsWith($"?startapp=shop_{merchant.Slug}", message.ButtonUrl, StringComparison.Ordinal);
            });

        var outOfStockDm = Assert.Single(
            ownerMessages,
            message => message.Text.Contains("ناموجود", StringComparison.Ordinal));
        Assert.Contains("هدفون", outOfStockDm.Text, StringComparison.Ordinal);
    }

    private static async Task<int> DrainOutboxAsync(CrmApiFactory factory)
    {
        var processor = factory.Services.GetRequiredService<OutboxProcessor>();
        var delivered = 0;
        int batch;
        while ((batch = await processor.ProcessBatchAsync()) > 0)
        {
            delivered += batch;
        }

        return delivered;
    }

    private static async Task<int> PendingWaiterCountAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.BackInStockSubscriptions
            .CountAsync(row => row.ProductId == productId && row.NotifiedAtUtc == null);
    }

    private static Task SetStockAsync(MerchantTestClient merchant, Guid productId, int target) =>
        AdjustToAsync(merchant, productId, target);

    private static async Task AdjustToAsync(MerchantTestClient merchant, Guid productId, int target)
    {
        var current = await V040TestSupport.StockOfAsync(merchant, productId);
        await AdjustAsync(merchant, productId, delta: target - current);
    }

    private static async Task AdjustAsync(MerchantTestClient merchant, Guid productId, int delta)
    {
        if (delta == 0)
        {
            return;
        }

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/stock-adjust", UriKind.Relative),
            new { delta, reason = "v0.6.0 low-stock test" });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"stock adjust failed: {await V040TestSupport.DescribeAsync(response)}");
    }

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

    private static async Task SetThresholdAsync(CrmApiFactory factory, Guid tenantId, int threshold)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var tenant = await db.Tenants.FirstAsync(row => row.Id == tenantId);
        tenant.LowStockThreshold = threshold;
        await db.SaveChangesAsync();
    }

    private static async Task<ProductLowStockAlertState> AlertStateAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.Products
            .Where(row => row.Id == productId)
            .Select(row => row.LowStockAlertState)
            .FirstAsync();
    }

    private static async Task<int> OutboxCountAsync(CrmApiFactory factory, Guid tenantId, string type)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.OutboxMessages.CountAsync(message => message.Type == type);
    }

    private static async Task<JsonElement> LastPayloadAsync(CrmApiFactory factory, Guid tenantId, string type)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var payload = await db.OutboxMessages
            .Where(message => message.Type == type)
            .OrderByDescending(message => message.CreatedAt)
            .Select(message => message.Payload)
            .FirstAsync();
        return JsonSerializer.Deserialize<JsonElement>(payload);
    }

    private sealed record AuthDto(string AccessToken, DateTimeOffset ExpiresAt);
}
