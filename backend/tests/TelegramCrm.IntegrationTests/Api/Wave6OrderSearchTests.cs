using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// W6-6 — the two new filters of <c>GET /api/v1/merchant/orders</c>: <c>q</c> (order number with or without a
/// leading «#», Persian/Arabic digits normalised, customer name / username / phone, tracking code) and
/// <c>paymentStatus</c> (enum-parsed, unknown value → <c>400 invalid_payment_status_filter</c>), both composed
/// with the existing status/customer filters inside one tenant-scoped query.
/// </summary>
public sealed class Wave6OrderSearchTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public Wave6OrderSearchTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task Search_ByOrderNumber_AcceptsHashAndPersianAndArabicDigits()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96001);
        await SeedAsync(merchant.TenantId, 1001, "Zahra Noori", "TRK-ALPHA", OrderStatus.Pending);
        await SeedAsync(merchant.TenantId, 1002, "Reza Karimi", "TRK-BETA", OrderStatus.Pending);
        await SeedAsync(merchant.TenantId, 1003, "Sara Ahmadi", "TRK-GAMMA", OrderStatus.Pending);

        var plain = await ListAsync(merchant, "?q=1003");
        var hashed = await ListAsync(merchant, "?q=%231003");
        var persian = await ListAsync(merchant, "?q=%DB%B1%DB%B0%DB%B0%DB%B3");
        var arabicIndic = await ListAsync(merchant, "?q=%D9%A1%D9%A0%D9%A0%D9%A3");

        foreach (var page in new[] { plain, hashed, persian, arabicIndic })
        {
            var order = Assert.Single(page.Items);
            Assert.Equal(1003, order.OrderNumber);
            Assert.Equal(1, page.Total);
        }

        // "contains", not "equals": the shared prefix still reaches every order number.
        Assert.Equal(3, (await ListAsync(merchant, "?q=100")).Total);
    }

    [PostgresFact]
    public async Task Search_ByCustomerNameAndTrackingCode_IsCaseInsensitive()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96002);
        await SeedAsync(
            merchant.TenantId,
            1001,
            "Zahra Noori",
            "TRK-ALPHA",
            OrderStatus.Shipped,
            customerUsername: "zahra_n",
            customerPhone: "+989121110001");
        await SeedAsync(merchant.TenantId, 1002, "Reza Karimi", "TRK-BETA", OrderStatus.Pending);

        var byName = Assert.Single((await ListAsync(merchant, "?q=zAhRa")).Items);
        Assert.Equal(1001, byName.OrderNumber);

        var byTracking = Assert.Single((await ListAsync(merchant, "?q=trk-beta")).Items);
        Assert.Equal(1002, byTracking.OrderNumber);

        var byUsername = Assert.Single((await ListAsync(merchant, "?q=ZAHRA_N")).Items);
        Assert.Equal(1001, byUsername.OrderNumber);

        var byPhone = Assert.Single((await ListAsync(merchant, "?q=9121110001")).Items);
        Assert.Equal(1001, byPhone.OrderNumber);
    }

    [PostgresFact]
    public async Task Search_IntersectsWithStatusAndPaymentStatusFilters()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96003);

        // Same tracking prefix, so only the status/payment filters can separate the three rows.
        await SeedAsync(
            merchant.TenantId,
            1001,
            "Zahra Noori",
            "TRK-INT-1",
            OrderStatus.Shipped,
            paymentStatus: PaymentStatus.ReceiptSubmitted);
        await SeedAsync(
            merchant.TenantId,
            1002,
            "Reza Karimi",
            "TRK-INT-2",
            OrderStatus.Shipped,
            paymentStatus: PaymentStatus.NotRequired);
        await SeedAsync(
            merchant.TenantId,
            1003,
            "Sara Ahmadi",
            "TRK-INT-3",
            OrderStatus.Pending,
            paymentStatus: PaymentStatus.ReceiptSubmitted);

        var combined = await ListAsync(merchant, "?status=Shipped&paymentStatus=ReceiptSubmitted&q=TRK-INT");

        var order = Assert.Single(combined.Items);
        Assert.Equal(1001, order.OrderNumber);
        Assert.Equal("Shipped", order.Status);
        Assert.Equal("ReceiptSubmitted", order.PaymentStatus);

        var shippedOnly = await ListAsync(merchant, "?status=Shipped&q=TRK-INT");
        Assert.Equal(2, shippedOnly.Total);

        var paymentOnly = await ListAsync(merchant, "?paymentStatus=receiptsubmitted&q=TRK-INT");
        Assert.Equal(2, paymentOnly.Total);
    }

    [PostgresFact]
    public async Task UnknownPaymentStatusFilter_Returns400WithTheDomainCode()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96004);

        using var response = await merchant.Client.GetAsync(
            new Uri("/api/v1/merchant/orders?paymentStatus=Teleported", UriKind.Relative));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(
            "invalid_payment_status_filter",
            problem.RootElement.GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task Search_NeverReturnsAnotherTenantsOrder()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96005);
        var other = await MerchantTestClient.CreateAsync(_factory, 96006);

        await SeedAsync(merchant.TenantId, 1001, "Zahra Noori", "TRK-OWN-1", OrderStatus.Pending);
        await SeedAsync(other.TenantId, 1001, "Zahra Noori", "TRK-OTHER-1", OrderStatus.Pending);

        var mine = await ListAsync(merchant, "?q=Zahra");
        Assert.Equal(1, mine.Total);
        Assert.Equal(1001, mine.Items[0].OrderNumber);

        var byTracking = await ListAsync(merchant, "?q=TRK-OTHER");
        Assert.Empty(byTracking.Items);
    }

    private static async Task<PagedOrders> ListAsync(MerchantTestClient merchant, string query)
    {
        var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/orders{query}", UriKind.Relative));

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Orders query '{query}' failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return (await response.Content.ReadFromJsonAsync<PagedOrders>(_json))!;
    }

    /// <summary>
    /// Inserts one customer and one order with an exact number/tracking/payment shape. Done through the real
    /// <see cref="CrmDbContext"/> in a system-tenant scope because the public API cannot choose an order number
    /// or a payment status directly.
    /// </summary>
    private async Task SeedAsync(
        Guid tenantId,
        int orderNumber,
        string customerName,
        string? trackingCode,
        OrderStatus status,
        PaymentStatus paymentStatus = PaymentStatus.NotRequired,
        string? customerUsername = null,
        string? customerPhone = null)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var customer = new Customer
        {
            TenantId = tenantId,
            TelegramUserId = 7_600_000 + orderNumber,
            TelegramUsername = customerUsername,
            DisplayName = customerName,
            Phone = customerPhone,
            CreatedAt = now,
            UpdatedAt = now,
        };

        var order = new Order
        {
            TenantId = tenantId,
            CustomerId = customer.Id,
            OrderNumber = orderNumber,
            SubtotalAmount = 1000m,
            ShippingAmount = 0m,
            TotalAmount = 1000m,
            Currency = "IRR",
            PaymentMethod = PaymentMethod.CardToCard,
            PaymentStatus = paymentStatus,
            TrackingCode = trackingCode,
            PlacedAt = now.AddMinutes(-orderNumber),
            CreatedAt = now,
            UpdatedAt = now,
        };

        foreach (var step in new[] { OrderStatus.Confirmed, OrderStatus.Preparing, OrderStatus.Shipped })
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

        await db.SaveChangesAsync();
    }

    private sealed record PagedOrders(List<OrderSummary> Items, int Total);

    private sealed record OrderSummary(
        Guid Id,
        int OrderNumber,
        Guid CustomerId,
        string? CustomerDisplayName,
        string Status,
        string PaymentStatus);
}
