using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Telegram;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Storefront;

/// <summary>
/// LANE BE-2 / v0.4.0 QA sweep §1.2.1: «خبرم کن موجود شد» must reach the waiting customer exactly once, from every
/// path that can move a product out of zero. The subscription row, the 0 → &gt;0 trigger and the outbox insert are
/// already proven for the stock-adjust path by <c>V060BackInStockTests</c>; these tests close the gaps that the QA
/// sweep actually hit — the two other restock paths (order restore, digital-pool sync) and the delivery leg itself,
/// where the queued payload has to reach <c>ITelegramBotSender</c> addressed to a real chat id.
/// </summary>
public sealed class BackInStockNotificationTests
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task MerchantRestock_QueuesOneReminder_AddressedToTheSubscribersChat_AndDeliversIt()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950101);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "پاوربانک", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950102);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        var reminders = await QueuedRemindersAsync(factory, merchant.TenantId);
        var reminder = Assert.Single(reminders);
        Assert.Equal(productId, reminder.ProductId);
        Assert.Equal(950102, reminder.CustomerTelegramUserId);
        Assert.False(string.IsNullOrWhiteSpace(reminder.ProductName));
        Assert.False(string.IsNullOrWhiteSpace(reminder.ShopSlug));

        var delivered = await DrainOutboxAsync(factory);
        Assert.True(delivered >= 1);

        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950102 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));

        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    [PostgresFact]
    public async Task OrderRestore_RestockFromZero_QueuesTheReminderToo()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950111);
        await V060DigitalTestSupport.EnableCardToCardAsync(merchant);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "کتاب چاپی", 120_000m, stock: 1);

        using var buyer = await CreateCustomerAsync(factory, 950112);
        var order = await V060DigitalTestSupport.PlaceCardToCardOrderAsync(buyer, merchant.Slug, productId, quantity: 1);
        Assert.Equal(0, await V040TestSupport.StockOfAsync(merchant, productId));

        using var waiter = await CreateCustomerAsync(factory, 950113);
        using (var subscribe = await SubscribeAsync(waiter, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        // Cancelling restores the reserved unit: 0 → 1 through the order ledger, not the merchant sheet.
        using (var cancel = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/orders/{order.Id}/status", UriKind.Relative),
                   new { status = "Cancelled", reason = "be-2" }))
        {
            Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);
        }

        Assert.Equal(1, await V040TestSupport.StockOfAsync(merchant, productId));

        var reminders = await QueuedRemindersAsync(factory, merchant.TenantId);
        var reminder = Assert.Single(reminders);
        Assert.Equal(950113, reminder.CustomerTelegramUserId);

        await DrainOutboxAsync(factory);
        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950113 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    [PostgresFact]
    public async Task DigitalCodePoolSync_RestockFromZero_QueuesTheReminder()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950121);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "لایسنس نرم‌افزار", 90_000m, stock: 0);
        await V060DigitalTestSupport.ConfigureAsync(merchant, productId, syncStockWithCodePool: true);

        using var customer = await CreateCustomerAsync(factory, 950122);
        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        await V060DigitalTestSupport.AddCodesAsync(merchant, productId, "POOL-0001", "POOL-0002");
        Assert.Equal(2, await V060DigitalTestSupport.GetStockAsync(merchant, productId));

        var reminders = await QueuedRemindersAsync(factory, merchant.TenantId);
        var reminder = Assert.Single(reminders);
        Assert.Equal(950122, reminder.CustomerTelegramUserId);

        await DrainOutboxAsync(factory);
        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950122 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
    }

    /// <summary>
    /// v0.4.0 QA sweep §1.2 happy path, driven through the service instead of an endpoint: the 0 → &gt;0 trigger itself
    /// must queue exactly one reminder for the one waiter, and that payload must reach the waiter's chat. Anchoring the
    /// transition in <c>IStockLifecycleService</c> is what proves the hook and not the HTTP layer.
    /// </summary>
    [PostgresFact]
    public async Task StockLifecycleRestock_QueuesExactlyOneReminderForTheSubscriber_AndDeliversOneMessage()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950141);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "دفتر یادداشت", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950142);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        // Exactly what a caller inside the stock write does: set the number, ask the service to classify the change,
        // then let that caller's SaveChanges commit the product row and the outbox row together.
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var product = await db.Products.SingleAsync(row => row.Id == productId);
            product.Stock = 4;
            await scope.ServiceProvider
                .GetRequiredService<IStockLifecycleService>()
                .TrackChangeAsync(
                    productId,
                    previousStock: 0,
                    newStock: 4,
                    StockMovementSource.ManualAdjustment,
                    CancellationToken.None);
            await db.SaveChangesAsync();
        }

        var reminder = Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal(productId, reminder.ProductId);
        Assert.Equal(950142, reminder.CustomerTelegramUserId);

        await DrainOutboxAsync(factory);

        var message = Assert.Single(factory.TelegramSender.Messages, item => item.ChatId == 950142);
        Assert.Contains("دوباره موجود شد", message.Text, StringComparison.Ordinal);
    }

    /// <summary>
    /// The regression the QA sweep found the hard way: when the DM cannot be sent, the producer has already stamped
    /// <c>NotifiedAtUtc</c> (so a second restock cannot queue a duplicate), and before this lane nothing ever handed that
    /// claim back. The customer was silently «notified» forever and could not even re-subscribe. Here the send fails until
    /// the outbox retry budget is gone; the waiter must end up pending again, and the next restock must notify for real.
    /// </summary>
    [PostgresFact]
    public async Task FailedReminderDelivery_LeavesTheWaiterPending_SoALaterRestockNotifiesAgain()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950131);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "چراغ قوه", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950132);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        factory.TelegramSender.DirectMessageFailure = _ => new DomainException(
            "channel_send_failed",
            "Internal Server Error from the Bot API");

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        await BurnOutboxAsync(factory);

        var burned = await SingleReminderRowAsync(factory, merchant.TenantId);
        Assert.NotNull(burned.LastError);
        Assert.True(burned.Attempts >= 2, $"the message must have been retried, attempts={burned.Attempts}");
        Assert.Empty(factory.TelegramSender.Messages);

        // The whole point: the claim was handed back, so the customer is «waiting» again instead of «notified».
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.Equal(0, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // A later raise delivers for real.
        factory.TelegramSender.DirectMessageFailure = null;
        using (var drain = await AdjustStockAsync(merchant, productId, delta: -5))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var raise = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, raise.StatusCode);
        }

        await DrainOutboxAsync(factory);
        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950132 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    /// <summary>
    /// ADR-0020 D4: a payload with no usable chat id is a <em>failure with a reason</em>, never a silent success. Before
    /// the fix the dispatcher simply returned, the message was marked delivered, and the waiter stayed burned.
    /// </summary>
    [PostgresFact]
    public async Task ReminderWithoutAChatId_IsReportedAsAFailure_AndReturnsTheWaiter()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950141);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "پنکه رومیزی", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950142);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        // A customer whose session carries no Telegram id (dev-auth / a legacy row) leaves 0 on the subscription.
        await SetSubscriptionTelegramUserIdAsync(factory, merchant.TenantId, productId, telegramUserId: 0);

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        await DrainOutboxAsync(factory);

        var row = await SingleReminderRowAsync(factory, merchant.TenantId);
        Assert.Equal("back_in_stock_no_chat", row.LastError);
        Assert.NotNull(row.ProcessedAt);
        Assert.Empty(factory.TelegramSender.Messages);
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // Once the chat id is usable, the next raise reaches the customer: the waiter was not lost.
        await SetSubscriptionTelegramUserIdAsync(factory, merchant.TenantId, productId, telegramUserId: 950142);
        using (var drain = await AdjustStockAsync(merchant, productId, delta: -5))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var raise = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, raise.StatusCode);
        }

        await DrainOutboxAsync(factory);
        Assert.Contains(factory.TelegramSender.Messages, message => message.ChatId == 950142);
    }

    /// <summary>
    /// §1.2.2: the product payload must tell the PDP whether <em>this</em> caller is waiting, otherwise the «موجود شد»
    /// tab renders «خبرم کن» again after a reload and the customer cannot cancel what they already asked for.
    /// </summary>
    [PostgresFact]
    public async Task ProductDetail_ExposesIsSubscribed_ForTheCallerOnly_AndClearsAfterRevoke()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950151);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "هدفون بی‌سیم", stock: 0);

        using var waitress = await CreateCustomerAsync(factory, 950152);
        using var stranger = await CreateCustomerAsync(factory, 950153);

        Assert.False(await IsSubscribedAsync(stranger, merchant.Slug, productId));
        Assert.False(await IsSubscribedAsync(waitress, merchant.Slug, productId));

        using (var subscribe = await SubscribeAsync(waitress, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        Assert.True(await IsSubscribedAsync(waitress, merchant.Slug, productId));
        Assert.False(await IsSubscribedAsync(stranger, merchant.Slug, productId));

        // Idempotent revoke: 204 both times, and the flag follows.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var revoke = await waitress.DeleteAsync(
                new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock", UriKind.Relative));
            Assert.Equal(HttpStatusCode.NoContent, revoke.StatusCode);
        }

        Assert.False(await IsSubscribedAsync(waitress, merchant.Slug, productId));
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    private static async Task<bool> IsSubscribedAsync(HttpClient customer, string shopSlug, Guid productId)
    {
        using var response = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/products/{productId}", UriKind.Relative));
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(_json);
        return body.GetProperty("isSubscribed").GetBoolean();
    }

    /// <summary>
    /// Retries the queue until the retry budget is exhausted. A failing dispatcher makes <c>ProcessBatchAsync</c> return
    /// zero, so the plain drain loop stops after the first attempt; eight passes are enough for any configured budget.
    /// </summary>
    private static async Task BurnOutboxAsync(CrmApiFactory factory)
    {
        var processor = factory.Services.GetRequiredService<OutboxProcessor>();
        for (var pass = 0; pass < 8; pass++)
        {
            await processor.ProcessBatchAsync();
        }
    }

    private static async Task<OutboxRow> SingleReminderRowAsync(CrmApiFactory factory, Guid tenantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.OutboxMessages
            .Where(message => message.Type == OutboxEventTypes.BackInStockAvailable)
            .OrderBy(message => message.OccurredAt)
            .Select(message => new OutboxRow(message.Attempts, message.LastError, message.ProcessedAt))
            .FirstAsync();
    }

    private static async Task SetSubscriptionTelegramUserIdAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId,
        long telegramUserId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var rows = await db.BackInStockSubscriptions
            .Where(row => row.ProductId == productId && row.NotifiedAtUtc == null)
            .ToListAsync();
        Assert.NotEmpty(rows);
        foreach (var row in rows)
        {
            row.TelegramUserId = telegramUserId;
        }

        await db.SaveChangesAsync();
    }

    private sealed record OutboxRow(int Attempts, string? LastError, DateTimeOffset? ProcessedAt);

    private static Task<HttpResponseMessage> SubscribeAsync(HttpClient customer, string shopSlug, Guid productId) =>
        customer.PostAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/products/{productId}/back-in-stock", UriKind.Relative),
            content: null);

    private static Task<HttpResponseMessage> AdjustStockAsync(MerchantTestClient merchant, Guid productId, int delta) =>
        merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/stock-adjust", UriKind.Relative),
            new { delta, reason = "be-2" });

    private static async Task<HttpClient> CreateCustomerAsync(CrmApiFactory factory, long telegramUserId)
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

    private static async Task<List<BackInStockAvailableOutboxPayload>> QueuedRemindersAsync(
        CrmApiFactory factory,
        Guid tenantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var payloads = await db.OutboxMessages
            .Where(message => message.Type == OutboxEventTypes.BackInStockAvailable)
            .OrderBy(message => message.OccurredAt)
            .Select(message => message.Payload)
            .ToListAsync();

        return payloads
            .Select(payload => JsonSerializer.Deserialize<BackInStockAvailableOutboxPayload>(payload, _json)!)
            .ToList();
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

    private static async Task<int> NotifiedSubscriptionCountAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.BackInStockSubscriptions
            .CountAsync(row => row.ProductId == productId && row.NotifiedAtUtc != null);
    }

    private sealed record AuthDto(string AccessToken, DateTimeOffset ExpiresAt);
}
