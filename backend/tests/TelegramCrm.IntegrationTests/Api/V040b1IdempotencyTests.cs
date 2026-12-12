using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.2): the persistent idempotency reservation behind the atomic bulk endpoint and the
/// tracking import — replay, payload mismatch and the concurrent-duplicate race.
/// </summary>
/// <remarks>
/// «Applied once» is always measured on the database (history rows, stock, reservation count), never inferred
/// from the response: a replay that re-runs the work but reports the old body would pass a response-only check.
/// </remarks>
public sealed class V040b1IdempotencyTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V040b1IdempotencyTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task Replay_SameKeyAndPayload_ReturnsTheStoredBody_AndAppliesOnce()
    {
        var (merchant, productId, orderId) = await ArrangeCancellableOrderAsync(8101);
        object body = new
        {
            orderIds = new[] { orderId },
            targetStatus = "Cancelled",
            mode = "atomic",
        };

        using var first = await V040TestSupport.PostBulkStatusAsync(merchant, body, "v040-replay-once");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        Assert.False(first.Headers.Contains("Idempotent-Replay"));
        var firstBody = await first.Content.ReadAsStringAsync();

        using var second = await V040TestSupport.PostBulkStatusAsync(merchant, body, "v040-replay-once");
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.True(second.Headers.TryGetValues("Idempotent-Replay", out var values));
        Assert.Equal("true", values!.Single());

        // The replay is the stored body, not a re-computation: byte-for-byte the same JSON.
        Assert.Equal(firstBody, await second.Content.ReadAsStringAsync());

        // …and the work happened exactly once.
        Assert.Equal("Cancelled", (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("status").GetString());
        Assert.Equal(8, await V040TestSupport.StockOfAsync(merchant, productId)); // 6 + 2, not 6 + 4
        var ledger = await V040TestSupport.CountLedgerAsync(_factory, merchant.TenantId, [orderId]);
        Assert.Equal(1, ledger.History);
        Assert.Equal(1, ledger.Movements);
        Assert.Equal(1, ledger.Outbox);
        Assert.Equal(1, await CountReservationsAsync(merchant, "orders.bulk-status", "v040-replay-once"));
    }

    [PostgresFact]
    public async Task SameKey_DifferentPayload_Is409IdempotencyKeyReused_AndDoesNotApply()
    {
        var (merchant, _, orderId) = await ArrangeCancellableOrderAsync(8111);

        using var first = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Cancelled", mode = "atomic" },
            "v040-replay-mismatch");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);

        var otherOrder = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8112, OrderStatus.Pending);

        using var second = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { otherOrder }, targetStatus = "Confirmed", mode = "atomic" },
            "v040-replay-mismatch");

        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Equal(
            "idempotency_key_reused",
            (await V040TestSupport.ReadJsonAsync(second)).GetProperty("code").GetString());
        Assert.Equal("Pending", (await V040TestSupport.GetOrderAsync(merchant, otherOrder))
            .GetProperty("status").GetString());
    }

    [PostgresFact]
    public async Task Parallel_SameKey_AppliesTheWorkExactlyOnce()
    {
        var (merchant, _, orderId) = await ArrangeCancellableOrderAsync(8121);
        object body = new
        {
            orderIds = new[] { orderId },
            targetStatus = "Cancelled",
            mode = "atomic",
        };

        var responses = await Task.WhenAll(
            V040TestSupport.PostBulkStatusAsync(merchant, body, "v040-replay-parallel"),
            V040TestSupport.PostBulkStatusAsync(merchant, body, "v040-replay-parallel"));

        var statuses = responses.Select(response => (int)response.StatusCode).ToList();
        foreach (var response in responses)
        {
            response.Dispose();
        }

        Assert.Contains(200, statuses);
        Assert.All(statuses, status => Assert.True(
            status is 200 or 409,
            $"a concurrent duplicate may only replay (200) or lose the race (409), got {status}"));

        // Exactly one application, whichever way the race resolved.
        var ledger = await V040TestSupport.CountLedgerAsync(_factory, merchant.TenantId, [orderId]);
        Assert.Equal(1, ledger.History);
        Assert.Equal(1, ledger.Movements);
        Assert.Equal(1, await CountReservationsAsync(merchant, "orders.bulk-status", "v040-replay-parallel"));
    }

    [PostgresFact]
    public async Task KeyWithInvalidCharacters_Is400IdempotencyKeyInvalid()
    {
        var (merchant, _, orderId) = await ArrangeCancellableOrderAsync(8131);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Cancelled", mode = "atomic" },
            "v040 replay with spaces");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(
            "idempotency_key_invalid",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task TrackingImport_Replay_AppliesOnce_AndReturnsTheStoredReport()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersTrackingImport);

        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8141, OrderStatus.Shipped, carrier: "Post");
        var file = V040TestSupport.Csv("8141,TRK-8141,Post\r\n");

        using var first = await V040TestSupport.PostImportAsync(
            merchant, file, idempotencyKey: "v040-import-replay");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var firstBody = await first.Content.ReadAsStringAsync();

        using var second = await V040TestSupport.PostImportAsync(
            merchant, file, idempotencyKey: "v040-import-replay");
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.True(second.Headers.TryGetValues("Idempotent-Replay", out var values));
        Assert.Equal("true", values!.Single());
        Assert.Equal(firstBody, await second.Content.ReadAsStringAsync());

        Assert.Equal("TRK-8141", (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("trackingCode").GetString());
        Assert.Equal(1, await CountReservationsAsync(merchant, "orders.tracking-import", "v040-import-replay"));
    }

    private async Task<(MerchantTestClient Merchant, Guid ProductId, Guid OrderId)> ArrangeCancellableOrderAsync(
        int orderNumber)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(
            merchant,
            FeatureFlagKeys.OrdersBulkAtomic,
            FeatureFlagKeys.OrdersQuickTable);

        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, $"Replay item {orderNumber}", stock: 6);
        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            orderNumber,
            OrderStatus.Confirmed,
            lines: [new SeedLine(productId, $"Replay item {orderNumber}", 2, 30m)]);

        return (merchant, productId, orderId);
    }

    private async Task<int> CountReservationsAsync(MerchantTestClient merchant, string scope, string key)
    {
        using var scopeFactory = _factory.Services.CreateScope();
        scopeFactory.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scopeFactory.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.IdempotencyRecords
            .CountAsync(record => record.TenantId == merchant.TenantId && record.Scope == scope && record.Key == key);
    }

    private static long NextUser() => 9_200_000 + Interlocked.Increment(ref _userSeed);

    private static long _userSeed;
}
