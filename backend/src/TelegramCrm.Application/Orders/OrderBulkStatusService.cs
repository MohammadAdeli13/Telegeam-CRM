using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Applies one target status to up to <see cref="MaxOrderIds"/> orders in a single merchant request
/// (v0.3.0-c §2.3, v0.4.0 §2.4).
/// </summary>
/// <remarks>
/// <para>
/// There is deliberately no second state machine here: every order goes through
/// <see cref="OrderService.TransitionMerchantOrderStatusAsync"/>, so the append-only
/// <c>OrderStatusHistory</c> row, the atomic stock restore with its <c>StockMovement(OrderCancelled)</c> ledger
/// row, the order-status <c>OutboxMessage</c>, and the per-order transaction are exactly the ones the
/// single-order endpoint already produces. A bulk call cannot drift from the single-order path.
/// </para>
/// <para>
/// Two execution modes share that path. <c>partial</c> is the historical behaviour: a per-order rejection is a
/// <em>report row</em>, never an exception, so a <c>Delivered</c> order in a «confirm everything» selection does
/// not roll back the dozen orders that could be confirmed. <c>atomic</c> validates every row first, then applies
/// them inside one transaction; any invalid row rejects the whole batch with <c>409 bulk_atomic_rejected</c>.
/// </para>
/// <para>
/// Isolation: the order-number probe and the transition both run on the caller's tenant-filtered
/// <c>Orders</c> set, so a foreign id is indistinguishable from an unknown one (<c>order_not_found</c>, with
/// <c>orderNumber</c> omitted) — no existence oracle across tenants.
/// </para>
/// </remarks>
public sealed class OrderBulkStatusService
{
    /// <summary>Upper bound of order ids accepted per request (v0.3.0-c §2.3).</summary>
    public const int MaxOrderIds = 50;

    private const string _orderNotFound = "order_not_found";
    private const string _invalidStatusTransition = "invalid_status_transition";
    private const string _concurrencyConflict = "concurrency_conflict";
    private const string _atomicRejected = "bulk_atomic_rejected";

    private readonly IAppDbContext _db;
    private readonly OrderService _orders;

    public OrderBulkStatusService(IAppDbContext db, OrderService orders)
    {
        _db = db;
        _orders = orders;
    }

    /// <summary>
    /// Applies <paramref name="request"/> in <paramref name="mode"/> and reports one row per requested id, in
    /// request order.
    /// </summary>
    /// <param name="request">The validated request.</param>
    /// <param name="mode">Already-resolved mode: <see cref="BulkStatusModes.Atomic"/> or <c>partial</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <exception cref="DomainException">
    /// <c>400 invalid_status</c> when the target status is not an order status; <c>409 bulk_atomic_rejected</c>
    /// when an atomic batch contains at least one rejected row.
    /// </exception>
    public async Task<BulkOrderStatusResultDto> UpdateStatusAsync(
        BulkOrderStatusRequest request,
        string mode,
        CancellationToken cancellationToken = default)
    {
        var target = ParseTarget(request.TargetStatus);
        var orderIds = Deduplicate(request.OrderIds);
        var note = string.IsNullOrWhiteSpace(request.Note) ? null : request.Note.Trim();

        return string.Equals(mode, BulkStatusModes.Atomic, StringComparison.Ordinal)
            ? await ApplyAtomicAsync(orderIds, target, note, request.ExpectedRowVersions, cancellationToken)
                .ConfigureAwait(false)
            : await ApplyPartialAsync(orderIds, target, note, request.ExpectedRowVersions, cancellationToken)
                .ConfigureAwait(false);
    }

    /// <summary>
    /// Reports what <paramref name="request"/> would do, writing nothing at all: no status, no history, no stock,
    /// no outbox and no idempotency reservation.
    /// </summary>
    /// <exception cref="DomainException"><c>400 invalid_status</c> when the target status is not an order status.</exception>
    public async Task<BulkOrderStatusPreviewDto> PreviewAsync(
        BulkOrderStatusPreviewRequest request,
        string mode,
        CancellationToken cancellationToken = default)
    {
        var target = ParseTarget(request.TargetStatus);
        var orderIds = Deduplicate(request.OrderIds);
        var restoresStock = Order.RestoresStock(target);

        // A single tenant-filtered read: an id that belongs to another shop simply does not appear and is
        // reported as order_not_found, exactly like the apply path.
        var orders = await _db.Orders
            .AsNoTracking()
            .Where(o => orderIds.Contains(o.Id))
            .Select(o => new
            {
                o.Id,
                o.OrderNumber,
                o.Status,
                Items = o.Items.Select(i => new { i.ProductId, i.ProductNameSnapshot, i.Quantity }).ToList(),
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var byId = orders.ToDictionary(o => o.Id);
        var items = new List<BulkStatusPreviewItemDto>(orderIds.Count);

        foreach (var orderId in orderIds)
        {
            if (!byId.TryGetValue(orderId, out var order))
            {
                items.Add(new BulkStatusPreviewItemDto(
                    orderId,
                    OrderNumber: null,
                    CurrentStatus: null,
                    target.ToString(),
                    Valid: false,
                    ErrorCode: _orderNotFound,
                    StockEffect: Array.Empty<BulkStatusStockEffectDto>()));
                continue;
            }

            var valid = Order.CanTransition(order.Status, target);
            var effect = restoresStock
                ? order.Items
                    .GroupBy(i => (i.ProductId, i.ProductNameSnapshot))
                    .Select(g => new BulkStatusStockEffectDto(g.Key.ProductId, g.Key.ProductNameSnapshot, g.Sum(i => i.Quantity)))
                    .OrderBy(e => e.ProductId)
                    .ToList()
                : new List<BulkStatusStockEffectDto>();

            items.Add(new BulkStatusPreviewItemDto(
                order.Id,
                order.OrderNumber,
                order.Status.ToString(),
                target.ToString(),
                valid,
                valid ? null : _invalidStatusTransition,
                effect));
        }

        return new BulkOrderStatusPreviewDto(
            mode,
            items,
            items.Count(i => !i.Valid),
            items.Count);
    }

    private async Task<BulkOrderStatusResultDto> ApplyPartialAsync(
        List<Guid> orderIds,
        OrderStatus target,
        string? note,
        IReadOnlyDictionary<Guid, uint>? expectedRowVersions,
        CancellationToken cancellationToken)
    {
        var canonicalStatus = target.ToString();
        var results = new List<BulkOrderStatusItemResultDto>(orderIds.Count);

        foreach (var orderId in orderIds)
        {
            // Read the number first so a rejected row can still be identified in the caller's summary. The
            // tenant filter decides visibility, so this same probe returns null for unknown *and* foreign ids.
            var orderNumber = await _db.Orders
                .AsNoTracking()
                .Where(o => o.Id == orderId)
                .Select(o => (int?)o.OrderNumber)
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);

            if (orderNumber is null)
            {
                results.Add(new BulkOrderStatusItemResultDto(
                    orderId,
                    OrderNumber: null,
                    Succeeded: false,
                    ErrorCode: _orderNotFound));
                continue;
            }

            var expectedRowVersion = expectedRowVersions is not null &&
                expectedRowVersions.TryGetValue(orderId, out var expected)
                    ? expected
                    : (uint?)null;

            try
            {
                var updated = await _orders
                    .TransitionMerchantOrderStatusAsync(
                        orderId,
                        new UpdateOrderStatusRequest(canonicalStatus, note, expectedRowVersion),
                        cancellationToken)
                    .ConfigureAwait(false);

                results.Add(new BulkOrderStatusItemResultDto(
                    updated.Id,
                    updated.OrderNumber,
                    Succeeded: true,
                    ErrorCode: null));
            }
            catch (NotFoundException)
            {
                // The row disappeared between the probe and the transition (or was never this tenant's). The
                // number was already read under the tenant filter, so reporting it leaks nothing.
                results.Add(new BulkOrderStatusItemResultDto(
                    orderId,
                    OrderNumber: orderNumber,
                    Succeeded: false,
                    ErrorCode: _orderNotFound));
            }
            catch (InvalidOrderStatusTransitionException)
            {
                results.Add(new BulkOrderStatusItemResultDto(orderId, orderNumber, Succeeded: false, _invalidStatusTransition));
            }
            catch (DomainException ex) when (string.Equals(ex.Code, _concurrencyConflict, StringComparison.Ordinal))
            {
                results.Add(new BulkOrderStatusItemResultDto(orderId, orderNumber, Succeeded: false, _concurrencyConflict));
            }
        }

        var succeeded = results.Count(r => r.Succeeded);
        return new BulkOrderStatusResultDto(
            results.Count,
            succeeded,
            results.Count - succeeded,
            results,
            BulkStatusModes.Partial,
            Applied: succeeded,
            Rejected: results.Count - succeeded);
    }

    private async Task<BulkOrderStatusResultDto> ApplyAtomicAsync(
        List<Guid> orderIds,
        OrderStatus target,
        string? note,
        IReadOnlyDictionary<Guid, uint>? expectedRowVersions,
        CancellationToken cancellationToken)
    {
        var isRelational = !string.Equals(
            _db.Database.ProviderName,
            "Microsoft.EntityFrameworkCore.InMemory",
            StringComparison.Ordinal);

        var ownsTransaction = isRelational && _db.Database.CurrentTransaction is null;
        var transaction = ownsTransaction
            ? await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
            : null;

        try
        {
            // Lock every row for the whole unit of work: a concurrent status change on any of them waits for us
            // instead of slipping between validation and application.
            var locked = await _orders.LockOrdersForUpdateAsync(orderIds, cancellationToken).ConfigureAwait(false);
            var byId = locked.ToDictionary(o => o.Id);
            var canonicalStatus = target.ToString();

            var results = new List<BulkOrderStatusItemResultDto>(orderIds.Count);
            var rejected = new List<BulkOrderStatusItemResultDto>();

            foreach (var orderId in orderIds)
            {
                if (!byId.TryGetValue(orderId, out var order))
                {
                    var notFound = new BulkOrderStatusItemResultDto(
                        orderId,
                        OrderNumber: null,
                        Succeeded: false,
                        ErrorCode: _orderNotFound);
                    results.Add(notFound);
                    rejected.Add(notFound);
                    continue;
                }

                if (expectedRowVersions is not null &&
                    expectedRowVersions.TryGetValue(orderId, out var expected) &&
                    order.RowVersion != expected)
                {
                    var stale = new BulkOrderStatusItemResultDto(
                        orderId,
                        order.OrderNumber,
                        Succeeded: false,
                        _concurrencyConflict);
                    results.Add(stale);
                    rejected.Add(stale);
                    continue;
                }

                if (!Order.CanTransition(order.Status, target))
                {
                    var illegal = new BulkOrderStatusItemResultDto(
                        orderId,
                        order.OrderNumber,
                        Succeeded: false,
                        _invalidStatusTransition);
                    results.Add(illegal);
                    rejected.Add(illegal);
                    continue;
                }

                results.Add(new BulkOrderStatusItemResultDto(
                    order.Id,
                    order.OrderNumber,
                    Succeeded: true,
                    ErrorCode: null));
            }

            if (rejected.Count > 0)
            {
                // Every row is reported: the offending ones with their own code, the individually-valid ones as
                // «rejected by the batch», so the caller can render the whole selection at once. The catch block
                // below rolls the unit of work back before the 409 leaves this method.
                var report = results
                    .Select(r => r.Succeeded
                        ? r with { Succeeded = false, ErrorCode = _atomicRejected }
                        : r)
                    .ToList();

                throw AtomicRejection(report, canonicalStatus);
            }

            foreach (var orderId in orderIds)
            {
                // Same state machine, same history/stock/outbox writes as the single-order endpoint; the only
                // difference is that the commit is ours, at the end.
                await _orders
                    .TransitionMerchantOrderStatusAsync(
                        orderId,
                        new UpdateOrderStatusRequest(canonicalStatus, note),
                        cancellationToken)
                    .ConfigureAwait(false);
            }

            if (ownsTransaction && transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }

            return new BulkOrderStatusResultDto(
                results.Count,
                results.Count,
                FailedCount: 0,
                results,
                BulkStatusModes.Atomic,
                Applied: results.Count,
                Rejected: 0);
        }
        catch
        {
            if (ownsTransaction && transaction is not null)
            {
                // Roll back with no token: a cancelled request must still undo its writes, and must not mask
                // the original exception.
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
            }

            throw;
        }
        finally
        {
            if (ownsTransaction && transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    private static DomainException AtomicRejection(
        List<BulkOrderStatusItemResultDto> report,
        string targetStatus) =>
        new(
            _atomicRejected,
            $"The batch was rejected: {report.Count(r => !r.Succeeded)} of {report.Count} orders cannot move to '{targetStatus}'.",
            new Dictionary<string, object?>
            {
                ["mode"] = BulkStatusModes.Atomic,
                ["applied"] = 0,
                ["targetStatus"] = targetStatus,
                ["results"] = report,
            });

    private static OrderStatus ParseTarget(string? raw)
    {
        if (!Enum.TryParse<OrderStatus>(raw?.Trim(), ignoreCase: true, out var target) || !Enum.IsDefined(target))
        {
            throw new DomainException("invalid_status", $"Unknown order status '{raw}'.");
        }

        return target;
    }

    /// <summary>
    /// De-duplicates while preserving first-seen request order: a client that sent the same card twice must
    /// not receive two report rows for it, and the second attempt would otherwise fail on its own success.
    /// </summary>
    private static List<Guid> Deduplicate(IReadOnlyList<Guid>? orderIds)
    {
        var unique = new List<Guid>(orderIds?.Count ?? 0);

        if (orderIds is null)
        {
            return unique;
        }

        var seen = new HashSet<Guid>();

        foreach (var id in orderIds)
        {
            if (seen.Add(id))
            {
                unique.Add(id);
            }
        }

        return unique;
    }
}
