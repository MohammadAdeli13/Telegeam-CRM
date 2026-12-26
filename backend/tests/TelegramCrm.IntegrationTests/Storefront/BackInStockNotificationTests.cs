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
using TelegramCrm.Infrastructure.Orders;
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

    /// <summary>
    /// §D.7 T5 — the fifth write path. An unpaid order that expires hands its reserved unit back, and that restore is a
    /// 0 -> N transition like any other; before this test the expiry path was only proven to restore stock, never to
    /// queue the reminder for someone already waiting.
    /// </summary>
    [PostgresFact]
    public async Task OrderExpiry_RestoreFromZero_QueuesTheReminder_AndDeliversIt()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950161);
        await V060DigitalTestSupport.EnableCardToCardAsync(merchant);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "کوله پشتی", 210_000m, stock: 1);

        using var buyer = await CreateCustomerAsync(factory, 950162);
        var order = await V060DigitalTestSupport.PlaceCardToCardOrderAsync(buyer, merchant.Slug, productId, quantity: 1);
        Assert.Equal(0, await V040TestSupport.StockOfAsync(merchant, productId));

        using var waiter = await CreateCustomerAsync(factory, 950163);
        using (var subscribe = await SubscribeAsync(waiter, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        await SetPaymentExpiredAsync(factory, merchant.TenantId, order.Id);

        var processor = factory.Services.GetRequiredService<OrderExpiryProcessor>();
        Assert.Equal(1, await processor.ProcessExpiredOrdersAsync());
        Assert.Equal(1, await V040TestSupport.StockOfAsync(merchant, productId));

        var reminder = Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal(950163, reminder.CustomerTelegramUserId);

        await DrainOutboxAsync(factory);
        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950163 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    /// <summary>
    /// §D.7 T9 / contract D-BIS-5: a restock of a product the seller has taken down must stay silent — a draft must never
    /// page the waiting list — but the waiter must not be burned either: the claim is not stamped, so the reminder still
    /// fires once the product is published again.
    /// </summary>
    [PostgresFact]
    public async Task RestockOfADeactivatedProduct_QueuesNothing_AndKeepsTheWaiterPending()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950171);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "ساک دستی", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950172);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        await SetProductActiveAsync(factory, merchant.TenantId, productId, isActive: false);

        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var product = await db.Products.SingleAsync(row => row.Id == productId);
            product.Stock = 3;
            await scope.ServiceProvider
                .GetRequiredService<IStockLifecycleService>()
                .TrackChangeAsync(productId, 0, 3, StockMovementSource.ManualAdjustment, CancellationToken.None);
            await db.SaveChangesAsync();
        }

        Assert.Empty(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // Publish again and drop to zero so the next raise is a real 0 -> N transition.
        await SetProductActiveAsync(factory, merchant.TenantId, productId, isActive: true);
        using (var drain = await AdjustStockAsync(merchant, productId, delta: -3))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var raise = await AdjustStockAsync(merchant, productId, delta: 3))
        {
            Assert.Equal(HttpStatusCode.OK, raise.StatusCode);
        }

        Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));
        await DrainOutboxAsync(factory);
        Assert.Contains(factory.TelegramSender.Messages, message => message.ChatId == 950172);
    }

    /// <summary>
    /// §D.7 T10 — the identity matrix, spelled out request by request: the product payload, the route-6 status endpoint and
    /// the revoke all have to agree on <c>ICurrentUser.UserId</c>. A reload is exactly "ask the product payload again", so
    /// this is the server half of E2 (the bell must still read «در صف اطلاع‌رسانی» after a full reload).
    /// </summary>
    [PostgresFact]
    public async Task IdentityMatrix_SubscribeReloadRevoke_IsAnsweredByTheProductPayload_ForTheSameUser()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950181);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "زعفران", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950182);

        Assert.False(await IsSubscribedAsync(customer, merchant.Slug, productId));
        Assert.False(await IsWaitingAsync(customer, merchant.Slug, productId));

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
            var body = await V040TestSupport.ReadJsonAsync(subscribe);
            Assert.True(body.GetProperty("subscribed").GetBoolean());
        }

        // The reload: same token, no client state, two independent reads of the server's answer.
        Assert.True(await IsSubscribedAsync(customer, merchant.Slug, productId));
        Assert.True(await IsWaitingAsync(customer, merchant.Slug, productId));

        using (var revoke = await customer.DeleteAsync(
                   new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NoContent, revoke.StatusCode);
        }

        Assert.False(await IsSubscribedAsync(customer, merchant.Slug, productId));
        Assert.False(await IsWaitingAsync(customer, merchant.Slug, productId));
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // Revoking is not a ban: the partial unique index allows one *pending* row, so asking again is legal.
        using (var resubscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, resubscribe.StatusCode);
        }

        Assert.True(await IsSubscribedAsync(customer, merchant.Slug, productId));
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
    }

    /// <summary>
    /// The report's second scenario, which the §D.7 matrix did not cover at all: the merchant taps «مشاهده ویترین» and
    /// waits on their own product. That session is a <em>tenant-scoped switch-tenant token</em> hitting an anonymous
    /// storefront route, so the tenant of the row, the <c>UserId</c> the storefront predicate compares and the chat id the
    /// outbox addresses all have to line up — and the DM has to go to the owner's own chat, not to the shop.
    /// </summary>
    [PostgresFact]
    public async Task OwnerInOwnShop_SubscribingOnTheOwnStorefront_Persists_AndNotifiesTheOwnerChat()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950191);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "قالیچه", stock: 0);

        Assert.False(await IsSubscribedAsync(merchant.Client, merchant.Slug, productId));

        using (var subscribe = await SubscribeAsync(merchant.Client, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
            Assert.True((await V040TestSupport.ReadJsonAsync(subscribe)).GetProperty("subscribed").GetBoolean());
        }

        // The reload, as the owner: the same product payload has to answer for the merchant's own identity.
        Assert.True(await IsSubscribedAsync(merchant.Client, merchant.Slug, productId));

        var row = await SinglePendingSubscriptionAsync(factory, merchant.TenantId, productId);
        Assert.Equal(merchant.TenantId, row.TenantId);
        Assert.Equal(950191, row.TelegramUserId);

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 4))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        var reminder = Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal(950191, reminder.CustomerTelegramUserId);
        Assert.Equal(merchant.TenantId, reminder.TenantId);

        await DrainOutboxAsync(factory);
        var message = Assert.Single(factory.TelegramSender.Messages);
        Assert.Equal(950191, message.ChatId);
        Assert.Contains("دوباره موجود شد", message.Text, StringComparison.Ordinal);

        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.False(await IsSubscribedAsync(merchant.Client, merchant.Slug, productId));
    }

    /// <summary>
    /// Brief §4 (the message itself): the reminder has to name the customer, name the product and the shop, carry the
    /// price and open the product page. It is also the plain-text contract — <c>sendMessage</c>/<c>sendWebAppButton</c>
    /// go out with no <c>parse_mode</c>, so a product called «پاوربانک &lt;Pro&gt; &amp; Co» must reach the customer
    /// verbatim instead of arriving as <c>&amp;lt;Pro&amp;gt;</c>.
    /// </summary>
    [PostgresFact]
    public async Task Reminder_AddressesTheBuyerByName_KeepsTheProductNameRaw_AndLinksToTheProductPage()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950201);
        const string productName = "پاوربانک <Pro> & Co";
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, productName, stock: 0, price: 185_000m);
        using var customer = await CreateCustomerAsync(factory, 950202);
        await SeedCustomerRecordAsync(factory, merchant.TenantId, 950202, "سارا احمدی");

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        // The name is resolved in the producing transaction — not by the poller, which has no tenant context.
        var reminder = Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal("سارا احمدی", reminder.CustomerDisplayName);

        await DrainOutboxAsync(factory);

        var message = Assert.Single(factory.TelegramSender.Messages, item => item.ChatId == 950202);
        Assert.Contains("سلام سارا احمدی عزیز", message.Text, StringComparison.Ordinal);
        Assert.Contains("دوباره موجود شد", message.Text, StringComparison.Ordinal);
        Assert.Contains(productName, message.Text, StringComparison.Ordinal);

        // Plain text, end to end: no HTML entity ever reaches the buyer.
        Assert.DoesNotContain("&lt;", message.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("&amp;", message.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("&gt;", message.Text, StringComparison.Ordinal);

        // §4 «direct product link»: the DM carries one inline `url` button into this buyer's product page (v0.6.2 §1:
        // a https://t.me deep link is never a web_app button — the Bot API refuses that with BUTTON_URL_INVALID).
        Assert.Equal("مشاهده محصول", message.ButtonText);
        Assert.NotNull(message.ButtonUrl);
        Assert.StartsWith("https://t.me/", message.ButtonUrl, StringComparison.Ordinal);
        Assert.Contains($"?startapp=shop_{merchant.Slug}__p_", message.ButtonUrl, StringComparison.Ordinal);
    }

    /// <summary>
    /// Brief §1: after being notified, the customer is no longer waiting — so the bell must be tappable again when the
    /// product sells out, and the second restock must notify again. The partial unique index allows a new pending row
    /// next to the notified one; this test pins that behaviour so a future index change cannot silently break the
    /// «خبرم کن» button into a no-op.
    /// </summary>
    [PostgresFact]
    public async Task ReSubscribeAfterBeingNotified_IsEligibleAgain_AndEachRestockNotifiesExactlyOnce()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950211);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "ساعت مچی", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950212);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 4))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        await DrainOutboxAsync(factory);
        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.Equal(0, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // The bell is available again for a customer who was already told «موجود شد» but missed it.
        Assert.False(await IsSubscribedAsync(customer, merchant.Slug, productId));

        using (var drain = await AdjustStockAsync(merchant, productId, delta: -4))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var resubscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, resubscribe.StatusCode);
            Assert.True((await V040TestSupport.ReadJsonAsync(resubscribe)).GetProperty("subscribed").GetBoolean());
        }

        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        using (var raise = await AdjustStockAsync(merchant, productId, delta: 4))
        {
            Assert.Equal(HttpStatusCode.OK, raise.StatusCode);
        }

        // Two restocks, two reminders — one per transition, never two for one transition.
        var reminders = await QueuedRemindersAsync(factory, merchant.TenantId);
        Assert.Equal(2, reminders.Count);
        Assert.Equal(2, reminders.Select(item => item.SubscriptionId).Distinct().Count());

        await DrainOutboxAsync(factory);
        Assert.Equal(2, factory.TelegramSender.Messages.Count(message => message.ChatId == 950212));
    }

    /// <summary>
    /// The claim-release regression this lane found: a reminder whose DM keeps failing is abandoned after
    /// <c>OutboxMaxAttempts</c>, and the processor then hands <c>NotifiedAtUtc</c> back. If the customer re-subscribed
    /// in the meantime, that UPDATE would create a second *pending* row, the partial unique index would reject it, and
    /// the exception — raised inside the processor's catch block — escaped <c>ProcessBatchAsync</c> before its
    /// <c>SaveChanges</c>, so the whole batch (and the attempt counters of every other message) went with it.
    /// </summary>
    [PostgresFact]
    public async Task AbandonedReminder_DoesNotCreateASecondPendingRow_AndNeverBreaksThePoller()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950221);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کیف چرم", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950222);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 3))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        // The buyer blocked the bot half an hour ago: every DM to this chat fails.
        factory.TelegramSender.DirectMessageFailure = _ => new DomainException(
            "channel_send_failed",
            "Forbidden: bot was blocked by the user");

        // Sold out again, and the buyer asks to be told a second time — a new pending row next to the stamped one.
        using (var drain = await AdjustStockAsync(merchant, productId, delta: -3))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var resubscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, resubscribe.StatusCode);
        }

        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // Burning the retry budget must not throw: the release is recovery, not part of the delivery contract.
        await BurnOutboxAsync(factory);

        // Still exactly one pending row — the newer claim carries the customer's wish, so the old one stays stamped.
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // The reminder is abandoned by its attempt budget (that is how a non-channel event type gives up: no
        // ProcessedAt, Attempts at the cap), and the reason is on the row for support to read.
        var row = await SingleReminderRowAsync(factory, merchant.TenantId);
        Assert.NotNull(row.LastError);
        Assert.True(row.Attempts >= 2, $"the reminder must have been retried, attempts={row.Attempts}");

        // And the customer is not lost: the next restock reaches the new pending row.
        factory.TelegramSender.DirectMessageFailure = null;
        using (var raise = await AdjustStockAsync(merchant, productId, delta: 3))
        {
            Assert.Equal(HttpStatusCode.OK, raise.StatusCode);
        }

        await DrainOutboxAsync(factory);
        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950222 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
    }

    /// <summary>
    /// §3/§4 of the brief: 403 (bot blocked / user never started the bot) can never succeed, so the reminder is
    /// abandoned on the <em>first</em> refusal — five Bot API round trips and a burned claim accomplish nothing — the
    /// structured code lands on the row instead of a raw Bot API message, and the customer is left pending again so a
    /// later /start + re-subscribe can reach them.
    /// </summary>
    [PostgresFact]
    public async Task BlockedBotReminder_IsAbandonedOnTheFirst403_AndLeavesTheCustomerPending()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950241);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "شارژر گان‌متری", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950242);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        // The real sender maps a Bot API 403 to this code; the fake raises it directly.
        factory.TelegramSender.DirectMessageFailure = _ => new DomainException(
            TelegramDirectMessageErrors.Forbidden,
            "The bot cannot message this chat: the user blocked the bot or has not started it.");

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 5))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        await DrainOutboxAsync(factory);

        var row = await SingleReminderRowAsync(factory, merchant.TenantId);
        Assert.Equal(TelegramDirectMessageErrors.Forbidden, row.LastError);
        Assert.NotNull(row.ProcessedAt);
        Assert.Equal(1, row.Attempts);
        Assert.Empty(factory.TelegramSender.Messages);

        // The claim is back with the customer: they are waiting again — the payload reports «در صف اطلاع‌رسانی» —
        // and the next restock can try again.
        Assert.Equal(0, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.True(await IsSubscribedAsync(customer, merchant.Slug, productId));

        // The bot comes back (the user unblocked / started it): the next raise delivers for real.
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
            message => message.ChatId == 950242 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
    }

    /// <summary>
    /// §3 of the brief, 429 half: Telegram's rate limit must <em>park</em> the reminder for exactly the wait it named
    /// — not retry on the next poll (five attempts gone in one window), and not abandon it. The claim stays with the
    /// row, so the customer is still going to be told once the window passes.
    /// </summary>
    [PostgresFact]
    public async Task RateLimitedReminder_IsParkedForTheWaitTelegramNamed_AndKeepsItsClaim()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950251);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "کیف چرم دست‌دوز", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950252);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        factory.TelegramSender.DirectMessageFailure = _ => new TelegramRateLimitedException(30);

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 3))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        var before = DateTimeOffset.UtcNow;
        await DrainOutboxAsync(factory);

        var row = await SingleReminderRowAsync(factory, merchant.TenantId);
        Assert.Equal(TelegramDirectMessageErrors.RateLimited, row.LastError);
        Assert.Equal(1, row.Attempts);
        Assert.Null(row.ProcessedAt);
        Assert.Empty(factory.TelegramSender.Messages);

        // Parked for the window Telegram named, not for the next poll (the test host has backoff switched off).
        Assert.InRange(row.NextAttemptAt, before.AddSeconds(25), before.AddSeconds(35));

        // The claim is still held: a second restock inside the window must not queue a duplicate DM for the same wait.
        using (var drain = await AdjustStockAsync(merchant, productId, delta: -3))
        {
            Assert.Equal(HttpStatusCode.OK, drain.StatusCode);
        }

        using (var raise = await AdjustStockAsync(merchant, productId, delta: 3))
        {
            Assert.Equal(HttpStatusCode.OK, raise.StatusCode);
        }

        await DrainOutboxAsync(factory);
        Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));

        // The window passes: the parked row is picked up and the customer finally gets the one DM they asked for.
        await MakeRemindersDueAsync(factory, merchant.TenantId);
        factory.TelegramSender.DirectMessageFailure = null;
        await DrainOutboxAsync(factory);

        var delivered = await SingleReminderRowAsync(factory, merchant.TenantId);
        Assert.Null(delivered.LastError);
        Assert.NotNull(delivered.ProcessedAt);
        Assert.Contains(
            factory.TelegramSender.Messages,
            message => message.ChatId == 950252 && message.Text.Contains("دوباره موجود شد", StringComparison.Ordinal));
    }

    /// <summary>
    /// Brief §2, pinned as a test: the merchant edit form cannot move stock, so there is no second restock path that
    /// could skip <c>IStockLifecycleService</c>. Sending a <c>stock</c> field to PATCH is ignored by the contract, and
    /// the only route that raises the number is <c>POST /stock-adjust</c> — which fires the trigger.
    /// </summary>
    [PostgresFact]
    public async Task FullProductEdit_CannotMoveStock_SoEveryRestockGoesThroughTheTrackedPath()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 950231);
        var productId = await V040TestSupport.SeedProductAsync(factory, merchant.TenantId, "دفتر طرح‌دار", stock: 0);
        using var customer = await CreateCustomerAsync(factory, 950232);

        using (var subscribe = await SubscribeAsync(customer, merchant.Slug, productId))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using (var edited = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new { name = "دفتر طرح‌دار (ویرایش)", price = 88_000m, stock = 7, globalCategoryId = TestLeaves.Other }))
        {
            Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
        }

        // The edit landed, the stock did not move, and nothing was queued: a product save is not a restock.
        Assert.Equal(0, await V040TestSupport.StockOfAsync(merchant, productId));
        Assert.Empty(await QueuedRemindersAsync(factory, merchant.TenantId));
        Assert.Equal(1, await PendingSubscriptionCountAsync(factory, merchant.TenantId, productId));

        using (var restock = await AdjustStockAsync(merchant, productId, delta: 7))
        {
            Assert.Equal(HttpStatusCode.OK, restock.StatusCode);
        }

        Assert.Equal(7, await V040TestSupport.StockOfAsync(merchant, productId));
        var reminder = Assert.Single(await QueuedRemindersAsync(factory, merchant.TenantId));

        await DrainOutboxAsync(factory);
        var message = Assert.Single(factory.TelegramSender.Messages, item => item.ChatId == 950232);
        Assert.Contains("دفتر طرح‌دار (ویرایش)", message.Text, StringComparison.Ordinal);
        Assert.Equal(1, await NotifiedSubscriptionCountAsync(factory, merchant.TenantId, productId));
        Assert.Equal(productId, reminder.ProductId);
    }

    /// <summary>Seeds the shop's customer record — the source of the name the reminder greets the buyer by.</summary>
    private static async Task SeedCustomerRecordAsync(
        CrmApiFactory factory,
        Guid tenantId,
        long telegramUserId,
        string displayName)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var now = DateTimeOffset.UtcNow;
        db.Customers.Add(new TelegramCrm.Domain.Entities.Customer
        {
            TenantId = tenantId,
            TelegramUserId = telegramUserId,
            DisplayName = displayName,
            CreatedAt = now,
            UpdatedAt = now,
        });
        await db.SaveChangesAsync();
    }

    private static async Task<bool> IsWaitingAsync(HttpClient customer, string shopSlug, Guid productId)
    {
        using var response = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/products/{productId}/back-in-stock", UriKind.Relative));
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(_json);
        return body.GetProperty("subscribed").GetBoolean();
    }

    private static async Task SetPaymentExpiredAsync(CrmApiFactory factory, Guid tenantId, Guid orderId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var order = await db.Orders.SingleAsync(row => row.Id == orderId);
        order.PaymentExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-5);
        await db.SaveChangesAsync();
    }

    private static async Task SetProductActiveAsync(CrmApiFactory factory, Guid tenantId, Guid productId, bool isActive)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var product = await db.Products.SingleAsync(row => row.Id == productId);
        product.IsActive = isActive;
        await db.SaveChangesAsync();
    }

    private sealed record PendingSubscriptionRow(Guid TenantId, long TelegramUserId);

    private static async Task<PendingSubscriptionRow> SinglePendingSubscriptionAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var row = await db.BackInStockSubscriptions
            .Where(subscription => subscription.ProductId == productId && subscription.NotifiedAtUtc == null)
            .Select(subscription => new PendingSubscriptionRow(subscription.TenantId, subscription.TelegramUserId))
            .SingleAsync();
        return row;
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
            .Select(message => new OutboxRow(
                message.Attempts,
                message.LastError,
                message.ProcessedAt,
                message.NextAttemptAt))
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

    private sealed record OutboxRow(
        int Attempts,
        string? LastError,
        DateTimeOffset? ProcessedAt,
        DateTimeOffset NextAttemptAt);

    /// <summary>
    /// Brings a parked reminder back into the poll window without touching the wall clock: the processor reads
    /// <c>NextAttemptAt</c> from the row, so making the row due is the same thing the passing of the 429 window does.
    /// </summary>
    private static async Task MakeRemindersDueAsync(CrmApiFactory factory, Guid tenantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var due = DateTimeOffset.UtcNow;
        await db.OutboxMessages
            .Where(message => message.Type == OutboxEventTypes.BackInStockAvailable)
            .ExecuteUpdateAsync(setters => setters.SetProperty(message => message.NextAttemptAt, due));
    }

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
