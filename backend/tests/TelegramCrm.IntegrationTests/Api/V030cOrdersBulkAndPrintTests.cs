using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-c lane B1 (contract §2.1–§2.4): the five advanced order filters, the filter-option facets, the
/// bulk status endpoint and the print-data payload.
/// </summary>
/// <remarks>
/// Everything runs against the real host over HTTP; the order-shaping helpers write through the real
/// <see cref="CrmDbContext"/> because the public API cannot choose an order number, a creation instant or a
/// coupon snapshot. The bulk assertions deliberately go through the single-order read endpoints afterwards,
/// so «the batch reported success» is proven by the order actually having moved — including the stock ledger,
/// the append-only history and the outbox row the single-order path already writes.
/// </remarks>
public sealed class V030cOrdersBulkAndPrintTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030cOrdersBulkAndPrintTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    // ---------------------------------------------------------------------------------------------------
    // §2.1 — advanced list filters
    // ---------------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task List_ProvinceFilter_IsCaseInsensitiveAndTrimmed()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98201);
        await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending, province: "Tehran", city: "Tehran");
        await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending, province: "tehran ", city: "Karaj");
        await SeedOrderAsync(merchant.TenantId, 1003, OrderStatus.Pending, province: "Shiraz", city: "Shiraz");

        var uppercase = await ListAsync(merchant, $"?province={Uri.EscapeDataString("  TEHRAN  ")}");
        Assert.Equal(2, uppercase.Total);
        Assert.Equal(1002, uppercase.Items[0].OrderNumber);
        Assert.Equal(1001, uppercase.Items[1].OrderNumber);

        // A literal wildcard is escaped, not interpreted: it must not degrade into «match everything».
        var wildcard = await ListAsync(merchant, "?province=%25");
        Assert.Equal(0, wildcard.Total);

        var none = await ListAsync(merchant, "?province=Isfahan");
        Assert.Equal(0, none.Total);

        // Blank still means «no filter», like every other optional parameter.
        var blank = await ListAsync(merchant, "?province=%20%20");
        Assert.Equal(3, blank.Total);
    }

    [PostgresFact]
    public async Task List_CityFilter_IsExactEqualityOnTheTrimmedValue()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98202);
        await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending, province: "Tehran", city: "Tehran");
        await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending, province: "Tehran", city: "tehran");
        await SeedOrderAsync(merchant.TenantId, 1003, OrderStatus.Pending, province: "Tehran", city: "Karaj");

        var exact = await ListAsync(merchant, $"?city={Uri.EscapeDataString(" Tehran ")}");
        Assert.Equal(1, exact.Total);
        Assert.Equal(1001, exact.Items[0].OrderNumber);

        // Unlike province, the contract pins city to exact equality — different casing is a different value.
        Assert.Equal(1, (await ListAsync(merchant, "?city=tehran")).Total);
        Assert.Equal(0, (await ListAsync(merchant, "?city=TEHRAN")).Total);

        var combined = await ListAsync(merchant, "?province=tehran&city=Karaj");
        Assert.Equal(1, combined.Total);
        Assert.Equal(1003, combined.Items[0].OrderNumber);
    }

    [PostgresFact]
    public async Task List_CategoryFilter_IncludesDescendants_AndStaysTenantScoped()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98203);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 98204);

        var root = await SeedGlobalCategoryAsync("پوشاک", parentId: null);
        var child = await SeedGlobalCategoryAsync("تیشرت", root);
        var other = await SeedGlobalCategoryAsync("دیجیتال", parentId: null);

        var rootProduct = await SeedProductAsync(merchant.TenantId, root, "لباس", 100_000m, stock: 5);
        var childProduct = await SeedProductAsync(merchant.TenantId, child, "تیشرت", 250_000m, stock: 5);
        var otherProduct = await SeedProductAsync(merchant.TenantId, other, "هدفون", 900_000m, stock: 5);

        await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending, lines: [new(rootProduct, "لباس", 1, 100_000m)]);
        await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending, lines: [new(childProduct, "تیشرت", 2, 250_000m)]);
        await SeedOrderAsync(merchant.TenantId, 1003, OrderStatus.Pending, lines: [new(otherProduct, "هدفون", 1, 900_000m)]);

        // A foreign tenant's order in the very same global category tree must never surface.
        var strangerProduct = await SeedProductAsync(stranger.TenantId, child, "لباس", 1m, stock: 1);
        await SeedOrderAsync(stranger.TenantId, 1001, OrderStatus.Pending, lines: [new(strangerProduct, "لباس", 1, 1m)]);

        var byRoot = await ListAsync(merchant, $"?globalCategoryId={root}");
        Assert.Equal(2, byRoot.Total);
        Assert.Equal(1002, byRoot.Items[0].OrderNumber);
        Assert.Equal(1001, byRoot.Items[1].OrderNumber);

        var byChild = await ListAsync(merchant, $"?globalCategoryId={child}");
        Assert.Equal(1, byChild.Total);
        Assert.Equal(1002, byChild.Items[0].OrderNumber);

        // Unknown global category id: canonical 404, never an empty page that hides a bad id.
        using (var unknownResponse = await merchant.Client.GetAsync(
                   new Uri($"/api/v1/merchant/orders?globalCategoryId={Guid.NewGuid()}", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, unknownResponse.StatusCode);
            Assert.Equal("global_category_not_found", (await ReadJsonAsync(unknownResponse)).GetProperty("code").GetString());
        }
        var otherBranch = await ListAsync(merchant, $"?globalCategoryId={other}");
        Assert.Equal(1, otherBranch.Total);
        Assert.Equal(1003, otherBranch.Items[0].OrderNumber);
    }

    [PostgresFact]
    public async Task List_ProductFilter_MatchesAnyItemOfTheOrder()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98205);
        var category = await SeedCategoryAsync(merchant.TenantId, "کالا", "cat");
        var first = await SeedProductAsync(merchant.TenantId, category, "ماگ", 90_000m, stock: 5);
        var second = await SeedProductAsync(merchant.TenantId, category, "قاشق", 20_000m, stock: 5);
        var third = await SeedProductAsync(merchant.TenantId, category, "چنگال", 25_000m, stock: 5);

        await SeedOrderAsync(
            merchant.TenantId,
            1001,
            OrderStatus.Pending,
            lines: [new(first, "ماگ", 1, 90_000m), new(second, "قاشق", 2, 20_000m)]);
        await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending, lines: [new(third, "چنگال", 1, 25_000m)]);

        var bySecondItem = await ListAsync(merchant, $"?productId={second}");
        Assert.Equal(1, bySecondItem.Total);
        Assert.Equal(1001, bySecondItem.Items[0].OrderNumber);

        Assert.Equal(0, (await ListAsync(merchant, $"?productId={Guid.NewGuid()}")).Total);
    }

    [PostgresFact]
    public async Task List_DateRange_IsInclusiveOnCreatedAt_AndRejectsAnInvertedRange()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98206);
        var instant = new DateTimeOffset(2026, 1, 15, 8, 30, 0, TimeSpan.Zero);

        await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending, createdAt: instant);
        await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending, createdAt: instant.AddHours(2));

        var lowerBound = Format(instant);
        var upperBound = Format(instant.AddHours(2));

        // Both ends are inclusive: the lower bound alone keeps both rows, the paired bounds keep both too.
        Assert.Equal(2, (await ListAsync(merchant, $"?fromDate={lowerBound}")).Total);
        Assert.Equal(2, (await ListAsync(merchant, $"?toDate={upperBound}")).Total);

        var exactInstant = await ListAsync(merchant, $"?fromDate={lowerBound}&toDate={lowerBound}");
        Assert.Equal(1, exactInstant.Total);
        Assert.Equal(1001, exactInstant.Items[0].OrderNumber);

        var exclusiveWindow = await ListAsync(
            merchant,
            $"?fromDate={Format(instant.AddSeconds(1))}&toDate={upperBound}");
        Assert.Equal(1, exclusiveWindow.Total);
        Assert.Equal(1002, exclusiveWindow.Items[0].OrderNumber);

        using var inverted = await merchant.Client.GetAsync(
            new Uri(
                $"/api/v1/merchant/orders?fromDate={upperBound}&toDate={lowerBound}",
                UriKind.Relative));

        Assert.Equal(HttpStatusCode.BadRequest, inverted.StatusCode);
        var problem = await ReadJsonAsync(inverted);
        Assert.Equal("invalid_date_range", problem.GetProperty("code").GetString());
        Assert.Equal(400, problem.GetProperty("status").GetInt32());
    }

    // ---------------------------------------------------------------------------------------------------
    // §2.2 — filter options
    // ---------------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task FilterOptions_ReturnsDistinctSortedFacets_OfThisTenantOnly()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98207);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 98208);

        await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending, province: "Tehran", city: "Tehran");
        await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending, province: "Tehran", city: "Karaj");
        await SeedOrderAsync(merchant.TenantId, 1003, OrderStatus.Pending, province: " Tehran ", city: "Tehran ");
        await SeedOrderAsync(merchant.TenantId, 1004, OrderStatus.Pending, province: "  ", city: "Nowhere");
        await SeedOrderAsync(stranger.TenantId, 1001, OrderStatus.Pending, province: "Shiraz", city: "Shiraz");

        using var response = await merchant.Client.GetAsync(
            new Uri("/api/v1/merchant/orders/filter-options", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var body = await ReadJsonAsync(response);

        var provinces = body.GetProperty("provinces").EnumerateArray().Select(v => v.GetString()).ToArray();
        Assert.Equal("Tehran", Assert.Single(provinces));

        var cities = body.GetProperty("cities").EnumerateArray().ToArray();
        Assert.Equal(2, cities.Length);
        Assert.Equal("Tehran", cities[0].GetProperty("province").GetString());
        Assert.Equal("Karaj", cities[0].GetProperty("city").GetString());
        Assert.Equal("Tehran", cities[1].GetProperty("province").GetString());
        Assert.Equal("Tehran", cities[1].GetProperty("city").GetString());
    }

    // ---------------------------------------------------------------------------------------------------
    // §2.3 — bulk status
    // ---------------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task BulkStatus_ReportsEachOrder_AndNeverAbortsTheBatch()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98209);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 98210);

        var pending = await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending);
        var delivered = await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Delivered);
        var foreign = await SeedOrderAsync(stranger.TenantId, 1001, OrderStatus.Pending);
        var unknown = Guid.NewGuid();

        var result = await BulkAsync(merchant, new object[]
        {
            pending,
            delivered,
            unknown,
            foreign,
        }, "Confirmed", note: "تأیید گروهی");

        Assert.Equal(4, result.TotalRequested);
        Assert.Equal(1, result.SucceededCount);
        Assert.Equal(3, result.FailedCount);

        Assert.Equal(pending, result.Results[0].OrderId);
        Assert.True(result.Results[0].Succeeded);
        Assert.Equal(1001, result.Results[0].OrderNumber);
        Assert.Null(result.Results[0].ErrorCode);

        Assert.Equal(delivered, result.Results[1].OrderId);
        Assert.False(result.Results[1].Succeeded);
        Assert.Equal(1002, result.Results[1].OrderNumber);
        Assert.Equal("invalid_status_transition", result.Results[1].ErrorCode);

        // Unknown and foreign ids answer identically: no cross-tenant existence oracle.
        Assert.Equal(unknown, result.Results[2].OrderId);
        Assert.False(result.Results[2].Succeeded);
        Assert.Null(result.Results[2].OrderNumber);
        Assert.Equal("order_not_found", result.Results[2].ErrorCode);

        Assert.Equal(foreign, result.Results[3].OrderId);
        Assert.False(result.Results[3].Succeeded);
        Assert.Null(result.Results[3].OrderNumber);
        Assert.Equal("order_not_found", result.Results[3].ErrorCode);

        // The successful row really moved, with the note recorded by the existing single-order path.
        var moved = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/orders/{pending}", _json);
        Assert.Equal("Confirmed", moved.GetProperty("status").GetString());

        var history = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/orders/{pending}/history", _json);
        Assert.Contains(
            history.EnumerateArray(),
            entry => entry.GetProperty("toStatus").GetString() == "Confirmed" &&
                     entry.GetProperty("reason").GetString() == "تأیید گروهی");

        // The rejected row is untouched; the foreign row is still invisible to this tenant.
        var untouched = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/orders/{delivered}", _json);
        Assert.Equal("Delivered", untouched.GetProperty("status").GetString());

        using var masked = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/orders/{foreign}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, masked.StatusCode);
    }

    [PostgresFact]
    public async Task BulkStatus_SkipsDuplicates_AndRejectsBadShape()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98211);
        var first = await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending);
        var second = await SeedOrderAsync(merchant.TenantId, 1002, OrderStatus.Pending);

        var deduped = await BulkAsync(merchant, new object[] { first, first, second }, "Confirmed");
        Assert.Equal(2, deduped.TotalRequested);
        Assert.Equal(2, deduped.SucceededCount);
        Assert.Equal(0, deduped.FailedCount);

        using var badStatus = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/bulk-status",
            new { orderIds = new[] { second }, targetStatus = "Teleported", mode = "partial" });
        Assert.Equal(HttpStatusCode.BadRequest, badStatus.StatusCode);
        Assert.Equal("invalid_status", (await ReadJsonAsync(badStatus)).GetProperty("code").GetString());

        var tooMany = Enumerable.Range(0, 51).Select(_ => Guid.NewGuid()).ToArray();
        using var overflow = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/bulk-status",
            new { orderIds = tooMany, targetStatus = "Confirmed" });
        Assert.Equal(HttpStatusCode.BadRequest, overflow.StatusCode);
        var overflowBody = await ReadJsonAsync(overflow);
        Assert.Equal("validation_failed", overflowBody.GetProperty("code").GetString());
        Assert.True(overflowBody.TryGetProperty("errors", out _));

        using var empty = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/bulk-status",
            new { orderIds = Array.Empty<Guid>(), targetStatus = "Confirmed" });
        Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);
    }

    [PostgresFact]
    public async Task BulkStatus_Cancel_RestoresStock_AndWritesLedgerHistoryAndOutbox()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98212);
        var productId = await CreateProductAsync(merchant.Client, stock: 20);

        var buyer = await LoginAsync(_factory.CreateClient(), 98213);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);

        using var orderRequest = new HttpRequestMessage(
            HttpMethod.Post,
            $"/api/v1/storefront/{merchant.Slug}/orders")
        {
            Content = JsonContent.Create(
                new { items = new[] { new { productId, quantity = 2 } }, addressId, phone = StorefrontOrderTestData.BuyerPhone },
                options: _json),
        };
        orderRequest.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString("N"));
        using var placed = await buyer.SendAsync(orderRequest);
        Assert.Equal(HttpStatusCode.Created, placed.StatusCode);

        var placedJson = await ReadJsonAsync(placed);
        var orderId = placedJson.GetProperty("id").GetGuid();
        var orderNumber = placedJson.GetProperty("orderNumber").GetInt32();

        var before = await StockOfAsync(merchant, productId);
        Assert.Equal(18, before);
        var outboxBefore = await CountStatusChangedAsync(merchant.TenantId, orderId);
        var stockRowsBefore = (await StockHistoryAsync(merchant, productId)).Total;

        var result = await BulkAsync(merchant, new object[] { orderId }, "Cancelled", note: "انصراف مشتری");
        Assert.Equal(1, result.TotalRequested);
        Assert.Equal(1, result.SucceededCount);
        Assert.True(result.Results[0].Succeeded);
        Assert.Equal(orderNumber, result.Results[0].OrderNumber);

        // Stock came back through the same atomic path the single-order cancel uses…
        Assert.Equal(20, await StockOfAsync(merchant, productId));

        // …with its ledger row…
        var stockHistory = await StockHistoryAsync(merchant, productId);
        Assert.Equal(stockRowsBefore + 1, stockHistory.Total);
        Assert.Equal("OrderCancelled", stockHistory.Items[0].Source);
        Assert.Equal(2, stockHistory.Items[0].Delta);
        Assert.Equal(orderNumber, stockHistory.Items[0].OrderNumber);

        // …its append-only history row…
        var history = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/orders/{orderId}/history", _json);
        Assert.Contains(
            history.EnumerateArray(),
            entry => entry.GetProperty("toStatus").GetString() == "Cancelled");

        // …and its outbox message, written in the same transaction.
        var outboxAfter = await CountStatusChangedAsync(merchant.TenantId, orderId);
        Assert.Equal(outboxBefore + 1, outboxAfter);

        buyer.Dispose();
    }

    // ---------------------------------------------------------------------------------------------------
    // §2.4 — print data
    // ---------------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task PrintData_ReturnsTheFullDocumentPayload_WithShopHeader()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98214);

        using (var settings = await merchant.Client.PutAsJsonAsync(
                   "/api/v1/merchant/settings",
                   new
                   {
                       // ShopSetting values are JSON documents, so each string is JSON-quoted.
                       settings = new[]
                       {
                           new { key = "support_phone", value = JsonSerializer.Serialize("021-88776655") },
                           new { key = "shop_address", value = JsonSerializer.Serialize("خیابان ولیعصر، پلاک ۱۲") },
                       },
                   }))
        {
            Assert.True(
                settings.StatusCode == HttpStatusCode.OK,
                $"settings PUT failed: {(int)settings.StatusCode} {await settings.Content.ReadAsStringAsync()}");
        }

        var category = await SeedCategoryAsync(merchant.TenantId, "کالا", "cat");
        var mug = await SeedProductAsync(merchant.TenantId, category, "ماگ سرامیکی", 120_000m, stock: 5);
        var spoon = await SeedProductAsync(merchant.TenantId, category, "قاشق چوبی", 15_000m, stock: 5);
        var createdAt = new DateTimeOffset(2026, 2, 3, 10, 20, 30, TimeSpan.Zero);

        var orderId = await SeedOrderAsync(
            merchant.TenantId,
            1001,
            OrderStatus.Pending,
            province: "Tehran",
            city: "Tehran",
            createdAt: createdAt,
            lines: [new(mug, "ماگ سرامیکی", 1, 120_000m), new(spoon, "قاشق چوبی", 2, 15_000m)],
            subtotal: 150_000m,
            couponCode: "SAVE10",
            couponDiscount: 10_000m,
            shipping: 15_000m,
            recipientName: "زهرا نوری",
            recipientPhone: "0912****0001",
            address: "خیابان انقلاب، پلاک ۵",
            postalCode: "1416734511",
            shippingMethod: "پست پیشتاز",
            note: "لطفاً پیچیده شود");

        var payload = await PrintDataAsync(merchant, new[] { orderId });

        var shop = payload.GetProperty("shop");
        Assert.Equal($"Shop {merchant.Slug}", shop.GetProperty("name").GetString());
        Assert.Equal("021-88776655", shop.GetProperty("phone").GetString());
        Assert.Equal("خیابان ولیعصر، پلاک ۱۲", shop.GetProperty("address").GetString());
        // No logo uploaded: the member is present and null, never a broken URL.
        Assert.True(shop.TryGetProperty("logoUrl", out var logo));
        Assert.Equal(JsonValueKind.Null, logo.ValueKind);

        var document = Assert.Single(payload.GetProperty("orders").EnumerateArray());
        Assert.Equal(orderId, document.GetProperty("orderId").GetGuid());
        Assert.Equal(1001, document.GetProperty("orderNumber").GetInt32());
        Assert.StartsWith("2026-02-03T10:20:30", document.GetProperty("placedAtUtc").GetString(), StringComparison.Ordinal);
        Assert.Equal("Pending", document.GetProperty("status").GetString());
        Assert.Equal("CardToCard", document.GetProperty("paymentMethod").GetString());
        Assert.Equal("NotRequired", document.GetProperty("paymentStatus").GetString());
        Assert.Equal("Tehran", document.GetProperty("shippingProvince").GetString());
        Assert.Equal("Tehran", document.GetProperty("shippingCity").GetString());
        Assert.Equal("خیابان انقلاب، پلاک ۵", document.GetProperty("shippingAddress").GetString());
        Assert.Equal("1416734511", document.GetProperty("shippingPostalCode").GetString());
        Assert.Equal("پست پیشتاز", document.GetProperty("shippingMethodName").GetString());
        Assert.Equal("زهرا نوری", document.GetProperty("recipientName").GetString());
        Assert.Equal("0912****0001", document.GetProperty("recipientPhone").GetString());
        Assert.Equal("لطفاً پیچیده شود", document.GetProperty("customerNote").GetString());
        Assert.Equal(150_000m, document.GetProperty("subtotalAmount").GetDecimal());
        Assert.Equal(10_000m, document.GetProperty("discountAmount").GetDecimal());
        Assert.Equal("SAVE10", document.GetProperty("couponCode").GetString());
        Assert.Equal(15_000m, document.GetProperty("shippingAmount").GetDecimal());
        Assert.Equal(155_000m, document.GetProperty("totalAmount").GetDecimal());
        Assert.Equal("IRR", document.GetProperty("currency").GetString());
        Assert.Equal(JsonValueKind.Null, document.GetProperty("carrierName").ValueKind);
        Assert.Equal(JsonValueKind.Null, document.GetProperty("trackingCode").ValueKind);

        // Lines are printed in a deterministic (ordinal by title) order regardless of insertion order.
        var lines = document.GetProperty("items").EnumerateArray().ToArray();
        Assert.Equal(2, lines.Length);
        Assert.Equal("قاشق چوبی", lines[0].GetProperty("productTitle").GetString());
        Assert.Equal(2, lines[0].GetProperty("quantity").GetInt32());
        Assert.Equal(15_000m, lines[0].GetProperty("unitPrice").GetDecimal());
        Assert.Equal(30_000m, lines[0].GetProperty("lineTotal").GetDecimal());
        Assert.Equal("ماگ سرامیکی", lines[1].GetProperty("productTitle").GetString());
        Assert.Equal(120_000m, lines[1].GetProperty("lineTotal").GetDecimal());
    }

    [PostgresFact]
    public async Task PrintData_FailsClosed_AndForeignIdsLookUnknown()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98215);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 98216);

        var mine = await SeedOrderAsync(merchant.TenantId, 1001, OrderStatus.Pending);
        var foreign = await SeedOrderAsync(stranger.TenantId, 1001, OrderStatus.Pending);

        await AssertNotFoundAsync(merchant, new[] { Guid.NewGuid() });
        await AssertNotFoundAsync(merchant, new[] { foreign });

        // One bad id in a valid batch still fails the whole document set.
        await AssertNotFoundAsync(merchant, new[] { mine, foreign });

        // Duplicates are printed once.
        var payload = await PrintDataAsync(merchant, new[] { mine, mine });
        Assert.Single(payload.GetProperty("orders").EnumerateArray());

        using var empty = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/print-data",
            new { orderIds = Array.Empty<Guid>() });
        Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);

        var tooMany = Enumerable.Range(0, 51).Select(_ => Guid.NewGuid()).ToArray();
        using var overflow = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/print-data",
            new { orderIds = tooMany });
        Assert.Equal(HttpStatusCode.BadRequest, overflow.StatusCode);
    }

    // ---------------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------------

    private sealed record SeedLine(Guid ProductId, string Name, int Quantity, decimal UnitPrice);

    private sealed record PagedOrders(List<OrderSummary> Items, int Total);

    private sealed record OrderSummary(Guid Id, int OrderNumber, string Status);

    private sealed record BulkItem(Guid OrderId, int? OrderNumber, bool Succeeded, string? ErrorCode);

    private sealed record BulkResult(
        int TotalRequested,
        int SucceededCount,
        int FailedCount,
        List<BulkItem> Results);

    private sealed record StockItem(string Source, int Delta, int? OrderNumber);

    private sealed record StockPage(List<StockItem> Items, int Total);

    private static string Format(DateTimeOffset value) =>
        Uri.EscapeDataString(value.ToString("O", CultureInfo.InvariantCulture));

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

    private static async Task<PagedOrders> ListAsync(MerchantTestClient merchant, string query)
    {
        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/orders{query}", UriKind.Relative));

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Orders query '{query}' failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return (await response.Content.ReadFromJsonAsync<PagedOrders>(_json))!;
    }

    private static async Task<BulkResult> BulkAsync(
        MerchantTestClient merchant,
        object[] orderIds,
        string targetStatus,
        string? note = null)
    {
        // These scenarios describe the per-row «partial» contract, and since v0.5.0 a shop's bulk mode defaults to
        // atomic because the flag ships on — so the historical behaviour has to be asked for explicitly.
        using var response = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/bulk-status",
            new { orderIds, targetStatus, note, mode = "partial" });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"bulk-status failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return (await response.Content.ReadFromJsonAsync<BulkResult>(_json))!;
    }

    private static async Task<JsonElement> PrintDataAsync(MerchantTestClient merchant, Guid[] orderIds)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/print-data",
            new { orderIds });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"print-data failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return await ReadJsonAsync(response);
    }

    private static async Task AssertNotFoundAsync(MerchantTestClient merchant, Guid[] orderIds)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/orders/print-data",
            new { orderIds });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("order_not_found", (await ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    private static async Task<int> StockOfAsync(MerchantTestClient merchant, Guid productId)
    {
        var product = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/products/{productId}", _json);
        return product.GetProperty("stock").GetInt32();
    }

    private static async Task<StockPage> StockHistoryAsync(MerchantTestClient merchant, Guid productId)
    {
        var page = await merchant.Client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/products/{productId}/stock-history?pageSize=50", _json);

        var items = page.GetProperty("items").EnumerateArray()
            .Select(i => new StockItem(
                i.GetProperty("source").GetString()!,
                i.GetProperty("delta").GetInt32(),
                i.TryGetProperty("orderNumber", out var number) && number.ValueKind is not JsonValueKind.Null
                    ? number.GetInt32()
                    : null))
            .ToList();

        return new StockPage(items, page.GetProperty("total").GetInt32());
    }

    /// <summary>Counts the <c>order.status_changed</c> outbox rows written for one order (worker is disabled in tests).</summary>
    private async Task<int> CountStatusChangedAsync(Guid tenantId, Guid orderId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        // Payload is jsonb, so it cannot be LIKE-matched in SQL (jsonb ~~ jsonb does not exist); the rows are
        // few and the worker is off, so filtering happens in memory after narrowing by tenant and type.
        var payloads = await db.OutboxMessages
            .Where(m => m.Type == OutboxEventTypes.OrderStatusChanged)
            .Select(m => m.Payload)
            .ToListAsync();

        var needle = orderId.ToString();
        return payloads.Count(payload => payload.Contains(needle, StringComparison.Ordinal));
    }

    private async Task<Guid> SeedCategoryAsync(Guid tenantId, string name, string slugPrefix, Guid? parentId = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.GlobalCategories
            .Where(category => category.Slug == "other-products")
            .Select(category => category.Id)
            .SingleAsync();
    }

    private async Task<Guid> SeedGlobalCategoryAsync(string title, Guid? parentId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        short parentDepth = parentId is null
            ? (short)0
            : await db.GlobalCategories.Where(row => row.Id == parentId).Select(row => row.Depth).SingleAsync();
        var category = new GlobalCategory
        {
            Id = Guid.NewGuid(),
            Slug = $"g-{Guid.NewGuid():N}"[..20],
            TitleFa = title,
            PathFa = title,
            Depth = (short)(parentDepth + 1),
            SortOrder = 0,
            ParentId = parentId,
            AllowCustomAttributes = false,
        };

        db.GlobalCategories.Add(category);
        await db.SaveChangesAsync();
        return category.Id;
    }

    private async Task<Guid> SeedProductAsync(Guid tenantId, Guid globalCategoryId, string name, decimal price, int stock)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var product = new Product
        {
            TenantId = tenantId,
            GlobalCategoryId = globalCategoryId,
            Name = name,
            Price = price,
            Stock = stock,
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Products.Add(product);
        await db.SaveChangesAsync();
        return product.Id;
    }

    /// <summary>
    /// Inserts one fully-shaped order (number, status, shipping snapshots, creation instant, coupon snapshot)
    /// with its line items, because none of those fields can be chosen through the public API.
    /// </summary>
    private async Task<Guid> SeedOrderAsync(
        Guid tenantId,
        int orderNumber,
        OrderStatus status,
        string? province = null,
        string? city = null,
        DateTimeOffset? createdAt = null,
        IReadOnlyList<SeedLine>? lines = null,
        decimal subtotal = 1000m,
        string? couponCode = null,
        decimal couponDiscount = 0m,
        decimal shipping = 0m,
        string? recipientName = null,
        string? recipientPhone = null,
        string? address = null,
        string? postalCode = null,
        string? shippingMethod = null,
        string? note = null)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var created = createdAt ?? now;
        var customer = new Customer
        {
            TenantId = tenantId,
            TelegramUserId = 7_700_000 + orderNumber,
            DisplayName = "مشتری آزمایشی",
            Phone = "0912****0001",
            CreatedAt = now,
            UpdatedAt = now,
        };

        var order = new Order
        {
            TenantId = tenantId,
            CustomerId = customer.Id,
            OrderNumber = orderNumber,
            SubtotalAmount = subtotal,
            CouponCode = couponCode,
            CouponDiscountAmount = couponDiscount,
            ShippingAmount = shipping,
            TotalAmount = subtotal - couponDiscount + shipping,
            Currency = "IRR",
            PaymentMethod = PaymentMethod.CardToCard,
            PaymentStatus = PaymentStatus.NotRequired,
            RecipientName = recipientName,
            RecipientPhone = recipientPhone,
            ShippingProvince = province,
            ShippingCity = city,
            ShippingAddressSnapshot = address,
            ShippingPostalCode = postalCode,
            ShippingMethodNameSnapshot = shippingMethod,
            Note = note,
            PlacedAt = created,
            CreatedAt = created,
            UpdatedAt = created,
        };

        foreach (var step in new[]
                 {
                     OrderStatus.Confirmed, OrderStatus.Preparing, OrderStatus.Shipped, OrderStatus.Delivered,
                 })
        {
            if (order.Status == status)
            {
                break;
            }

            order.TransitionTo(step);
        }

        Assert.Equal(status, order.Status);

        db.Customers.Add(customer);
        db.Orders.Add(order);

        foreach (var line in lines ?? [])
        {
            db.OrderItems.Add(new OrderItem
            {
                TenantId = tenantId,
                OrderId = order.Id,
                ProductId = line.ProductId,
                ProductNameSnapshot = line.Name,
                UnitPrice = line.UnitPrice,
                Quantity = line.Quantity,
                CreatedAt = created,
                UpdatedAt = created,
            });
        }

        await db.SaveChangesAsync();
        return order.Id;
    }

    private static async Task<Guid> CreateProductAsync(HttpClient client, int stock)
    {
        using var productResponse = await client.PostAsJsonAsync("/api/v1/merchant/products", new
        {
            globalCategoryId = TestLeaves.Other,
            name = "Bulk item",
            price = 50m,
            stock,
        });
        Assert.Equal(HttpStatusCode.Created, productResponse.StatusCode);

        return (await ReadJsonAsync(productResponse)).GetProperty("id").GetGuid();
    }

    private static async Task<HttpClient> LoginAsync(HttpClient client, long telegramUserId)
    {
        using var login = await client.PostAsJsonAsync("/api/v1/auth/telegram", new
        {
            initData = InitDataBuilder.Build(telegramUserId: telegramUserId),
        });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var token = (await ReadJsonAsync(login)).GetProperty("accessToken").GetString();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }
}
