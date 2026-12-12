using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Orders;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Telegram;
using TelegramCrm.IntegrationTests.Support;
using Xunit.Abstractions;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-b W1 + W3 end to end.
/// W1: the reminder is claimed exactly once inside the pre-deadline window, is never queued outside it or after a
/// receipt was submitted, never mutates status/stock/deadline, and the auto-cancel sweep still cancels and restores
/// stock. Dispatch renders FA/EN copy, honours the shop Mini App link and is a no-op without a customer chat.
/// W3: <c>CustomerDto.Stats</c> counts every non-cancelled order, normalises IRR ⇄ IRT totals, excludes and counts
/// other currencies, and is identical on the list and detail surfaces.
/// </summary>
public sealed class V030bReminderAndStatsTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private const string _reminderMarker = "مهلت ارسال فیش واریزی سفارش";

    private readonly CrmApiFactory _factory;

    public V030bReminderAndStatsTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    // ------------------------------------------------------------------
    // W1 — once-only claim, window, Zero-Feature-Loss
    // ------------------------------------------------------------------

    [PostgresFact]
    public async Task Reminder_IsQueuedExactlyOnce_InsideTheWindow_AndNeverCancelsTheOrder()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98301);
        var customerId = await CreateCustomerAsync(merchant, 88_301);
        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(10);
        var orderId = await InsertOrderAsync(
            merchant.TenantId, customerId, 1001, "IRR", 250_000m, expiresAt: expiresAt);

        await ClearOutboxAsync();
        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();

        var firstRun = await processor.ProcessPaymentRemindersAsync();
        Assert.True(firstRun >= 1);

        var claimedAt = (await ReadOrderAsync(merchant.TenantId, orderId)).PaymentReminderSentAt;
        Assert.NotNull(claimedAt);

        // Second tick: the conditional claim is already taken, so nothing is enqueued for this order.
        await processor.ProcessPaymentRemindersAsync();

        var reminders = await ReadReminderRowsAsync(orderId);
        var reminder = Assert.Single(reminders);
        Assert.Equal(merchant.TenantId, reminder.TenantId);

        // A reminder never changes status, stock or the deadline.
        var after = await ReadOrderAsync(merchant.TenantId, orderId);
        Assert.Equal(OrderStatus.Pending, after.Status);
        Assert.Equal(PaymentStatus.AwaitingReceipt, after.PaymentStatus);
        AssertSameInstant(expiresAt, after.PaymentExpiresAt);
        Assert.Equal(claimedAt, after.PaymentReminderSentAt);

        // The payload carries everything the renderer needs, including the customer chat id.
        var payload = JsonSerializer.Deserialize<OrderPaymentReminderOutboxPayload>(reminder.Payload, _json);
        Assert.NotNull(payload);
        Assert.Equal(orderId, payload!.OrderId);
        Assert.Equal(1001, payload.OrderNumber);
        Assert.Equal(merchant.TenantId, payload.TenantId);
        Assert.Equal(merchant.Slug, payload.ShopSlug);
        Assert.Equal("IRR", payload.Currency);
        Assert.Equal(250_000m, payload.TotalAmount);
        AssertSameInstant(expiresAt, payload.PaymentExpiresAt);
        Assert.Equal(88_301, payload.CustomerTelegramUserId);
    }

    [PostgresFact]
    public async Task Reminder_IsNotQueued_OutsideTheWindow_OrAfterAReceiptWasSubmitted()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98302);
        var customerId = await CreateCustomerAsync(merchant, 88_302);

        // Deadline too far away (default lead is 15 minutes).
        var tooFar = await InsertOrderAsync(
            merchant.TenantId,
            customerId,
            1001,
            "IRR",
            100_000m,
            expiresAt: DateTimeOffset.UtcNow.AddMinutes(45));

        // Receipt submitted: OrderService clears PaymentExpiresAt, so the order leaves the window entirely.
        var receiptSubmitted = await InsertOrderAsync(
            merchant.TenantId,
            customerId,
            1002,
            "IRR",
            100_000m,
            paymentStatus: PaymentStatus.ReceiptSubmitted,
            expiresAt: null);

        await ClearOutboxAsync();
        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();

        await processor.ProcessPaymentRemindersAsync();

        Assert.Empty(await ReadReminderRowsAsync(tooFar));
        Assert.Empty(await ReadReminderRowsAsync(receiptSubmitted));

        Assert.Null((await ReadOrderAsync(merchant.TenantId, tooFar)).PaymentReminderSentAt);
        Assert.Null((await ReadOrderAsync(merchant.TenantId, receiptSubmitted)).PaymentReminderSentAt);
    }

    [PostgresFact]
    public async Task ExpirySweep_LeavesAPendingCardToCardOrderWithAReceiptAlone()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98309);
        var customerId = await CreateCustomerAsync(merchant, 88_309);

        // A legacy row: the shop used to put card-to-card on a clock, so this one still carries a deadline that has
        // already passed — but the buyer uploaded a receipt before it ran out. v0.5.0 stops the clock for
        // card-to-card, and the sweep must treat a receipt as a decision, not as a race it can still win.
        var seededExpiry = DateTimeOffset.UtcNow.AddMinutes(-5);
        var orderId = await InsertOrderAsync(
            merchant.TenantId,
            customerId,
            3001,
            "IRR",
            100_000m,
            expiresAt: seededExpiry);

        await UpdateOrderAsync(merchant.TenantId, orderId, order =>
        {
            order.ReceiptStoragePath = $"{merchant.TenantId:N}/receipts/{orderId:N}.jpg";
            order.ReceiptSubmittedAt = DateTimeOffset.UtcNow.AddMinutes(-10);
        });

        await ClearOutboxAsync();
        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();

        await processor.ProcessExpiredOrdersAsync();

        var after = await ReadOrderAsync(merchant.TenantId, orderId);
        Assert.Equal(OrderStatus.Pending, after.Status);
        Assert.Equal(PaymentStatus.AwaitingReceipt, after.PaymentStatus);
        Assert.NotNull(after.PaymentExpiresAt);
        Assert.Empty(await ReadReminderRowsAsync(orderId));
        Assert.Null(after.PaymentReminderSentAt);
    }

    [PostgresFact]
    public async Task CardToCardWithoutADeadline_NeverProducesAPaymentReminder()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98310);
        var customerId = await CreateCustomerAsync(merchant, 88_310);

        // v0.5.0 card-to-card orders have no deadline at all. A reminder is «your deadline is near», so a null
        // deadline must never manufacture one — not on the first pass and not on a second one.
        var orderId = await InsertOrderAsync(
            merchant.TenantId,
            customerId,
            3002,
            "IRR",
            100_000m,
            expiresAt: null,
            placedAt: DateTimeOffset.UtcNow.AddHours(-6));

        await ClearOutboxAsync();
        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();

        await processor.ProcessPaymentRemindersAsync();
        await processor.ProcessPaymentRemindersAsync();

        Assert.Empty(await ReadReminderRowsAsync(orderId));
        var after = await ReadOrderAsync(merchant.TenantId, orderId);
        Assert.Null(after.PaymentReminderSentAt);
        Assert.Null(after.PaymentExpiresAt);
        Assert.Equal(OrderStatus.Pending, after.Status);
        Assert.Equal(PaymentStatus.AwaitingReceipt, after.PaymentStatus);
    }

    [PostgresFact]
    public async Task Reminder_DoesNotCancel_AndTheExpirySweepStillCancelsAndRestoresStock()
    {
        _factory.TelegramSender.Clear();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98303);
        var configured = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { enableCardToCard = true, cardNumber = "6037-9911-0000-2222" });
        configured.EnsureSuccessStatusCode();

        var productId = await CreateProductAsync(merchant, "کوله‌پشتی", 500_000m, stock: 5);
        using var customer = await CreateCustomerClientAsync(88_303);
        var placed = await PlaceOrderAsync(
            merchant.Slug,
            customer,
            new { items = new[] { new { productId, quantity = 2 } }, paymentMethod = "CardToCard", addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug) });

        var orderId = placed.Id;
        Assert.Equal(3, await GetStockAsync(merchant, productId));

        var expiry = DateTimeOffset.UtcNow.AddMinutes(5);
        await UpdateOrderAsync(merchant.TenantId, orderId, o => o.PaymentExpiresAt = expiry);

        await ClearOutboxAsync();
        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();
        await processor.ProcessPaymentRemindersAsync();

        // The reminder did not cancel anything and did not touch the stock it would restore.
        Assert.Single(await ReadReminderRowsAsync(orderId));
        var afterReminder = await ReadOrderAsync(merchant.TenantId, orderId);
        Assert.Equal(OrderStatus.Pending, afterReminder.Status);
        AssertSameInstant(expiry, afterReminder.PaymentExpiresAt);
        Assert.Equal(3, await GetStockAsync(merchant, productId));

        // The auto-cancel path is unchanged: at `<= now` it cancels, clears the deadline and restores stock.
        await UpdateOrderAsync(merchant.TenantId, orderId, o => o.PaymentExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-1));
        Assert.True(await processor.ProcessExpiredOrdersAsync() >= 1);

        var cancelled = await ReadOrderAsync(merchant.TenantId, orderId);
        Assert.Equal(OrderStatus.Cancelled, cancelled.Status);
        Assert.Null(cancelled.PaymentExpiresAt);
        Assert.Equal(5, await GetStockAsync(merchant, productId));

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var history = await db.OrderStatusHistories
                .FirstAsync(h => h.OrderId == orderId && h.Reason == "payment_expired");
            Assert.Equal(OrderStatus.Pending, history.FromStatus);
            Assert.Equal(OrderStatus.Cancelled, history.ToStatus);
        }

        // Idempotent: running the sweep again does not cancel twice, restore stock twice or rewrite the row.
        await processor.ProcessExpiredOrdersAsync();
        Assert.Equal(OrderStatus.Cancelled, (await ReadOrderAsync(merchant.TenantId, orderId)).Status);
        Assert.Equal(5, await GetStockAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task ReminderDispatch_RendersFaAndEnCopy_WithTheShopWebAppButton()
    {
        using var factory = new CrmApiFactory(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["Telegram:BotUsername"] = "crm_test_bot",
            ["Telegram:MiniAppShortName"] = "shop",
        });

        var faShop = await MerchantTestClient.CreateAsync(factory, 98311);
        var enShop = await MerchantTestClient.CreateAsync(factory, 98312);
        var english = await enShop.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { defaultLanguage = "en" });
        english.EnsureSuccessStatusCode();

        var faCustomerId = await CreateCustomerAsync(faShop, 88_311);
        var enCustomerId = await CreateCustomerAsync(enShop, 88_312);

        await InsertOrderAsync(factory, faShop.TenantId, faCustomerId, 1001, "IRR", 250_000m, expiresAt: DateTimeOffset.UtcNow.AddMinutes(10));
        await InsertOrderAsync(factory, enShop.TenantId, enCustomerId, 1001, "IRR", 250_000m, expiresAt: DateTimeOffset.UtcNow.AddMinutes(10));

        var processor = factory.Services.GetRequiredService<OrderExpiryProcessor>();
        await processor.ProcessPaymentRemindersAsync();

        var outbox = factory.Services.GetRequiredService<OutboxProcessor>();
        while (await outbox.ProcessBatchAsync() > 0)
        {
        }

        var faMessage = Assert.Single(factory.TelegramSender.Messages, m => m.ChatId == 88_311);
        Assert.Contains(_reminderMarker, faMessage.Text, StringComparison.Ordinal);
        Assert.Contains("250,000 ریال", faMessage.Text, StringComparison.Ordinal);
        Assert.Contains("دقیقه دیگر به پایان می‌رسد", faMessage.Text, StringComparison.Ordinal);
        Assert.Equal("ارسال فیش", faMessage.ButtonText);
        Assert.Equal(
            $"https://t.me/crm_test_bot/shop?startapp=shop_{faShop.Slug}",
            faMessage.WebAppUrl);

        var enMessage = Assert.Single(factory.TelegramSender.Messages, m => m.ChatId == 88_312);
        Assert.Contains("The receipt window for order #", enMessage.Text, StringComparison.Ordinal);
        Assert.Contains("250,000 Rial", enMessage.Text, StringComparison.Ordinal);
        Assert.Contains("minute(s)", enMessage.Text, StringComparison.Ordinal);
        Assert.Equal("Upload receipt", enMessage.ButtonText);
        Assert.Equal(
            $"https://t.me/crm_test_bot/shop?startapp=shop_{enShop.Slug}",
            enMessage.WebAppUrl);

        // The bot token / webhook secret must never leak into the copy.
        Assert.DoesNotContain(InitDataBuilder.BotToken, faMessage.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("api.telegram.org", faMessage.Text, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task ReminderDispatch_WithoutACustomerChat_IsANoOp()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98304);
        var customerId = await CreateCustomerAsync(merchant, 88_304);
        var orderId = await InsertOrderAsync(
            merchant.TenantId, customerId, 1001, "IRR", 90_000m, expiresAt: DateTimeOffset.UtcNow.AddMinutes(10));

        // A chat-less customer is exactly the `CustomerTelegramUserId <= 0` case.
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            await db.Customers
                .Where(c => c.Id == customerId)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.TelegramUserId, 0L));
        }

        await ClearOutboxAsync();
        _factory.TelegramSender.Clear();

        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();
        await processor.ProcessPaymentRemindersAsync();

        var reminder = Assert.Single(await ReadReminderRowsAsync(orderId));
        var payload = JsonSerializer.Deserialize<OrderPaymentReminderOutboxPayload>(reminder.Payload, _json);
        Assert.Equal(0, payload!.CustomerTelegramUserId);

        var outbox = _factory.Services.GetRequiredService<OutboxProcessor>();
        while (await outbox.ProcessBatchAsync() > 0)
        {
        }

        Assert.DoesNotContain(
            _factory.TelegramSender.Messages,
            m => m.Text.Contains(_reminderMarker, StringComparison.Ordinal));

        // The row was still consumed (no retry storm for an undeliverable chat).
        Assert.NotNull((await ReadOutboxRowAsync(reminder.Id)).ProcessedAt);
    }

    /// <summary>
    /// A reminder is claimed inside the window but dispatched later (backlog, retry, paused worker), so the
    /// dispatcher re-reads the order in the payload's tenant right before sending: a receipt that has since been
    /// confirmed, a cancellation, or an expired deadline must all produce zero messages, while a live Pending order
    /// keeps its reminder. Over-skipping is the mirror bug, so the happy path is asserted in the same batch.
    /// </summary>
    [PostgresFact]
    public async Task ReminderDispatch_SkipsOrdersThatLeftTheReceiptState_AndStillSendsTheLiveOne()
    {
        const long happyChatId = 88_431;
        const long confirmedChatId = 88_432;
        const long cancelledChatId = 88_433;
        const long elapsedChatId = 88_434;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 98341);
        var happyCustomerId = await CreateCustomerAsync(merchant, happyChatId);
        var confirmedCustomerId = await CreateCustomerAsync(merchant, confirmedChatId);
        var cancelledCustomerId = await CreateCustomerAsync(merchant, cancelledChatId);
        var elapsedCustomerId = await CreateCustomerAsync(merchant, elapsedChatId);

        // Every one of them sits inside the reminder window, so the claim scan queues all four.
        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(10);
        var happy = await InsertOrderAsync(
            merchant.TenantId, happyCustomerId, 1001, "IRR", 100_000m, expiresAt: expiresAt);
        var confirmed = await InsertOrderAsync(
            merchant.TenantId, confirmedCustomerId, 1002, "IRR", 100_000m, expiresAt: expiresAt);
        var cancelled = await InsertOrderAsync(
            merchant.TenantId, cancelledCustomerId, 1003, "IRR", 100_000m, expiresAt: expiresAt);
        var elapsed = await InsertOrderAsync(
            merchant.TenantId, elapsedCustomerId, 1004, "IRR", 100_000m, expiresAt: expiresAt);

        await ClearOutboxAsync();
        _factory.TelegramSender.Clear();

        var expiryProcessor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();
        await expiryProcessor.ProcessPaymentRemindersAsync();

        // All four were claimed before dispatch — the exact ordering that makes the stale payloads dangerous.
        foreach (var orderId in new[] { happy, confirmed, cancelled, elapsed })
        {
            Assert.Single(await ReadReminderRowsAsync(orderId));
        }

        // (a) A receipt was approved: Confirmed + Verified, the deadline deliberately left in the future so the
        //     skip can only come from the status half of the predicate.
        await UpdateOrderAsync(
            merchant.TenantId,
            confirmed,
            order =>
            {
                order.TransitionTo(OrderStatus.Confirmed);
                order.PaymentStatus = PaymentStatus.Verified;
            });

        // (b) The merchant cancelled it.
        await UpdateOrderAsync(merchant.TenantId, cancelled, order => order.TransitionTo(OrderStatus.Cancelled));

        // (c) The deadline elapsed between claim and dispatch. A fixed instant in the past — the dispatcher reads
        //     the same system clock, so no sleep is needed and there is no race with the second boundary.
        var elapsedDeadline = DateTimeOffset.UtcNow.AddMinutes(-2);
        await UpdateOrderAsync(
            merchant.TenantId,
            elapsed,
            order => order.PaymentExpiresAt = elapsedDeadline);

        var outbox = _factory.Services.GetRequiredService<OutboxProcessor>();
        var delivered = await outbox.ProcessBatchAsync();

        var messages = _factory.TelegramSender.Messages;

        // The live order still gets exactly one reminder.
        var happyMessage = Assert.Single(messages, m => m.ChatId == happyChatId);
        Assert.Contains(_reminderMarker, happyMessage.Text, StringComparison.Ordinal);

        // The three stale ones get nothing at all: no text, no button, no retry storm.
        foreach (var staleChatId in new[] { confirmedChatId, cancelledChatId, elapsedChatId })
        {
            Assert.DoesNotContain(messages, m => m.ChatId == staleChatId);
        }

        // All four rows were consumed in one batch: a skip is a successful, non-retryable delivery (the row is
        // stamped ProcessedAt and never re-attempted), not a failure. Only one of them produced a Telegram message,
        // which is what the per-chat assertions above prove.
        Assert.Equal(4, delivered);
        foreach (var orderId in new[] { happy, confirmed, cancelled, elapsed })
        {
            var row = Assert.Single(await ReadReminderRowsAsync(orderId));
            Assert.NotNull(row.ProcessedAt);
            Assert.Null(row.LastError);
        }

        // Nothing was cancelled, confirmed or otherwise mutated by the dispatcher itself.
        Assert.Equal(OrderStatus.Pending, (await ReadOrderAsync(merchant.TenantId, happy)).Status);
        Assert.Equal(OrderStatus.Confirmed, (await ReadOrderAsync(merchant.TenantId, confirmed)).Status);
        Assert.Equal(OrderStatus.Cancelled, (await ReadOrderAsync(merchant.TenantId, cancelled)).Status);
        AssertSameInstant(
            elapsedDeadline,
            (await ReadOrderAsync(merchant.TenantId, elapsed)).PaymentExpiresAt);
    }

    [PostgresFact]
    public async Task Reminder_Scan_KeepsEveryOrderInsideItsOwnTenantScope()
    {
        var first = await MerchantTestClient.CreateAsync(_factory, 98305);
        var second = await MerchantTestClient.CreateAsync(_factory, 98306);

        var firstCustomerId = await CreateCustomerAsync(first, 88_305);
        var secondCustomerId = await CreateCustomerAsync(second, 88_306);

        var firstDue = await InsertOrderAsync(
            first.TenantId, firstCustomerId, 1001, "IRR", 10_000m, expiresAt: DateTimeOffset.UtcNow.AddMinutes(3));
        var firstNotDue = await InsertOrderAsync(
            first.TenantId, firstCustomerId, 1002, "IRR", 10_000m, expiresAt: DateTimeOffset.UtcNow.AddMinutes(90));
        var secondDue = await InsertOrderAsync(
            second.TenantId, secondCustomerId, 1001, "IRR", 20_000m, expiresAt: DateTimeOffset.UtcNow.AddMinutes(3));

        await ClearOutboxAsync();
        var processor = _factory.Services.GetRequiredService<OrderExpiryProcessor>();
        await processor.ProcessPaymentRemindersAsync();

        Assert.Single(await ReadReminderRowsAsync(firstDue));
        Assert.Single(await ReadReminderRowsAsync(secondDue));

        // The out-of-window order of the other tenant is untouched, and each row belongs to its own shop.
        Assert.Null((await ReadOrderAsync(first.TenantId, firstNotDue)).PaymentReminderSentAt);

        var firstPayload = JsonSerializer.Deserialize<OrderPaymentReminderOutboxPayload>(
            (await ReadReminderRowsAsync(firstDue)).Single().Payload, _json)!;
        var secondPayload = JsonSerializer.Deserialize<OrderPaymentReminderOutboxPayload>(
            (await ReadReminderRowsAsync(secondDue)).Single().Payload, _json)!;

        Assert.Equal(first.TenantId, firstPayload.TenantId);
        Assert.Equal(first.Slug, firstPayload.ShopSlug);
        Assert.Equal(second.TenantId, secondPayload.TenantId);
        Assert.Equal(second.Slug, secondPayload.ShopSlug);
        Assert.NotEqual(firstPayload.TenantId, secondPayload.TenantId);
    }

    // ------------------------------------------------------------------
    // W3 — customer purchase stats
    // ------------------------------------------------------------------

    [PostgresFact]
    public async Task CustomerStats_WithoutOrders_AreTheEmptyShapeOnListAndDetail()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98321);
        var customerId = await CreateCustomerAsync(merchant, 88_321, "Buyer with no orders");

        var detail = await GetCustomerAsync(merchant, customerId);
        Assert.Equal(0, detail.Stats.OrderCount);
        Assert.Equal(0m, detail.Stats.TotalSpent);
        Assert.Equal("IRR", detail.Stats.Currency);
        Assert.Null(detail.Stats.LastOrderAt);
        Assert.Equal(0, detail.Stats.UnconvertedOrderCount);

        var listed = await FindListedCustomerAsync(merchant, customerId, "Buyer");
        Assert.Equal(detail.Stats, listed.Stats);
    }

    [PostgresFact]
    public async Task CustomerStats_CountNonCancelledOrders_AndNormaliseIranianCurrencies()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98322);
        var customerId = await CreateCustomerAsync(merchant, 88_322, "Stats buyer");

        var now = DateTimeOffset.UtcNow;
        // Non-cancelled: two IRR orders, one IRT order (→ IRR), one USD order (excluded but counted).
        var oldest = await InsertOrderAsync(
            merchant.TenantId, customerId, 1001, "IRR", 500_000m, placedAt: now.AddDays(-5), paymentStatus: PaymentStatus.Verified);
        var newest = await InsertOrderAsync(
            merchant.TenantId, customerId, 1002, "IRR", 300_000m, placedAt: now.AddDays(-1), status: OrderStatus.Delivered);
        var converted = await InsertOrderAsync(
            merchant.TenantId, customerId, 1003, "IRT", 20_000m, placedAt: now.AddDays(-2), paymentStatus: PaymentStatus.Verified);
        var excluded = await InsertOrderAsync(
            merchant.TenantId, customerId, 1004, "USD", 50m, placedAt: now.AddDays(-6), paymentStatus: PaymentStatus.Verified);
        // Cancelled: never counted at all.
        var cancelled = await InsertOrderAsync(
            merchant.TenantId, customerId, 1005, "IRR", 900_000m, placedAt: now.AddHours(-2), status: OrderStatus.Cancelled);

        var detail = await GetCustomerAsync(merchant, customerId);
        Assert.Equal(4, detail.Stats.OrderCount);
        Assert.Equal(1_000_000m, detail.Stats.TotalSpent); // 500k + 300k + (20k IRT → 200k IRR)
        Assert.Equal("IRR", detail.Stats.Currency);
        AssertSameInstant(now.AddDays(-1), detail.Stats.LastOrderAt);
        Assert.Equal(1, detail.Stats.UnconvertedOrderCount);

        // The list endpoint computes exactly the same numbers for the same customer.
        var listed = await FindListedCustomerAsync(merchant, customerId, "Stats");
        Assert.Equal(detail.Stats, listed.Stats);

        // An IRT shop normalises IRR orders the other way (10:1, whole units).
        var irtShop = await MerchantTestClient.CreateAsync(_factory, 98323);
        await SetTenantCurrencyAsync(irtShop.TenantId, "IRT");
        var irtCustomerId = await CreateCustomerAsync(irtShop, 88_323, "Irt buyer");
        await InsertOrderAsync(
            irtShop.TenantId, irtCustomerId, 1001, "IRR", 500_000m, placedAt: now.AddDays(-1), paymentStatus: PaymentStatus.Verified);

        var irtStats = (await GetCustomerAsync(irtShop, irtCustomerId)).Stats;
        Assert.Equal(1, irtStats.OrderCount);
        Assert.Equal(50_000m, irtStats.TotalSpent);
        Assert.Equal("IRT", irtStats.Currency);
        Assert.Equal(0, irtStats.UnconvertedOrderCount);

        // Sanity: the seeded rows above really did carry the currencies the assertions assume.
        Assert.Equal("USD", (await ReadOrderAsync(merchant.TenantId, excluded)).Currency);
        Assert.Equal(OrderStatus.Cancelled, (await ReadOrderAsync(merchant.TenantId, cancelled)).Status);
        Assert.Equal("IRT", (await ReadOrderAsync(merchant.TenantId, converted)).Currency);
        Assert.Equal("IRR", (await ReadOrderAsync(merchant.TenantId, oldest)).Currency);
        Assert.Equal("IRR", (await ReadOrderAsync(merchant.TenantId, newest)).Currency);
    }

    [PostgresFact]
    public async Task CustomerStats_CrossTenantGet_Is404()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 98324);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 98325);
        var customerId = await CreateCustomerAsync(owner, 88_324, "Private customer");
        await InsertOrderAsync(
            owner.TenantId, customerId, 1001, "IRR", 120_000m, paymentStatus: PaymentStatus.Verified);

        using var response = await stranger.Client.GetAsync(
            new Uri($"/api/v1/merchant/customers/{customerId}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("customer_not_found", problem!.Code);
    }

    // ------------------------------------------------------------------
    // Seeding and API helpers
    // ------------------------------------------------------------------

    /// <summary>
    /// Compares two instants at millisecond resolution: PostgreSQL <c>timestamptz</c> stores microseconds while
    /// <see cref="DateTimeOffset"/> carries 100 ns ticks, so the round-trip legitimately loses the sub-microsecond
    /// part.
    /// </summary>
    private static void AssertSameInstant(DateTimeOffset? expected, DateTimeOffset? actual)
    {
        Assert.NotNull(expected);
        Assert.NotNull(actual);
        Assert.Equal(expected!.Value.ToUnixTimeMilliseconds(), actual!.Value.ToUnixTimeMilliseconds());
    }

    private static async Task<Guid> CreateCustomerAsync(
        MerchantTestClient merchant,
        long telegramUserId,
        string? displayName = null)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/customers", UriKind.Relative),
            new { telegramUserId, displayName });
        response.EnsureSuccessStatusCode();

        var created = await response.Content.ReadFromJsonAsync<IdDto>(_json);
        return created!.Id;
    }

    private Task<Guid> InsertOrderAsync(
        Guid tenantId,
        Guid customerId,
        int orderNumber,
        string currency,
        decimal totalAmount,
        DateTimeOffset? expiresAt = null,
        DateTimeOffset? placedAt = null,
        OrderStatus status = OrderStatus.Pending,
        PaymentStatus paymentStatus = PaymentStatus.AwaitingReceipt) =>
        InsertOrderAsync(
            _factory, tenantId, customerId, orderNumber, currency, totalAmount, expiresAt, placedAt, status, paymentStatus);

    private static async Task<Guid> InsertOrderAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid customerId,
        int orderNumber,
        string currency,
        decimal totalAmount,
        DateTimeOffset? expiresAt = null,
        DateTimeOffset? placedAt = null,
        OrderStatus status = OrderStatus.Pending,
        PaymentStatus paymentStatus = PaymentStatus.AwaitingReceipt)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var timestamp = placedAt ?? DateTimeOffset.UtcNow;
        var order = new Order
        {
            TenantId = tenantId,
            CustomerId = customerId,
            OrderNumber = orderNumber,
            SubtotalAmount = totalAmount,
            ShippingAmount = 0m,
            TotalAmount = totalAmount,
            Currency = currency,
            PaymentMethod = PaymentMethod.CardToCard,
            PaymentStatus = paymentStatus,
            PaymentExpiresAt = expiresAt,
            PlacedAt = timestamp,
            CreatedAt = timestamp,
            UpdatedAt = timestamp,
        };

        foreach (var step in PathTo(status))
        {
            order.TransitionTo(step);
        }

        db.Orders.Add(order);
        await db.SaveChangesAsync();

        return order.Id;
    }

    private static OrderStatus[] PathTo(OrderStatus target) => target switch
    {
        OrderStatus.Pending => [],
        OrderStatus.Confirmed => [OrderStatus.Confirmed],
        OrderStatus.Preparing => [OrderStatus.Confirmed, OrderStatus.Preparing],
        OrderStatus.Shipped => [OrderStatus.Confirmed, OrderStatus.Preparing, OrderStatus.Shipped],
        OrderStatus.Delivered => [OrderStatus.Confirmed, OrderStatus.Preparing, OrderStatus.Shipped, OrderStatus.Delivered],
        OrderStatus.Cancelled => [OrderStatus.Cancelled],
        _ => throw new ArgumentOutOfRangeException(nameof(target), target, "Unsupported order status."),
    };

    private async Task<Order> ReadOrderAsync(Guid tenantId, Guid orderId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.Orders.AsNoTracking().FirstAsync(o => o.Id == orderId);
    }

    private async Task UpdateOrderAsync(Guid tenantId, Guid orderId, Action<Order> mutate)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var order = await db.Orders.FirstAsync(o => o.Id == orderId);
        mutate(order);
        order.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    private async Task SetTenantCurrencyAsync(Guid tenantId, string currency)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        await db.Tenants
            .Where(t => t.Id == tenantId)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.Currency, currency));
    }

    private async Task ClearOutboxAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        await db.OutboxMessages.ExecuteDeleteAsync();
    }

    private async Task<List<OutboxMessage>> ReadReminderRowsAsync(Guid orderId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var rows = await db.OutboxMessages
            .AsNoTracking()
            .Where(m => m.Type == OutboxEventTypes.OrderPaymentReminder)
            .ToListAsync();

        return rows
            .Where(m => JsonSerializer
                .Deserialize<OrderPaymentReminderOutboxPayload>(m.Payload, _json)!
                .OrderId == orderId)
            .ToList();
    }

    private async Task<OutboxMessage> ReadOutboxRowAsync(Guid messageId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.OutboxMessages.AsNoTracking().FirstAsync(m => m.Id == messageId);
    }

    private static async Task<CustomerDto> GetCustomerAsync(MerchantTestClient merchant, Guid customerId)
    {
        return (await merchant.Client.GetFromJsonAsync<CustomerDto>(
            new Uri($"/api/v1/merchant/customers/{customerId}", UriKind.Relative), _json))!;
    }

    private static async Task<CustomerDto> FindListedCustomerAsync(
        MerchantTestClient merchant,
        Guid customerId,
        string query)
    {
        var page = await merchant.Client.GetFromJsonAsync<PagedResult<CustomerDto>>(
            new Uri($"/api/v1/merchant/customers?page=1&pageSize=50&q={Uri.EscapeDataString(query)}", UriKind.Relative),
            _json);

        return Assert.Single(page!.Items, c => c.Id == customerId);
    }

    private async Task<HttpClient> CreateCustomerClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<TokenDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return client;
    }

    private static async Task<PlacedOrderDto> PlaceOrderAsync(string shopSlug, HttpClient customer, object body)
    {
        // v0.5.0: the buyer phone is mandatory on every checkout; the helper adds it so each scenario body stays
        // focused on the field it is testing (payment method, coupon, currency, ...).
        var payload = JsonSerializer.SerializeToNode(body)!.AsObject();
        payload.TryAdd("phone", StorefrontOrderTestData.BuyerPhone);

        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{shopSlug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(payload),
        };
        request.Headers.Add("Idempotency-Key", $"v030b-{Guid.NewGuid():N}");

        using var response = await customer.SendAsync(request);
        if (response.StatusCode != HttpStatusCode.Created)
        {
            throw new InvalidOperationException(
                $"Order placement failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
        }

        return (await response.Content.ReadFromJsonAsync<PlacedOrderDto>(_json))!;
    }

    private static async Task<Guid> CreateProductAsync(
        MerchantTestClient merchant,
        string name,
        decimal price,
        int stock)
    {
        var slug = $"cat-{Guid.NewGuid():N}"[..16];
        using var category = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, isActive = true });
        category.EnsureSuccessStatusCode();
        var categoryId = (await category.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;

        using var product = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock, isActive = true });
        product.EnsureSuccessStatusCode();
        return (await product.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;
    }

    private static async Task<int> GetStockAsync(MerchantTestClient merchant, Guid productId)
    {
        var product = await merchant.Client.GetFromJsonAsync<StockDto>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative), _json);
        return product!.Stock;
    }

    private sealed record IdDto(Guid Id);

    private sealed record TokenDto(string AccessToken);

    private sealed record StockDto(Guid Id, int Stock);

    private sealed record PlacedOrderDto(Guid Id, int OrderNumber, string Status);

    private sealed record ProblemDto(string Code);

    private sealed record CustomerStatsView(
        int OrderCount,
        decimal TotalSpent,
        string Currency,
        DateTimeOffset? LastOrderAt,
        int UnconvertedOrderCount);

    private sealed record CustomerDto(
        Guid Id,
        long TelegramUserId,
        string? DisplayName,
        CustomerStatsView Stats);
}

/// <summary>
/// v0.3.0-b W1 migration <c>AddOrderPaymentReminderSentAt</c> on a throwaway PostgreSQL 16 database: the column is
/// nullable with no default, no <c>UPDATE</c> back-fill is emitted, applying it twice is a no-op, an existing row
/// stays readable with <c>NULL</c>, the hand-written model snapshot matches the runtime model, and <c>Down</c>
/// removes exactly what <c>Up</c> added.
/// </summary>
public sealed class V030bPaymentReminderMigrationTests
{
    private const string _previousMigration = "20261207153410_AddCategorySpecificationTemplate";
    private const string _reminderMigration = "20261207224000_AddOrderPaymentReminderSentAt";

    private readonly ITestOutputHelper _output;

    public V030bPaymentReminderMigrationTests(ITestOutputHelper output)
    {
        _output = output;
    }

    [PostgresFact]
    public async Task ReminderColumn_IsAdditiveNullableAndIdempotent_AndDownDropsIt()
    {
        var baseConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"crm_v030b_reminder_{Guid.NewGuid():N}";

        await CreateDatabaseAsync(baseConnectionString, databaseName);

        try
        {
            var tenantId = Guid.NewGuid();

            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();

            // 1. The schema before this wave.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration);
            }

            // 2. A tenant, a customer and a pending order written the way the previous release wrote them.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Tenants"
                        ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({tenantId}, {"v030b-reminder-shop"}, {"V030b reminder shop"}, {"fa"}, {"IRT"}, true, now(), now())
                    """);

                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Customers" ("Id", "TenantId", "TelegramUserId", "CreatedAt", "UpdatedAt")
                    VALUES ({Guid.NewGuid()}, {tenantId}, {990001}, now(), now())
                    """);
            }

            Guid customerId;
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                customerId = await db.Database
                    .SqlQueryRaw<Guid>("""SELECT "Id" AS "Value" FROM "Customers" WHERE "TenantId" = {0}""", tenantId)
                    .SingleAsync();
            }

            var orderId = Guid.NewGuid();
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Orders"
                        ("Id", "TenantId", "CustomerId", "OrderNumber", "Status", "SubtotalAmount", "ShippingAmount",
                         "TotalAmount", "Currency", "PaymentMethod", "PaymentStatus", "PaymentExpiresAt", "PlacedAt",
                         "CreatedAt", "UpdatedAt")
                    VALUES
                        ({orderId}, {tenantId}, {customerId}, {1001}, {"Pending"}, {100.00m}, {0.00m},
                         {100.00m}, {"IRT"}, {"CardToCard"}, {"AwaitingReceipt"}, now() + interval '20 minutes', now(),
                         now(), now())
                    """);
            }

            // 3. The script: one nullable column, no UPDATE back-fill.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var script = db.GetService<IMigrator>().GenerateScript(_previousMigration, _reminderMigration);
                _output.WriteLine(script);

                Assert.Contains("ADD \"PaymentReminderSentAt\" timestamp with time zone", script, StringComparison.Ordinal);
                Assert.DoesNotContain("NOT NULL", script, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("UPDATE ", script, StringComparison.OrdinalIgnoreCase);
            }

            // 4. Apply twice: the second run must be a clean no-op with the same applied-migration count.
            int appliedAfterFirstRun;
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_reminderMigration);
                appliedAfterFirstRun = (await db.Database.GetAppliedMigrationsAsync()).Count();
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                // Pinned to the same target, not "latest": the point of this step is that re-applying this migration
                // is a no-op. Migrating to latest would also apply newer, unrelated migrations and the count would
                // legitimately change.
                await db.GetService<IMigrator>().MigrateAsync(_reminderMigration);
                var appliedAfterSecondRun = (await db.Database.GetAppliedMigrationsAsync()).Count();
                Assert.Equal(appliedAfterFirstRun, appliedAfterSecondRun);

                // The hand-written Designer/snapshot really describe the runtime model.
                Assert.False(db.Database.HasPendingModelChanges());
            }

            // 5. The pre-existing row is readable, the column is nullable and carries no default.
            tenantContext.SetTenant(tenantId);
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var persistedOrder = await db.Database
                    .SqlQueryRaw<string>("""SELECT "TotalAmount"::text || ':' || "Status"::text AS "Value" FROM "Orders" WHERE "Id" = {0}""", orderId)
                    .SingleAsync();
                Assert.Equal("100.00:Pending", persistedOrder);
                var reminderIsNull = await db.Database
                    .SqlQueryRaw<bool>("""SELECT "PaymentReminderSentAt" IS NULL AS "Value" FROM "Orders" WHERE "Id" = {0}""", orderId)
                    .SingleAsync();
                Assert.True(reminderIsNull);

                var column = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT data_type || ':' || is_nullable || ':' || coalesce(column_default, 'no-default') AS "Value"
                        FROM information_schema.columns
                        WHERE table_name = 'Orders' AND column_name = 'PaymentReminderSentAt'
                        """)
                    .SingleAsync();
                Assert.Equal("timestamp with time zone:YES:no-default", column);
            }

            // 6. Down removes the column and leaves the row itself in place.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration);
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var remainingColumns = await db.Database
                    .SqlQueryRaw<int>("""
                        SELECT count(*)::int AS "Value" FROM information_schema.columns
                        WHERE table_name = 'Orders' AND column_name = 'PaymentReminderSentAt'
                        """)
                    .SingleAsync();
                Assert.Equal(0, remainingColumns);

                var remainingOrders = await db.Database
                    .SqlQueryRaw<int>("""SELECT count(*)::int AS "Value" FROM "Orders" WHERE "Id" = {0}""", orderId)
                    .SingleAsync();
                Assert.Equal(1, remainingOrders);
            }
        }
        finally
        {
            await DropDatabaseAsync(baseConnectionString, databaseName);
        }
    }

    private static string WithDatabase(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = databaseName;
        return builder.ConnectionString;
    }

    private static async Task CreateDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();

        await using var command = connection.CreateCommand();
        command.CommandText = $"CREATE DATABASE \"{databaseName}\"";
        await command.ExecuteNonQueryAsync();
    }

    private static async Task DropDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();

        await using (var terminate = connection.CreateCommand())
        {
            terminate.CommandText =
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity " +
                $"WHERE datname = '{databaseName}' AND pid <> pg_backend_pid()";
            await terminate.ExecuteNonQueryAsync();
        }

        await using var drop = connection.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{databaseName}\"";
        await drop.ExecuteNonQueryAsync();
    }
}
