using System.Net;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Enums;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.4): the atomic bulk-status mode, the preview, and the guarantee that a rejected
/// batch leaves no order, stock, history or outbox row behind.
/// </summary>
/// <remarks>
/// Every «rolled back» assertion is taken from the database after the response, not from the response's own
/// report: an all-or-nothing mode that reports a rollback but commits half the rows is the failure this lane
/// exists to prevent. Ledger counts (history / stock movement / outbox) are compared before and after, so an
/// innocent seed-time row can never mask a leaked write.
/// </remarks>
public sealed class V040b1BulkAtomicTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V040b1BulkAtomicTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task Atomic_OneInvalidRow_RejectsTheBatchAndWritesNothing()
    {
        var merchant = await CreateMerchantAsync();
        var productId = await V040TestSupport.SeedProductAsync(_factory, merchant.TenantId, "Atomic item", stock: 10);
        var cancellable = await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8001,
            OrderStatus.Confirmed,
            lines: [new SeedLine(productId, "Atomic item", 2, 50m)]);
        var delivered = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8002, OrderStatus.Delivered);

        var before = await V040TestSupport.CountLedgerAsync(
            _factory, merchant.TenantId, [cancellable, delivered]);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new
            {
                orderIds = new[] { cancellable, delivered },
                targetStatus = "Cancelled",
                mode = "atomic",
            },
            idempotencyKey: "v040-atomic-rollback");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("bulk_atomic_rejected", problem.GetProperty("code").GetString());
        Assert.Equal("atomic", problem.GetProperty("mode").GetString());
        Assert.Equal(0, problem.GetProperty("applied").GetInt32());

        // The individually-legal row is reported as rejected-by-the-batch, the illegal one keeps its own code.
        var results = problem.GetProperty("results").EnumerateArray()
            .ToDictionary(row => row.GetProperty("orderId").GetGuid());
        Assert.Equal("bulk_atomic_rejected", results[cancellable].GetProperty("errorCode").GetString());
        Assert.Equal("invalid_status_transition", results[delivered].GetProperty("errorCode").GetString());

        var after = await V040TestSupport.CountLedgerAsync(
            _factory, merchant.TenantId, [cancellable, delivered]);
        Assert.Equal(before, after);
        Assert.Equal(0, after.History);
        Assert.Equal(0, after.Movements);
        Assert.Equal(0, after.Outbox);

        Assert.Equal("Confirmed", (await V040TestSupport.GetOrderAsync(merchant, cancellable))
            .GetProperty("status").GetString());
        Assert.Equal(10, await V040TestSupport.StockOfAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task Atomic_AllValid_CancelsEveryOrder_AndRestoresStockExactlyOnce()
    {
        var merchant = await CreateMerchantAsync();
        var productId = await V040TestSupport.SeedProductAsync(_factory, merchant.TenantId, "Restock item", stock: 4);

        var first = await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8011,
            OrderStatus.Confirmed,
            lines: [new SeedLine(productId, "Restock item", 2, 50m)]);
        var second = await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8012,
            OrderStatus.Preparing,
            lines: [new SeedLine(productId, "Restock item", 3, 50m)]);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new
            {
                orderIds = new[] { first, second },
                targetStatus = "Cancelled",
                mode = "atomic",
            },
            idempotencyKey: "v040-atomic-restock");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("atomic", result.GetProperty("mode").GetString());
        Assert.Equal(2, result.GetProperty("totalRequested").GetInt32());
        Assert.Equal(2, result.GetProperty("succeededCount").GetInt32());
        Assert.Equal(0, result.GetProperty("failedCount").GetInt32());
        Assert.Equal(2, result.GetProperty("applied").GetInt32());
        Assert.Equal(0, result.GetProperty("rejected").GetInt32());

        foreach (var orderId in new[] { first, second })
        {
            Assert.Equal("Cancelled", (await V040TestSupport.GetOrderAsync(merchant, orderId))
                .GetProperty("status").GetString());
        }

        // 4 + 2 + 3 — restored once per order, never twice, never for the whole batch at once.
        Assert.Equal(9, await V040TestSupport.StockOfAsync(merchant, productId));

        var ledger = await V040TestSupport.CountLedgerAsync(_factory, merchant.TenantId, [first, second]);
        Assert.Equal(2, ledger.History);
        Assert.Equal(2, ledger.Movements);
        Assert.Equal(2, ledger.Outbox);
    }

    [PostgresFact]
    public async Task Partial_MixedBatch_AppliesTheValidRowsAndReportsTheRest()
    {
        var merchant = await CreateMerchantAsync();
        var productId = await V040TestSupport.SeedProductAsync(_factory, merchant.TenantId, "Partial item", stock: 1);
        var pending = await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8021,
            OrderStatus.Confirmed,
            lines: [new SeedLine(productId, "Partial item", 1, 20m)]);
        var delivered = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8022, OrderStatus.Delivered);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new
            {
                orderIds = new[] { pending, delivered },
                targetStatus = "Cancelled",
                mode = "partial",
            });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("partial", result.GetProperty("mode").GetString());
        Assert.Equal(1, result.GetProperty("succeededCount").GetInt32());
        Assert.Equal(1, result.GetProperty("failedCount").GetInt32());

        var rows = result.GetProperty("results").EnumerateArray()
            .ToDictionary(row => row.GetProperty("orderId").GetGuid());
        Assert.True(rows[pending].GetProperty("succeeded").GetBoolean());
        Assert.False(rows[delivered].GetProperty("succeeded").GetBoolean());
        Assert.Equal("invalid_status_transition", rows[delivered].GetProperty("errorCode").GetString());

        Assert.Equal("Cancelled", (await V040TestSupport.GetOrderAsync(merchant, pending))
            .GetProperty("status").GetString());
        Assert.Equal("Delivered", (await V040TestSupport.GetOrderAsync(merchant, delivered))
            .GetProperty("status").GetString());

        var rejectedLedger = await V040TestSupport.CountLedgerAsync(
            _factory, merchant.TenantId, [delivered]);
        Assert.Equal(0, rejectedLedger.History);
        Assert.Equal(0, rejectedLedger.Outbox);
    }

    [PostgresFact]
    public async Task Atomic_StaleRowVersion_RejectsTheWholeBatch_WithAConcurrencyConflictRow()
    {
        var merchant = await CreateMerchantAsync();
        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8031, OrderStatus.Pending);
        var current = (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("rowVersion").GetUInt32();

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new
            {
                orderIds = new[] { orderId },
                targetStatus = "Confirmed",
                mode = "atomic",
                expectedRowVersions = new Dictionary<Guid, uint> { [orderId] = current + 1 },
            },
            idempotencyKey: "v040-atomic-stale");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("bulk_atomic_rejected", problem.GetProperty("code").GetString());
        Assert.Equal(
            "concurrency_conflict",
            problem.GetProperty("results").EnumerateArray().Single().GetProperty("errorCode").GetString());

        Assert.Equal("Pending", (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("status").GetString());
        var ledger = await V040TestSupport.CountLedgerAsync(_factory, merchant.TenantId, [orderId]);
        Assert.Equal(0, ledger.History);
    }

    [PostgresFact]
    public async Task Partial_StaleRowVersion_SkipsOnlyThatOrder()
    {
        var merchant = await CreateMerchantAsync();
        var stale = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8041, OrderStatus.Pending);
        var fresh = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8042, OrderStatus.Pending);
        var freshVersion = (await V040TestSupport.GetOrderAsync(merchant, fresh))
            .GetProperty("rowVersion").GetUInt32();

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new
            {
                orderIds = new[] { stale, fresh },
                targetStatus = "Confirmed",
                mode = "partial",
                expectedRowVersions = new Dictionary<Guid, uint>
                {
                    [stale] = 999u,
                    [fresh] = freshVersion,
                },
            });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var rows = (await V040TestSupport.ReadJsonAsync(response))
            .GetProperty("results").EnumerateArray()
            .ToDictionary(row => row.GetProperty("orderId").GetGuid());

        Assert.Equal("concurrency_conflict", rows[stale].GetProperty("errorCode").GetString());
        Assert.True(rows[fresh].GetProperty("succeeded").GetBoolean());
        Assert.Equal("Pending", (await V040TestSupport.GetOrderAsync(merchant, stale))
            .GetProperty("status").GetString());
        Assert.Equal("Confirmed", (await V040TestSupport.GetOrderAsync(merchant, fresh))
            .GetProperty("status").GetString());
    }

    [PostgresFact]
    public async Task Preview_ReportsStockEffect_AndWritesNothing()
    {
        var merchant = await CreateMerchantAsync();
        var productId = await V040TestSupport.SeedProductAsync(_factory, merchant.TenantId, "Preview item", stock: 5);
        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8051,
            OrderStatus.Confirmed,
            lines: [new SeedLine(productId, "Preview item", 3, 50m)]);

        using var response = await V040TestSupport.PostBulkPreviewAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Cancelled" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var preview = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("partial", preview.GetProperty("mode").GetString());
        Assert.Equal(1, preview.GetProperty("totalCount").GetInt32());
        Assert.Equal(0, preview.GetProperty("invalidCount").GetInt32());

        var item = preview.GetProperty("items").EnumerateArray().Single();
        Assert.True(item.GetProperty("valid").GetBoolean());
        Assert.Equal("Confirmed", item.GetProperty("currentStatus").GetString());
        Assert.Equal("Cancelled", item.GetProperty("targetStatus").GetString());

        var effect = item.GetProperty("stockEffect").EnumerateArray().Single();
        Assert.Equal(productId, effect.GetProperty("productId").GetGuid());
        Assert.Equal("Preview item", effect.GetProperty("productName").GetString());
        Assert.Equal(3, effect.GetProperty("delta").GetInt32());

        Assert.Equal("Confirmed", (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("status").GetString());
        Assert.Equal(5, await V040TestSupport.StockOfAsync(merchant, productId));
        var ledger = await V040TestSupport.CountLedgerAsync(_factory, merchant.TenantId, [orderId]);
        Assert.Equal(0, ledger.History);
        Assert.Equal(0, ledger.Movements);
    }

    [PostgresFact]
    public async Task Atomic_ForeignOrderId_IsReportedAsNotFound_AndTouchesNeitherTenant()
    {
        var owner = await CreateMerchantAsync();
        var foreign = await V040TestSupport.SeedOrderAsync(
            _factory, owner.TenantId, 8061, OrderStatus.Pending);

        var attacker = await CreateMerchantAsync();
        var own = await V040TestSupport.SeedOrderAsync(
            _factory, attacker.TenantId, 8062, OrderStatus.Pending);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            attacker,
            new
            {
                orderIds = new[] { own, foreign },
                targetStatus = "Confirmed",
                mode = "atomic",
            },
            idempotencyKey: "v040-atomic-foreign");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var rows = (await V040TestSupport.ReadJsonAsync(response))
            .GetProperty("results").EnumerateArray()
            .ToDictionary(row => row.GetProperty("orderId").GetGuid());
        Assert.Equal("order_not_found", rows[foreign].GetProperty("errorCode").GetString());

        // Atomic rejected the batch, so even the attacker's own row must still be Pending.
        Assert.Equal("Pending", (await V040TestSupport.GetOrderAsync(attacker, own))
            .GetProperty("status").GetString());
        Assert.Equal("Pending", (await V040TestSupport.GetOrderAsync(owner, foreign))
            .GetProperty("status").GetString());
    }

    [PostgresFact]
    public async Task Atomic_UnknownModeValue_Is400_AndDoesNotFallBackToPartial()
    {
        var merchant = await CreateMerchantAsync();
        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8071, OrderStatus.Pending);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Confirmed", mode = "sort-of-atomic" },
            idempotencyKey: "v040-atomic-bogus-mode");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("Pending", (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("status").GetString());
    }

    [PostgresFact]
    public async Task ShopWithoutTheAtomicFlag_KeepsTheHistoricalPartialBehaviour()
    {
        // No flag write at all: an untouched shop must keep working exactly like v0.3.x, with neither «mode» nor an
        // Idempotency-Key in the request.
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        // v0.5.0 shops are born with every flag on, so the historical partial behaviour now has to be asked for by
        // turning orders.bulkAtomic off explicitly.
        await V040TestSupport.DisableFlagsAsync(merchant, FeatureFlagKeys.OrdersBulkAtomic);
        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8081, OrderStatus.Pending);

        using var response = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Confirmed" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("partial", result.GetProperty("mode").GetString());
        Assert.Equal("Confirmed", (await V040TestSupport.GetOrderAsync(merchant, orderId))
            .GetProperty("status").GetString());
    }

    private async Task<MerchantTestClient> CreateMerchantAsync()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(
            merchant,
            FeatureFlagKeys.OrdersBulkAtomic,
            FeatureFlagKeys.OrdersQuickTable);
        return merchant;
    }

    private static long NextUser() => 9_150_000 + Interlocked.Increment(ref _userSeed);

    private static long _userSeed;
}
