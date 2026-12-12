using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Orders.TrackingImport;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B4 — the tracking import is planned against one snapshot and applied later (M3). A cancellation or a
/// concurrent tracking edit that lands in between must be reported as <c>409 tracking_import_rejected</c> naming the
/// offending line, or as a per-row <c>concurrency_conflict</c> in partial mode; it must never be an overwrite and
/// never a 422 with an unknown code.
/// </summary>
/// <remarks>
/// The timing cannot be forced through the HTTP layer, so these tests substitute
/// <see cref="IOrderTrackingWriter"/> — the seam the importer exposes for exactly this — while the plan itself is
/// built from a real PostgreSQL database.
/// </remarks>
public sealed class V040b4TrackingImportApplyTests : IClassFixture<CrmApiFactory>
{
    private const string _rejected = "tracking_import_rejected";

    private readonly CrmApiFactory _factory;

    public V040b4TrackingImportApplyTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task OrderCancelledBetweenPlanAndApply_RejectsTheFile_AndNamesTheLine()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94401);
        await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, 7441, OrderStatus.Shipped);

        var writer = new ScriptedWriter(_ => throw new DomainException(
            TrackingImportService.OrderNotShipped,
            "An order with status 'Cancelled' does not accept carrier/tracking edits."));

        var thrown = await Assert.ThrowsAsync<DomainException>(() => ApplyAsync(
            merchant.TenantId,
            "7441,TRK-7441\n",
            BulkStatusModes.Atomic,
            writer));

        Assert.Equal(_rejected, thrown.Code);
        Assert.Equal(BulkStatusModes.Atomic, thrown.Details!["mode"]);
        Assert.Equal(0, (int)thrown.Details!["applied"]!);
        Assert.Equal(1, (int)thrown.Details!["line"]!);
        Assert.Equal(TrackingImportService.OrderNotShipped, thrown.Details!["reason"]);
        Assert.Equal(7441, (int)thrown.Details!["orderNumber"]!);
    }

    [PostgresFact]
    public async Task ConcurrentTrackingEdit_RejectsInsteadOfOverwriting_AndThePlanVersionIsUsed()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94402);
        await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, 7451, OrderStatus.Shipped);

        uint? observed = null;
        var writer = new ScriptedWriter((_, version) =>
        {
            observed = version;
            throw new DomainException(
                TrackingImportService.ConcurrencyConflict,
                "The order changed after the import was planned.");
        });

        var thrown = await Assert.ThrowsAsync<DomainException>(() => ApplyAsync(
            merchant.TenantId,
            "7451,TRK-7451\n",
            BulkStatusModes.Atomic,
            writer));

        Assert.Equal(_rejected, thrown.Code);
        Assert.Equal(TrackingImportService.ConcurrencyConflict, thrown.Details!["reason"]);
        Assert.Equal(1, (int)thrown.Details!["line"]!);

        // Without the planned version the write would be a blind last-write-wins.
        Assert.NotNull(observed);
        Assert.NotEqual(0u, observed!.Value);
    }

    [PostgresFact]
    public async Task PartialMode_ReportsTheConflictAsARow_AndAppliesTheRest()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94403);
        var first = await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, 7461, OrderStatus.Shipped);
        var second = await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, 7462, OrderStatus.Shipped);

        var writer = new ScriptedWriter((orderId, _) => orderId == second
            ? throw new DomainException(
                TrackingImportService.ConcurrencyConflict,
                "The order changed after the import was planned.")
            : Task.CompletedTask);

        var result = await ApplyAsync(
            merchant.TenantId,
            "7461,TRK-7461\n7462,TRK-7462\n",
            BulkStatusModes.Partial,
            writer);

        Assert.Equal(1, result.Applied);
        Assert.Equal(1, result.Rejected);

        var applied = Assert.Single(result.Rows, row => row.OrderId == first);
        Assert.Null(applied.ErrorCode);

        var conflicted = Assert.Single(result.Rows, row => row.OrderId == second);
        Assert.Equal(TrackingImportService.ConcurrencyConflict, conflicted.ErrorCode);
        Assert.Equal(2, conflicted.Line);
    }

    private async Task<TrackingImportResultDto> ApplyAsync(
        Guid tenantId,
        string csv,
        string mode,
        IOrderTrackingWriter writer)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);

        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var service = new TrackingImportService(db, writer);
        return await service.ApplyAsync(V040TestSupport.Csv(csv), mode);
    }

    private sealed class ScriptedWriter : IOrderTrackingWriter
    {
        private readonly Func<Guid, uint?, Task> _behaviour;

        public ScriptedWriter(Func<Guid, Task> behaviour)
            : this((orderId, _) => behaviour(orderId))
        {
        }

        public ScriptedWriter(Func<Guid, uint?, Task> behaviour)
        {
            _behaviour = behaviour;
        }

        public Task UpdateTrackingAsync(
            Guid orderId,
            string? carrierName,
            string? trackingCode,
            uint? expectedRowVersion,
            IReadOnlyCollection<OrderStatus> editableStatuses,
            string notEditableCode,
            CancellationToken cancellationToken = default) =>
            _behaviour(orderId, expectedRowVersion);
    }
}
