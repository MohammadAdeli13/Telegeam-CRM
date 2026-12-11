using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Applies one target status to up to <see cref="MaxOrderIds"/> orders in a single merchant request
/// (v0.3.0-c §2.3).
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
/// A per-order rejection is a <em>report row</em>, never an exception: a <c>Delivered</c> order in a
/// «confirm everything» selection must not roll back the dozen orders that could be confirmed. Only
/// request-level defects (unknown target status) throw, and they are raised before anything is written.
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

    private readonly IAppDbContext _db;
    private readonly OrderService _orders;

    public OrderBulkStatusService(IAppDbContext db, OrderService orders)
    {
        _db = db;
        _orders = orders;
    }

    /// <summary>
    /// Applies <paramref name="request"/> order by order and reports one row per requested id, in request order.
    /// </summary>
    /// <exception cref="DomainException"><c>400 invalid_status</c> when the target status is not an order status.</exception>
    public async Task<BulkOrderStatusResultDto> UpdateStatusAsync(
        BulkOrderStatusRequest request,
        CancellationToken cancellationToken = default)
    {
        if (!Enum.TryParse<OrderStatus>(request.TargetStatus?.Trim(), ignoreCase: true, out var target) ||
            !Enum.IsDefined(target))
        {
            throw new DomainException("invalid_status", $"Unknown order status '{request.TargetStatus}'.");
        }

        var orderIds = Deduplicate(request.OrderIds);
        var canonicalStatus = target.ToString();
        var note = string.IsNullOrWhiteSpace(request.Note) ? null : request.Note.Trim();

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

            try
            {
                var updated = await _orders
                    .TransitionMerchantOrderStatusAsync(
                        orderId,
                        new UpdateOrderStatusRequest(canonicalStatus, note),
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
            results);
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
