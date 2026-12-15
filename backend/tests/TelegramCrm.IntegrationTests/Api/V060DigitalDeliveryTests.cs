using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Telegram;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §3.1–§3.6 and §8.2 endpoints 11–19: the code pool, the atomic claim, the all-or-nothing rollback, the
/// seller/queue coupling and the buyer's view. Written against the real PostgreSQL instance because every property proved
/// here (row locks, "all or nothing", stock not decremented twice) is a property of the SQL, not of the C#.
/// </summary>
public sealed class V060DigitalDeliveryTests
{
    // Created per test and disposed with it, like the rest of the API suite: a shared fixture would let one money-path
    // assertion observe another's rows.
    private CrmApiFactory _factory = null!;

    [PostgresFact]
    public async Task CodePool_DeliversDistinctCodes_AndNeverDecrementsStockTwice()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93001);
        await EnableCardToCardAsync(merchant);

        // Stock starts at zero: the pool, not the product form, is the source of truth when SyncStockWithCodePool is on.
        var productId = await CreateProductAsync(merchant, "لایسنس نرم‌افزار", 500_000m, stock: 0);
        var config = await ConfigureAsync(merchant, productId, syncStockWithCodePool: true);
        Assert.Equal("CodePool", config.DeliveryType);
        Assert.True(config.SyncStockWithCodePool);

        var added = await AddCodesAsync(merchant, productId, "ALPHA-0001", "ALPHA-0002");
        Assert.Equal(2, added.Added);
        Assert.Equal(2, added.FreeCodeCount);
        Assert.Equal(2, await GetStockAsync(merchant, productId));

        var movements = await WithDbAsync(_factory, merchant.TenantId, db => db.StockMovements
            .IgnoreQueryFilters()
            .Where(m => m.ProductId == productId && m.Source == StockMovementSource.DigitalCodeAdded)
            .ToListAsync());
        Assert.Equal(2, movements.Count);
        Assert.All(movements, m => Assert.Equal(1, m.Delta));

        using var customer = await CreateCustomerAsync(_factory, 94001);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 2);
        Assert.Equal("AwaitingReceipt", placed.PaymentStatus);
        Assert.Equal(0, await GetStockAsync(merchant, productId));

        // Nothing is claimed and nothing is shown before the payment gate opens.
        var unpaidView = await GetBuyerOrderAsync(customer, merchant.Slug, placed.Id);
        Assert.Empty(unpaidView.DigitalDeliveries ?? []);

        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        var approved = await ApproveAsync(merchant, placed.Id);
        Assert.Equal("Verified", approved.PaymentStatus);

        var rows = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .Where(d => d.OrderId == placed.Id)
            .ToListAsync());
        var row = Assert.Single(rows);
        Assert.Equal(DigitalDeliveryStatus.Delivered, row.Status);
        Assert.Equal(DigitalDeliveryType.CodePool, row.DeliveryType);

        var items = JsonSerializer.Deserialize<List<BuyerItemDto>>(row.DeliveredItemsJson, Json)!;
        Assert.Equal(2, items.Count);
        Assert.Equal("ALPHA-0001|ALPHA-0002", string.Join("|", items.Select(i => i.Value).OrderBy(v => v)));
        Assert.Equal(2, items.Select(i => i.Value).Distinct().Count());

        // The claim must not touch the product stock: only the order placement did (2 -> 0).
        Assert.Equal(0, await GetStockAsync(merchant, productId));

        var codes = await WithDbAsync(_factory, merchant.TenantId, db => db.ProductDigitalCodes
            .IgnoreQueryFilters()
            .Where(c => c.ProductId == productId)
            .ToListAsync());
        Assert.Equal(2, codes.Count);
        Assert.All(codes, c => Assert.True(c.IsClaimed));
        Assert.All(codes, c => Assert.Equal(placed.Id, c.ClaimedOrderId));

        var ready = await WithDbAsync(_factory, merchant.TenantId, db => db.OutboxMessages
            .IgnoreQueryFilters()
            .Where(o => o.TenantId == merchant.TenantId && o.Type == "digital.delivery.ready")
            .CountAsync());
        Assert.Equal(1, ready);

        // v0.6.2 §1 — the queue is where production lost this DM: the notifier wrapped the t.me shop link in a web_app
        // button, the Bot API answered «400 BUTTON_URL_INVALID», and the buyer never got the codes. Drain it and read
        // the recorded wire call: one inline *url* button opening the shop Mini App.
        await DrainOutboxAsync(_factory);
        var deliveryDm = Assert.Single(
            _factory.TelegramSender.Messages,
            message => message.ChatId == 94001 && message.Text.Contains("تحویل خودکار", StringComparison.Ordinal));
        Assert.Equal("مشاهده سفارش", deliveryDm.ButtonText);
        Assert.NotNull(deliveryDm.ButtonUrl);
        Assert.StartsWith("https://t.me/", deliveryDm.ButtonUrl, StringComparison.Ordinal);
        Assert.EndsWith($"?startapp=shop_{merchant.Slug}", deliveryDm.ButtonUrl, StringComparison.Ordinal);

        var buyerView = await GetBuyerOrderAsync(customer, merchant.Slug, placed.Id);
        var card = Assert.Single(buyerView.DigitalDeliveries!);
        Assert.Equal(row.Id, card.DeliveryId);
        Assert.Equal("CodePool", card.DeliveryType);
        Assert.Equal("Delivered", card.Status);
        Assert.Equal(2, card.Items.Count);
        Assert.Null(card.File);
    }

    [PostgresFact]
    public async Task ShortPool_RollsBackEveryClaim_ThenRetryAfterRestockDelivers()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93002);
        await EnableCardToCardAsync(merchant);

        var productId = await CreateProductAsync(merchant, "اشتراک سه‌ماهه", 300_000m, stock: 5);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false);
        await AddCodesAsync(merchant, productId, "BETA-9001", "BETA-9002");

        using var customer = await CreateCustomerAsync(_factory, 94002);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 3);
        Assert.Equal(2, await GetStockAsync(merchant, productId));

        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        await ApproveAsync(merchant, placed.Id);

        var row = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .SingleAsync(d => d.OrderId == placed.Id));
        Assert.Equal(DigitalDeliveryStatus.OutOfStock, row.Status);
        Assert.Equal("[]", row.DeliveredItemsJson);

        // All-or-nothing: the two available codes must be back to free, not half-claimed.
        var claimed = await WithDbAsync(_factory, merchant.TenantId, db => db.ProductDigitalCodes
            .IgnoreQueryFilters()
            .CountAsync(c => c.ProductId == productId && c.IsClaimed));
        Assert.Equal(0, claimed);

        var sellerOutbox = await WithDbAsync(_factory, merchant.TenantId, db => db.OutboxMessages
            .IgnoreQueryFilters()
            .CountAsync(o => o.TenantId == merchant.TenantId && o.Type == "digital.delivery.out_of_stock"));
        Assert.Equal(1, sellerOutbox);

        // An out-of-stock item is not silently shown to the buyer as delivered.
        var beforePaymentView = await GetBuyerOrderAsync(customer, merchant.Slug, placed.Id);
        Assert.Empty(beforePaymentView.DigitalDeliveries ?? []);

        await AddCodesAsync(merchant, productId, "BETA-9003");

        var retry = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/orders/{placed.Id}/digital-delivery/retry", UriKind.Relative), null);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        var retried = await retry.Content.ReadFromJsonAsync<RetryDto>(Json);
        Assert.NotNull(retried);
        Assert.Equal(1, retried!.Delivered);
        Assert.Equal(0, retried.OutOfStock);

        var after = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .SingleAsync(d => d.OrderId == placed.Id));
        Assert.Equal(DigitalDeliveryStatus.Delivered, after.Status);
        var items = JsonSerializer.Deserialize<List<BuyerItemDto>>(after.DeliveredItemsJson, Json)!;
        Assert.Equal(3, items.Count);
        Assert.Equal(3, items.Select(i => i.Value).Distinct().Count());

        var claimedNow = await WithDbAsync(_factory, merchant.TenantId, db => db.ProductDigitalCodes
            .IgnoreQueryFilters()
            .CountAsync(c => c.ProductId == productId && c.IsClaimed));
        Assert.Equal(3, claimedNow);
        Assert.Equal(2, await GetStockAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task CancelAfterDelivery_KeepsTheClaimedCodes_AndRestoresStockExactlyOnce()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93003);
        await EnableCardToCardAsync(merchant);

        var productId = await CreateProductAsync(merchant, "کیفیت چرم", 800m, stock: 4);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false);
        await AddCodesAsync(merchant, productId, "GAMMA-0001");

        using var customer = await CreateCustomerAsync(_factory, 94003);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 1);
        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        await ApproveAsync(merchant, placed.Id);
        Assert.Equal(3, await GetStockAsync(merchant, productId));

        var cancel = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/orders/{placed.Id}/status", UriKind.Relative),
            new { status = "Cancelled", reason = "مشتری انصراف داد" });
        Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);

        // §3.5: a delivered code is never returned to the pool, and the ledger row survives the cancellation.
        var codes = await WithDbAsync(_factory, merchant.TenantId, db => db.ProductDigitalCodes
            .IgnoreQueryFilters()
            .Where(c => c.ProductId == productId)
            .ToListAsync());
        var code = Assert.Single(codes);
        Assert.True(code.IsClaimed);
        Assert.Equal(placed.Id, code.ClaimedOrderId);

        var delivery = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .SingleAsync(d => d.OrderId == placed.Id));
        Assert.Equal(DigitalDeliveryStatus.Delivered, delivery.Status);

        // Stock came back once; a second cancel attempt must not restore it again.
        Assert.Equal(4, await GetStockAsync(merchant, productId));
        var secondCancel = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/orders/{placed.Id}/status", UriKind.Relative),
            new { status = "Cancelled", reason = "دوباره" });
        Assert.Equal(HttpStatusCode.Conflict, secondCancel.StatusCode);
        Assert.Equal(4, await GetStockAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task Resend_BeforePayment_IsAConflict_AndDoesNotClaim_AfterPaymentItIsThrottled()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93004);
        await EnableCardToCardAsync(merchant);

        var productId = await CreateProductAsync(merchant, "پادکست آموزشی", 200_000m, stock: 3);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false);
        await AddCodesAsync(merchant, productId, "DELTA-0001");

        using var customer = await CreateCustomerAsync(_factory, 94004);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 1);

        var resendUri = new Uri(
            $"/api/v1/storefront/{merchant.Slug}/orders/{placed.Id}/digital-delivery/resend-telegram",
            UriKind.Relative);
        var unpaid = await customer.PostAsync(resendUri, null);
        Assert.Equal(HttpStatusCode.Conflict, unpaid.StatusCode);
        Assert.Contains("digital_delivery_not_paid", await unpaid.Content.ReadAsStringAsync());

        // The gate held: the code is still free and no ledger row was created.
        Assert.Equal(
            0,
            await WithDbAsync(_factory, merchant.TenantId, db => db.ProductDigitalCodes
                .IgnoreQueryFilters()
                .CountAsync(c => c.ProductId == productId && c.IsClaimed)));
        Assert.False(await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .AnyAsync(d => d.OrderId == placed.Id)));

        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        await ApproveAsync(merchant, placed.Id);

        for (var i = 0; i < 3; i++)
        {
            var ok = await customer.PostAsync(resendUri, null);
            Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
            var body = await ok.Content.ReadFromJsonAsync<ResendDto>(Json);
            Assert.True(body!.Sent);
        }

        var limited = await customer.PostAsync(resendUri, null);
        var limitedBody = await limited.Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.Contains("digital_resend_rate_limited", limitedBody);
        Assert.Contains("retryAfterSeconds", limitedBody);
    }

    [PostgresFact]
    public async Task FileUpload_RejectsHostileExtensions_EmptyAndOversizedFiles_AndAcceptsAPdf()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93005);
        var productId = await CreateProductAsync(merchant, "کتاب صوتی", 150_000m, stock: 1);
        var uploadUri = new Uri($"/api/v1/merchant/products/{productId}/digital-delivery/file", UriKind.Relative);

        using (var svg = CreateFileForm("<svg/>"u8.ToArray(), "image/svg+xml", "cover.svg"))
        {
            var resp = await merchant.Client.PostAsync(uploadUri, svg);
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, resp.StatusCode);
        }

        using (var html = CreateFileForm("<html></html>"u8.ToArray(), "text/html", "invoice.html"))
        {
            var resp = await merchant.Client.PostAsync(uploadUri, html);
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, resp.StatusCode);
        }

        using (var doubleExt = CreateFileForm(PngHeader, "application/octet-stream", "invoice.pdf.exe"))
        {
            var resp = await merchant.Client.PostAsync(uploadUri, doubleExt);
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, resp.StatusCode);
        }

        using (var empty = CreateFileForm([], "text/plain", "empty.txt"))
        {
            var resp = await merchant.Client.PostAsync(uploadUri, empty);
            Assert.Equal(HttpStatusCode.UnprocessableEntity, resp.StatusCode);
            Assert.Contains("empty_file", await resp.Content.ReadAsStringAsync());
        }

        var oversized = new byte[(20 * 1024 * 1024) + 1];
        "%PDF-"u8.CopyTo(oversized);
        using (var big = CreateFileForm(oversized, "application/pdf", "huge.pdf"))
        {
            var resp = await merchant.Client.PostAsync(uploadUri, big);
            Assert.Equal(HttpStatusCode.UnprocessableEntity, resp.StatusCode);
            Assert.Contains("file_too_large", await resp.Content.ReadAsStringAsync());
        }

        const string pdf = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
        using (var good = CreateFileForm(System.Text.Encoding.UTF8.GetBytes(pdf), "application/pdf", "guide.pdf"))
        {
            var resp = await merchant.Client.PostAsync(uploadUri, good);
            Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
            var config = await resp.Content.ReadFromJsonAsync<DigitalConfigDto>(Json);
            Assert.Equal("FileAsset", config!.DeliveryType);
            Assert.Equal("guide.pdf", config.File!.FileName);
            Assert.Equal("application/pdf", config.File.ContentType);
        }
    }

    private sealed record ResendDto(bool Sent);

    private static async Task DrainOutboxAsync(CrmApiFactory factory)
    {
        var processor = factory.Services.GetRequiredService<OutboxProcessor>();
        int batch;
        while ((batch = await processor.ProcessBatchAsync()) > 0)
        {
        }
    }
}
