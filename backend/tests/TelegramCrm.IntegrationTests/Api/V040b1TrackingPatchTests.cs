using System.Net;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Enums;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.6): <c>PATCH /merchant/orders/{id}/tracking</c> — the editable lifecycle window,
/// optimistic concurrency, tenant isolation, and the guarantee that a tracking edit is not a status event.
/// </summary>
public sealed class V040b1TrackingPatchTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V040b1TrackingPatchTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task ShippedOrder_AcceptsCarrierAndCode_WithoutWritingALifecycleRow()
    {
        var merchant = await ArrangeAsync(8401, OrderStatus.Shipped);
        var order = await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, 8401));

        using var response = await V040TestSupport.PatchTrackingAsync(
            merchant,
            order.GetProperty("id").GetGuid(),
            new
            {
                carrierName = "Post",
                trackingCode = "TRK-8401",
                rowVersion = order.GetProperty("rowVersion").GetUInt32(),
            });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"PATCH failed: {await V040TestSupport.DescribeAsync(response)}");

        var updated = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("Shipped", updated.GetProperty("status").GetString());
        Assert.Equal("Post", updated.GetProperty("carrierName").GetString());
        Assert.Equal("TRK-8401", updated.GetProperty("trackingCode").GetString());
        Assert.Empty(updated.GetProperty("statusHistory").EnumerateArray());

        var ledger = await V040TestSupport.CountLedgerAsync(
            _factory, merchant.TenantId, [order.GetProperty("id").GetGuid()]);
        Assert.Equal(0, ledger.History);
        Assert.Equal(0, ledger.Movements);
        Assert.Equal(0, ledger.Outbox);
    }

    [PostgresFact]
    public async Task PreparingOrder_IsEditable_BecauseTheParcelIsBeingHandedOver()
    {
        var merchant = await ArrangeAsync(8411, OrderStatus.Preparing);
        var order = await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, 8411));

        using var response = await V040TestSupport.PatchTrackingAsync(
            merchant,
            order.GetProperty("id").GetGuid(),
            new { trackingCode = "TRK-8411", rowVersion = order.GetProperty("rowVersion").GetUInt32() });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            "TRK-8411",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("trackingCode").GetString());
    }

    [PostgresFact]
    public async Task PendingOrder_Is422TrackingNotEditable()
    {
        var merchant = await ArrangeAsync(8421, OrderStatus.Pending);
        var order = await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, 8421));

        using var response = await V040TestSupport.PatchTrackingAsync(
            merchant,
            order.GetProperty("id").GetGuid(),
            new { trackingCode = "TRK-8421", rowVersion = order.GetProperty("rowVersion").GetUInt32() });

        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal(
            "tracking_not_editable",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task StaleRowVersion_Is409ConcurrencyConflict_AndKeepsTheOldValue()
    {
        var merchant = await ArrangeAsync(8431, OrderStatus.Shipped);
        var order = await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, 8431));
        var stale = order.GetProperty("rowVersion").GetUInt32() + 1;

        using var response = await V040TestSupport.PatchTrackingAsync(
            merchant,
            order.GetProperty("id").GetGuid(),
            new { trackingCode = "TRK-8431", rowVersion = stale });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(
            "concurrency_conflict",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString());
        Assert.Null(await CurrentTrackingAsync(merchant, 8431));
    }

    [PostgresFact]
    public async Task AnotherTenantsOrder_Is404_AndIsNotWritten()
    {
        var owner = await ArrangeAsync(8441, OrderStatus.Shipped);
        var ownerOrderId = await IdOfAsync(owner, 8441);

        var attacker = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(attacker, FeatureFlagKeys.OrdersQuickTable);

        using var response = await V040TestSupport.PatchTrackingAsync(
            attacker,
            ownerOrderId,
            new { trackingCode = "TRK-8441", rowVersion = 1u });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(
            "order_not_found",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString());
        Assert.Null(await CurrentTrackingAsync(owner, 8441));
    }

    [PostgresFact]
    public async Task MissingRowVersion_OrInvalidCode_Is400()
    {
        var merchant = await ArrangeAsync(8451, OrderStatus.Shipped);
        var order = await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, 8451));
        var orderId = order.GetProperty("id").GetGuid();
        var version = order.GetProperty("rowVersion").GetUInt32();

        using var noVersion = await V040TestSupport.PatchTrackingAsync(
            merchant,
            orderId,
            new { trackingCode = "TRK-8451" });
        Assert.Equal(HttpStatusCode.BadRequest, noVersion.StatusCode);

        using var badCode = await V040TestSupport.PatchTrackingAsync(
            merchant,
            orderId,
            new { trackingCode = "has spaces!", rowVersion = version });
        Assert.Equal(HttpStatusCode.BadRequest, badCode.StatusCode);

        Assert.Null(await CurrentTrackingAsync(merchant, 8451));
    }

    private async Task<MerchantTestClient> ArrangeAsync(int orderNumber, OrderStatus status)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersQuickTable);
        await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, orderNumber, status);
        return merchant;
    }

    private static async Task<Guid> IdOfAsync(MerchantTestClient merchant, int orderNumber)
    {
        using var response = await merchant.Client.GetAsync(
            $"/api/v1/merchant/orders?q={orderNumber}&pageSize=10");
        var page = await V040TestSupport.ReadJsonAsync(response);
        return page.GetProperty("items").EnumerateArray().Single().GetProperty("id").GetGuid();
    }

    private static async Task<string?> CurrentTrackingAsync(MerchantTestClient merchant, int orderNumber) =>
        V040TestSupport.StringOrNull(
            await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, orderNumber)),
            "trackingCode");

    private static long NextUser() => 9_350_000 + Interlocked.Increment(ref _userSeed);

    private static long _userSeed;
}
