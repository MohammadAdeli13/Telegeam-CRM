using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Digital;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Shared order lifecycle service for merchant management, customer receipt uploads,
/// customer cancellation, and background unpaid-order expiration. Enforces state-machine
/// transitions, optimistic concurrency, idempotent stock restoration, append-only
/// <see cref="OrderStatusHistory"/>, and transactional <see cref="OutboxMessage"/> writes.
/// </summary>
public sealed class OrderService : IOrderTrackingWriter
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IFileStorageService _storage;
    private readonly IStockLifecycleService _stockLifecycle;
    private readonly IDigitalDeliveryTrigger? _digitalDelivery;

    public OrderService(
        IAppDbContext db,
        ITenantContext tenantContext,
        ICurrentUser currentUser,
        IClock clock,
        IFileStorageService storage,
        IStockLifecycleService stockLifecycle,
        IDigitalDeliveryTrigger? digitalDelivery = null)
    {
        _db = db;
        _tenantContext = tenantContext;
        _currentUser = currentUser;
        _clock = clock;
        _storage = storage;
        _stockLifecycle = stockLifecycle;
        _digitalDelivery = digitalDelivery;
    }

    public async Task<PagedResult<OrderSummaryDto>> ListMerchantOrdersAsync(
        int? page,
        int? pageSize,
        string? status,
        Guid? customerId,
        string? q = null,
        string? paymentStatus = null,
        string? province = null,
        string? city = null,
        Guid? categoryId = null,
        Guid? productId = null,
        DateTimeOffset? fromDate = null,
        DateTimeOffset? toDate = null,
        string? statuses = null,
        string? paymentMethods = null,
        bool? hasTracking = null,
        string? carrier = null,
        Guid? globalCategoryId = null,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();
        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);

        IQueryable<Order> query;
        if (string.IsNullOrWhiteSpace(carrier))
        {
            query = _db.Orders.AsNoTracking();
        }
        else
        {
            // Case-insensitive exact match on the carrier name. Application has no Npgsql reference, and
            // ToLower() may only be translated by the provider in its parameterless form (which the analyzer
            // forbids), so the comparison runs in SQL via lower(btrim(...)) with a parameterised value.
            // «xmin» is included explicitly because it is a PostgreSQL system column: «*» does not return it,
            // and Orders.RowVersion is mapped to it.
            var normalizedCarrier = carrier.Trim();
            if (normalizedCarrier.Length > 64)
            {
                throw new DomainException("invalid_filter", "'carrier' must be at most 64 characters.");
            }

            var loweredCarrier = normalizedCarrier.ToLowerInvariant();
            query = _db.Orders
                .FromSql($"""
                    SELECT o.*, xmin
                    FROM "Orders" AS o
                    WHERE o."CarrierName" IS NOT NULL
                      AND lower(btrim(o."CarrierName")) = {loweredCarrier}
                    """)
                .AsNoTracking();
        }

        if (!string.IsNullOrWhiteSpace(statuses))
        {
            // Both forms are accepted for backwards compatibility, but never at the same time: silently
            // intersecting them would hide a client bug behind an empty list.
            if (!string.IsNullOrWhiteSpace(status))
            {
                throw new DomainException(
                    "invalid_filter",
                    "Use either 'status' or 'statuses', not both.");
            }

            var parsedStatuses = ParseEnumList<OrderStatus>(statuses, maxValues: 6, parameter: "statuses");
            query = query.Where(o => parsedStatuses.Contains(o.Status));
        }

        if (!string.IsNullOrWhiteSpace(status))
        {
            if (!Enum.TryParse<OrderStatus>(status.Trim(), ignoreCase: true, out var parsedStatus))
            {
                throw new DomainException("invalid_status_filter", $"Unknown order status '{status}'.");
            }

            query = query.Where(o => o.Status == parsedStatus);
        }

        if (!string.IsNullOrWhiteSpace(paymentStatus))
        {
            if (!Enum.TryParse<PaymentStatus>(paymentStatus.Trim(), ignoreCase: true, out var parsedPaymentStatus))
            {
                throw new DomainException(
                    "invalid_payment_status_filter",
                    $"Unknown payment status '{paymentStatus}'.");
            }

            query = query.Where(o => o.PaymentStatus == parsedPaymentStatus);
        }

        if (!string.IsNullOrWhiteSpace(paymentMethods))
        {
            // paymentMethods is the *chosen* method; paymentStatus is the order-level payment state. They are
            // orthogonal and may be combined.
            var parsedMethods = ParseEnumList<PaymentMethod>(paymentMethods, maxValues: 4, parameter: "paymentMethods");
            query = query.Where(o => parsedMethods.Contains(o.PaymentMethod));
        }

        if (hasTracking.HasValue)
        {
            query = hasTracking.Value
                ? query.Where(o => o.TrackingCode != null && o.TrackingCode != string.Empty)
                : query.Where(o => o.TrackingCode == null || o.TrackingCode == string.Empty);
        }

        if (customerId.HasValue)
        {
            query = query.Where(o => o.CustomerId == customerId.Value);
        }

        if (!string.IsNullOrWhiteSpace(q))
        {
            query = ApplyTextSearch(query, q);
        }

        // v0.3.0-c §2.1 advanced filters. All of them compose with the filters above inside the same
        // tenant-filtered query, so no new code path can widen tenant isolation.
        query = await ApplyAdvancedFiltersAsync(
                query,
                province,
                city,
                categoryId,
                productId,
                fromDate,
                toDate,
                globalCategoryId,
                cancellationToken)
            .ConfigureAwait(false);

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var items = await query
            .OrderByDescending(o => o.PlacedAt)
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .Select(o => new OrderSummaryDto(
                o.Id,
                o.OrderNumber,
                o.CustomerId,
                o.Customer != null ? o.Customer.DisplayName : null,
                o.Status.ToString(),
                o.SubtotalAmount,
                o.ShippingAmount,
                o.TotalAmount,
                o.Currency,
                o.PaymentMethod.ToString(),
                o.PaymentStatus.ToString(),
                o.ShippingCity,
                o.CarrierName,
                o.TrackingCode,
                o.Note,
                o.PlacedAt,
                o.RowVersion))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return new PagedResult<OrderSummaryDto>(items, total, normalizedPage, normalizedSize);
    }

    /// <summary>
    /// Facet values for the order filter drawer (v0.3.0-c §2.2): the distinct non-empty provinces and
    /// province/city pairs the shop's own orders actually carry, sorted ordinally.
    /// </summary>
    /// <remarks>
    /// Only <c>Orders</c> is read, through the tenant query filter, so a second tenant's orders can never
    /// contribute a value. Blank values are dropped after trimming, which also collapses « Tehran » and
    /// «Tehran» into the single value the merchant can then filter by.
    /// </remarks>
    public async Task<OrderFilterOptionsDto> GetMerchantOrderFilterOptionsAsync(
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();

        var rows = await _db.Orders
            .AsNoTracking()
            .Where(o => o.ShippingProvince != null || o.ShippingCity != null)
            // Trimmed and de-duplicated by the database: the drawer asks for this on every open, so a shop
            // with a hundred thousand orders must not ship a hundred thousand pairs to the app server.
            .Select(o => new
            {
                Province = o.ShippingProvince != null ? o.ShippingProvince.Trim() : null,
                City = o.ShippingCity != null ? o.ShippingCity.Trim() : null,
            })
            .Distinct()
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var provinces = rows
            .Select(r => r.Province ?? string.Empty)
            .Where(p => p.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(p => p, StringComparer.Ordinal)
            .ToList();

        var cities = rows
            .Select(r => new OrderFilterCityDto(r.Province ?? string.Empty, r.City ?? string.Empty))
            .Where(c => c.Province.Length > 0 && c.City.Length > 0)
            .Distinct()
            .OrderBy(c => c.Province, StringComparer.Ordinal)
            .ThenBy(c => c.City, StringComparer.Ordinal)
            .ToList();

        return new OrderFilterOptionsDto(provinces, cities);
    }

    public async Task<OrderDetailDto> GetMerchantOrderAsync(
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();
        return await LoadOrderDetailAsync(orderId, requiredCustomerId: null, cancellationToken)
            .ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<OrderStatusHistoryDto>> GetMerchantOrderHistoryAsync(
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();

        var exists = await _db.Orders
            .AsNoTracking()
            .AnyAsync(o => o.Id == orderId, cancellationToken)
            .ConfigureAwait(false);

        if (!exists)
        {
            throw NotFound(orderId);
        }

        return await _db.OrderStatusHistories
            .AsNoTracking()
            .Where(h => h.OrderId == orderId)
            .OrderBy(h => h.OccurredAt)
            .Select(h => new OrderStatusHistoryDto(
                h.Id,
                h.FromStatus.HasValue ? h.FromStatus.Value.ToString() : null,
                h.ToStatus.ToString(),
                h.ActorUserId,
                h.ActorRole,
                h.Reason,
                h.OccurredAt))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    public async Task<OrderDetailDto> TransitionMerchantOrderStatusAsync(
        Guid orderId,
        UpdateOrderStatusRequest request,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();

        if (!Enum.TryParse<OrderStatus>(request.Status.Trim(), ignoreCase: true, out var target))
        {
            throw new DomainException("invalid_status", $"Unknown order status '{request.Status}'.");
        }

        return await ExecuteTransitionAsync(
            tenantId,
            orderId,
            target,
            request.Reason?.Trim(),
            request.RowVersion,
            requiredCustomerId: null,
            customerCancelOnly: false,
            actorRole: _currentUser.Role ?? "MerchantOwner",
            carrierName: string.IsNullOrWhiteSpace(request.CarrierName) ? null : request.CarrierName.Trim(),
            trackingCode: string.IsNullOrWhiteSpace(request.TrackingCode) ? null : request.TrackingCode.Trim(),
            cancellationToken).ConfigureAwait(false);
    }

    public async Task<OrderDetailDto> CancelCustomerOrderAsync(
        Guid orderId,
        CancelOrderRequest? request,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("Authenticated Telegram user is required.");

        var customer = await _db.Customers
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.TelegramUserId == telegramUserId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(orderId);

        return await ExecuteTransitionAsync(
            tenantId,
            orderId,
            OrderStatus.Cancelled,
            request?.Reason?.Trim(),
            expectedRowVersion: null,
            requiredCustomerId: customer.Id,
            customerCancelOnly: true,
            actorRole: "Customer",
            carrierName: null,
            trackingCode: null,
            cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Allows the customer who owns a Pending card-to-card order to upload (or re-upload after
    /// rejection) a payment receipt image. Pauses automatic payment expiry while awaiting review.
    /// </summary>
    public async Task<OrderDetailDto> SubmitCustomerReceiptAsync(
        Guid orderId,
        string? contentType,
        long length,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("Authenticated Telegram user is required.");

        var customer = await _db.Customers
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.TelegramUserId == telegramUserId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(orderId);

        var order = await _db.Orders
            .Include(o => o.Customer)
            .FirstOrDefaultAsync(o => o.Id == orderId && o.CustomerId == customer.Id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(orderId);

        if (order.Status != OrderStatus.Pending ||
            order.PaymentMethod != PaymentMethod.CardToCard ||
            (order.PaymentStatus != PaymentStatus.AwaitingReceipt && order.PaymentStatus != PaymentStatus.Rejected))
        {
            throw new DomainException(
                "receipt_upload_not_allowed",
                "A payment receipt can only be uploaded for a pending card-to-card order awaiting payment.");
        }

        using var buffer = await ImageUploadValidator
            .ValidateAndBufferAsync(contentType, length, content, cancellationToken)
            .ConfigureAwait(false);

        var extension = ImageUploadValidator.GetExtensionForContentType(contentType!);
        var fileName = $"receipt-{Guid.NewGuid():N}{extension}";
        var newPath = await _storage
            .SaveAsync(tenantId, "receipts", orderId, fileName, buffer, cancellationToken)
            .ConfigureAwait(false);

        var previousPath = order.ReceiptStoragePath;
        var now = _clock.UtcNow;

        try
        {
            var tenant = await _db.Tenants
                .AsNoTracking()
                .FirstAsync(t => t.Id == tenantId, cancellationToken)
                .ConfigureAwait(false);

            var merchantTelegramIds = await _db.TenantMembers
                .AsNoTracking()
                .Where(m => m.TenantId == tenantId)
                .Join(
                    _db.Users.AsNoTracking(),
                    m => m.UserId,
                    u => u.Id,
                    (_, u) => u.TelegramUserId)
                .Distinct()
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            order.ReceiptStoragePath = newPath;
            order.ReceiptSubmittedAt = now;
            order.PaymentStatus = PaymentStatus.ReceiptSubmitted;
            order.PaymentRejectionReason = null;
            order.PaymentExpiresAt = null;
            order.UpdatedAt = now;

            var payload = new OrderReceiptSubmittedOutboxPayload(
                order.Id,
                order.OrderNumber,
                tenantId,
                tenant.Name,
                tenant.DefaultLanguage,
                order.Currency,
                order.TotalAmount,
                order.Customer?.DisplayName,
                merchantTelegramIds,
                now);

            _db.OutboxMessages.Add(new OutboxMessage
            {
                Type = OutboxEventTypes.OrderReceiptSubmitted,
                Payload = JsonSerializer.Serialize(payload, _json),
                OccurredAt = now,
                TenantId = tenantId,
                CreatedAt = now,
                UpdatedAt = now,
            });

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            await _storage.DeleteAsync(tenantId, newPath, CancellationToken.None).ConfigureAwait(false);
            throw;
        }

        if (!string.IsNullOrWhiteSpace(previousPath))
        {
            await _storage.DeleteAsync(tenantId, previousPath, cancellationToken).ConfigureAwait(false);
        }

        return await LoadOrderDetailAsync(orderId, customer.Id, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Approves or rejects a submitted card-to-card receipt. On approval, auto-transitions
    /// <c>Pending -&gt; Confirmed</c> when the shop has <c>RequireOrderApproval == false</c>.
    /// On rejection, sets a fresh payment deadline so the customer can re-upload a valid receipt.
    /// </summary>
    public async Task<OrderDetailDto> ReviewOrderPaymentAsync(
        Guid orderId,
        PaymentDecisionRequest request,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var isInMemory = IsInMemory();
        // Set inside the transaction, acted on only after it commits: the delivery pass opens its own transaction.
        var deliverAfterCommit = false;
        var transaction = isInMemory
            ? null
            : await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            var order = await _db.Orders
                .Include(o => o.Customer)
                .FirstOrDefaultAsync(o => o.Id == orderId, cancellationToken)
                .ConfigureAwait(false)
                ?? throw NotFound(orderId);

            if (order.Status != OrderStatus.Pending ||
                order.PaymentMethod != PaymentMethod.CardToCard ||
                order.PaymentStatus != PaymentStatus.ReceiptSubmitted)
            {
                throw new DomainException(
                    "payment_not_reviewable",
                    "Only a pending card-to-card order with a submitted receipt can be reviewed.");
            }

            var tenant = await _db.Tenants
                .AsNoTracking()
                .FirstAsync(t => t.Id == tenantId, cancellationToken)
                .ConfigureAwait(false);

            var now = _clock.UtcNow;
            var reason = string.IsNullOrWhiteSpace(request.Reason) ? null : request.Reason.Trim();
            var autoConfirmed = false;

            if (request.Approve)
            {
                order.PaymentStatus = PaymentStatus.Verified;
                deliverAfterCommit = true;
                order.PaymentVerifiedAt = now;
                order.PaymentVerifiedByUserId = _currentUser.UserId;
                order.PaymentRejectionReason = null;
                order.PaymentExpiresAt = null;
                order.UpdatedAt = now;

                if (!tenant.RequireOrderApproval)
                {
                    autoConfirmed = true;
                    order.TransitionTo(OrderStatus.Confirmed);

                    _db.OrderStatusHistories.Add(new OrderStatusHistory
                    {
                        TenantId = tenantId,
                        OrderId = order.Id,
                        FromStatus = OrderStatus.Pending,
                        ToStatus = OrderStatus.Confirmed,
                        ActorUserId = _currentUser.UserId,
                        ActorRole = _currentUser.Role ?? "MerchantOwner",
                        Reason = reason ?? "payment_verified",
                        OccurredAt = now,
                        CreatedAt = now,
                        UpdatedAt = now,
                    });
                }
            }
            else
            {
                order.PaymentStatus = PaymentStatus.Rejected;
                order.PaymentRejectionReason = reason;
                // v0.5.0: rejecting a receipt no longer arms a countdown. The buyer may re-upload whenever; the
                // merchant cancels the order explicitly if the transfer never arrives.
                order.PaymentExpiresAt = null;
                order.UpdatedAt = now;
            }

            var payload = new OrderPaymentReviewedOutboxPayload(
                order.Id,
                order.OrderNumber,
                tenantId,
                tenant.Name,
                tenant.DefaultLanguage,
                order.Customer?.TelegramUserId ?? 0,
                request.Approve,
                autoConfirmed,
                reason,
                now);

            _db.OutboxMessages.Add(new OutboxMessage
            {
                Type = OutboxEventTypes.OrderPaymentReviewed,
                Payload = JsonSerializer.Serialize(payload, _json),
                OccurredAt = now,
                TenantId = tenantId,
                CreatedAt = now,
                UpdatedAt = now,
            });

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }

        if (deliverAfterCommit && _digitalDelivery is not null)
        {
            await TriggerDigitalDeliveryAsync(orderId, cancellationToken).ConfigureAwait(false);
        }

        return await LoadOrderDetailAsync(orderId, requiredCustomerId: null, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Runs the delivery pass after the payment decision is committed, in its own transaction.
    /// </summary>
    /// <remarks>
    /// The money decision must not be rolled back because the code pool or the shop's digital config is unhappy, so a
    /// domain-level failure here is logged and swallowed: the buyer's order view and the merchant retry endpoint both
    /// re-run the same pass, which is where a genuine problem becomes visible and fixable.
    /// </remarks>
    private async Task TriggerDigitalDeliveryAsync(Guid orderId, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();

        try
        {
            await _digitalDelivery!
                .DeliverPaidOrderAsync(tenantId, orderId, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (DomainException)
        {
            // Expected outcomes (disabled delivery, nothing configured) are surfaced to the buyer through the order view,
            // never as a failure of the payment review itself.
        }
    }

    /// <summary>
    /// Auto-cancels a single unpaid card-to-card order whose payment deadline elapsed and
    /// restores all item stock atomically. Called inside a per-tenant system scope.
    /// </summary>
    public async Task<bool> ExpireUnpaidOrderAsync(
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var now = _clock.UtcNow;
        var isInMemory = IsInMemory();
        var transaction = isInMemory
            ? null
            : await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            var orderQuery = (isInMemory ? _db.Orders : _db.Orders.AsNoTracking())
                .Include(o => o.Customer)
                .Include(o => o.Items);

            var order = await orderQuery
                .FirstOrDefaultAsync(o => o.Id == orderId, cancellationToken)
                .ConfigureAwait(false);

            if (order is null ||
                order.Status != OrderStatus.Pending ||
                (order.PaymentStatus != PaymentStatus.AwaitingReceipt && order.PaymentStatus != PaymentStatus.Rejected) ||
                // v0.5.0: a receipt (or a review already in flight) means the buyer has done their part; the order
                // is never expired out from under the merchant's queue.
                order.ReceiptStoragePath is not null ||
                order.ReceiptSubmittedAt.HasValue ||
                !order.PaymentExpiresAt.HasValue ||
                order.PaymentExpiresAt.Value > now)
            {
                return false;
            }

            if (isInMemory)
            {
                order.TransitionTo(OrderStatus.Cancelled);
                order.PaymentExpiresAt = null;
                order.UpdatedAt = now;
            }
            else
            {
                var affected = await _db.Orders
                    .Where(o =>
                        o.Id == orderId &&
                        o.TenantId == tenantId &&
                        o.Status == OrderStatus.Pending &&
                        (o.PaymentStatus == PaymentStatus.AwaitingReceipt || o.PaymentStatus == PaymentStatus.Rejected) &&
                        o.ReceiptStoragePath == null &&
                        o.ReceiptSubmittedAt == null &&
                        o.PaymentExpiresAt != null &&
                        o.PaymentExpiresAt <= now)
                    .ExecuteUpdateAsync(
                        setters => setters
                            .SetProperty(o => o.Status, OrderStatus.Cancelled)
                            .SetProperty(o => o.PaymentExpiresAt, (DateTimeOffset?)null)
                            .SetProperty(o => o.UpdatedAt, now),
                        cancellationToken)
                    .ConfigureAwait(false);

                if (affected == 0)
                {
                    return false;
                }
            }

            await RestoreStockAsync(
                    tenantId,
                    order.Id,
                    order.OrderNumber,
                    order.Items,
                    now,
                    isInMemory,
                    StockMovementSource.OrderExpired,
                    cancellationToken)
                .ConfigureAwait(false);

            var tenant = await _db.Tenants
                .AsNoTracking()
                .FirstAsync(t => t.Id == tenantId, cancellationToken)
                .ConfigureAwait(false);

            _db.OrderStatusHistories.Add(new OrderStatusHistory
            {
                TenantId = tenantId,
                OrderId = order.Id,
                FromStatus = OrderStatus.Pending,
                ToStatus = OrderStatus.Cancelled,
                ActorUserId = null,
                ActorRole = "System",
                Reason = "payment_expired",
                OccurredAt = now,
                CreatedAt = now,
                UpdatedAt = now,
            });

            var payload = new OrderStatusChangedOutboxPayload(
                order.Id,
                order.OrderNumber,
                tenantId,
                tenant.Name,
                tenant.DefaultLanguage,
                order.Currency,
                order.TotalAmount,
                OrderStatus.Pending.ToString(),
                OrderStatus.Cancelled.ToString(),
                order.Customer?.TelegramUserId ?? 0,
                ActorUserId: null,
                ActorRole: "System",
                Reason: "payment_expired",
                CarrierName: null,
                TrackingCode: null,
                OccurredAt: now);

            _db.OutboxMessages.Add(new OutboxMessage
            {
                Type = OutboxEventTypes.OrderStatusChanged,
                Payload = JsonSerializer.Serialize(payload, _json),
                OccurredAt = now,
                TenantId = tenantId,
                CreatedAt = now,
                UpdatedAt = now,
            });

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }

            return true;
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    internal async Task<OrderDetailDto> LoadOrderDetailAsync(
        Guid orderId,
        Guid? requiredCustomerId,
        CancellationToken cancellationToken)
    {
        var query = _db.Orders
            .AsNoTracking()
            .Include(o => o.Customer)
            .Include(o => o.Items)
            .Include(o => o.StatusHistory)
            .Where(o => o.Id == orderId);

        if (requiredCustomerId.HasValue)
        {
            query = query.Where(o => o.CustomerId == requiredCustomerId.Value);
        }

        var order = await query.FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false)
            ?? throw NotFound(orderId);

        return MapDetail(order, includeMerchantVariantSku: !requiredCustomerId.HasValue);
    }

    private async Task<OrderDetailDto> ExecuteTransitionAsync(
        Guid tenantId,
        Guid orderId,
        OrderStatus target,
        string? reason,
        uint? expectedRowVersion,
        Guid? requiredCustomerId,
        bool customerCancelOnly,
        string actorRole,
        string? carrierName,
        string? trackingCode,
        CancellationToken cancellationToken)
    {
        var isInMemory = IsInMemory();

        // Joins a caller-owned transaction when there is one (atomic bulk status, idempotent imports): the
        // state machine must then be part of that single unit of work, not a nested one. Only when we are the
        // outermost caller do we own the commit.
        var ownsTransaction = !isInMemory && _db.Database.CurrentTransaction is null;
        var transaction = ownsTransaction
            ? await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
            : null;

        try
        {
            var query = (isInMemory ? _db.Orders : _db.Orders.AsNoTracking())
                .Include(o => o.Customer)
                .Include(o => o.Items)
                .Where(o => o.Id == orderId);

            if (requiredCustomerId.HasValue)
            {
                query = query.Where(o => o.CustomerId == requiredCustomerId.Value);
            }

            var order = await query.FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false)
                ?? throw NotFound(orderId);

            var tenant = await _db.Tenants
                .AsNoTracking()
                .FirstAsync(t => t.Id == tenantId, cancellationToken)
                .ConfigureAwait(false);

            var fromStatus = order.Status;

            if (customerCancelOnly)
            {
                var allowedForCustomer = fromStatus == OrderStatus.Pending ||
                    (fromStatus == OrderStatus.Confirmed &&
                     !tenant.RequireOrderApproval &&
                     order.PaymentStatus != PaymentStatus.Verified);

                if (!allowedForCustomer)
                {
                    throw new InvalidOrderStatusTransitionException(fromStatus, OrderStatus.Cancelled);
                }
            }

            if (!Order.CanTransition(fromStatus, target))
            {
                throw new InvalidOrderStatusTransitionException(fromStatus, target);
            }

            if (expectedRowVersion.HasValue && order.RowVersion != expectedRowVersion.Value)
            {
                throw new DomainException(
                    "concurrency_conflict",
                    "The order was modified concurrently; reload and retry.");
            }

            var now = _clock.UtcNow;
            var resolvedCarrier = target == OrderStatus.Shipped ? carrierName ?? order.CarrierName : order.CarrierName;
            var resolvedTracking = target == OrderStatus.Shipped ? trackingCode ?? order.TrackingCode : order.TrackingCode;
            var resolvedShippedAt = target == OrderStatus.Shipped ? now : order.ShippedAt;
            var resolvedExpiry = target is OrderStatus.Cancelled or OrderStatus.Confirmed
                ? null
                : order.PaymentExpiresAt;

            if (isInMemory)
            {
                order.TransitionTo(target);
                order.CarrierName = resolvedCarrier;
                order.TrackingCode = resolvedTracking;
                order.ShippedAt = resolvedShippedAt;
                order.PaymentExpiresAt = resolvedExpiry;
                order.UpdatedAt = now;
            }
            else
            {
                // Conditional atomic update guards against concurrent double-cancellation
                // so stock restoration can run at most once (contract v1.2 §3.4).
                var updateQuery = _db.Orders
                    .Where(o => o.Id == orderId && o.TenantId == tenantId && o.Status == fromStatus);

                if (expectedRowVersion.HasValue)
                {
                    var expected = expectedRowVersion.Value;
                    updateQuery = updateQuery.Where(o => o.RowVersion == expected);
                }

                var affected = await updateQuery
                    .ExecuteUpdateAsync(
                        setters => setters
                            .SetProperty(o => o.Status, target)
                            .SetProperty(o => o.CarrierName, resolvedCarrier)
                            .SetProperty(o => o.TrackingCode, resolvedTracking)
                            .SetProperty(o => o.ShippedAt, resolvedShippedAt)
                            .SetProperty(o => o.PaymentExpiresAt, resolvedExpiry)
                            .SetProperty(o => o.UpdatedAt, now),
                        cancellationToken)
                    .ConfigureAwait(false);

                if (affected == 0)
                {
                    throw new DomainException(
                        "concurrency_conflict",
                        "The order status changed concurrently; reload and retry.");
                }
            }

            // Restore stock idempotently on EVERY transition into Cancelled (contract v1.2 §3.4).
            if (Order.RestoresStock(target))
            {
                await RestoreStockAsync(
                        tenantId,
                        order.Id,
                        order.OrderNumber,
                        order.Items,
                        now,
                        isInMemory,
                        StockMovementSource.OrderCancelled,
                        cancellationToken)
                    .ConfigureAwait(false);
            }

            _db.OrderStatusHistories.Add(new OrderStatusHistory
            {
                TenantId = tenantId,
                OrderId = order.Id,
                FromStatus = fromStatus,
                ToStatus = target,
                ActorUserId = _currentUser.UserId,
                ActorRole = actorRole,
                Reason = reason,
                OccurredAt = now,
                CreatedAt = now,
                UpdatedAt = now,
            });

            var payload = new OrderStatusChangedOutboxPayload(
                order.Id,
                order.OrderNumber,
                tenantId,
                tenant.Name,
                tenant.DefaultLanguage,
                order.Currency,
                order.TotalAmount,
                fromStatus.ToString(),
                target.ToString(),
                order.Customer?.TelegramUserId ?? 0,
                _currentUser.UserId,
                actorRole,
                reason,
                target == OrderStatus.Shipped ? resolvedCarrier : null,
                target == OrderStatus.Shipped ? resolvedTracking : null,
                now);

            _db.OutboxMessages.Add(new OutboxMessage
            {
                Type = OutboxEventTypes.OrderStatusChanged,
                Payload = JsonSerializer.Serialize(payload, _json),
                OccurredAt = now,
                TenantId = tenantId,
                CreatedAt = now,
                UpdatedAt = now,
            });

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }

        return await LoadOrderDetailAsync(orderId, requiredCustomerId, cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task RestoreStockAsync(
        Guid tenantId,
        Guid orderId,
        int orderNumber,
        ICollection<OrderItem> items,
        DateTimeOffset now,
        bool isInMemory,
        StockMovementSource source,
        CancellationToken cancellationToken)
    {
        foreach (var item in items.OrderBy(i => i.ProductId).ThenBy(i => i.VariantId))
        {
            // v0.7.0 §2.1: a variant line restores onto the VARIANT row — even when the variant was
            // deactivated after placement (note the absence of an IsActive predicate) — and Product.Stock
            // is never written. This single funnel serves merchant cancellation and unpaid-order expiry.
            if (item.VariantId is { } restoreVariantId)
            {
                var variantStockAfter = 0;
                if (isInMemory)
                {
                    var variant = await _db.ProductVariants
                        .FirstOrDefaultAsync(v => v.Id == restoreVariantId, cancellationToken)
                        .ConfigureAwait(false);
                    if (variant is not null)
                    {
                        variant.Stock += item.Quantity;
                        variant.UpdatedAt = now;
                        variantStockAfter = variant.Stock;
                    }
                }
                else
                {
                    await _db.ProductVariants
                        .Where(v => v.Id == restoreVariantId && v.TenantId == tenantId)
                        .ExecuteUpdateAsync(
                            setters => setters
                                .SetProperty(v => v.Stock, v => v.Stock + item.Quantity)
                                .SetProperty(v => v.UpdatedAt, now),
                            cancellationToken)
                        .ConfigureAwait(false);

                    variantStockAfter = await _db.ProductVariants
                        .AsNoTracking()
                        .Where(v => v.Id == restoreVariantId && v.TenantId == tenantId)
                        .Select(v => v.Stock)
                        .FirstOrDefaultAsync(cancellationToken)
                        .ConfigureAwait(false);
                }

                StockLedger.Add(_db, StockLedger.Record(
                    tenantId,
                    item.ProductId,
                    item.Quantity,
                    variantStockAfter,
                    source,
                    now,
                    orderId: orderId,
                    orderNumber: orderNumber,
                    variantId: restoreVariantId));

                await _stockLifecycle
                    .TrackChangeAsync(
                        item.ProductId,
                        variantStockAfter - item.Quantity,
                        variantStockAfter,
                        source,
                        cancellationToken,
                        restoreVariantId)
                    .ConfigureAwait(false);
                continue;
            }

            var stockAfter = 0;
            if (isInMemory)
            {
                var product = await _db.Products
                    .FirstOrDefaultAsync(p => p.Id == item.ProductId, cancellationToken)
                    .ConfigureAwait(false);
                if (product is not null)
                {
                    product.Stock += item.Quantity;
                    product.UpdatedAt = now;
                    stockAfter = product.Stock;
                }
            }
            else
            {
                await _db.Products
                    .Where(p => p.Id == item.ProductId && p.TenantId == tenantId)
                    .ExecuteUpdateAsync(
                        setters => setters
                            .SetProperty(p => p.Stock, p => p.Stock + item.Quantity)
                            .SetProperty(p => p.UpdatedAt, now),
                        cancellationToken)
                    .ConfigureAwait(false);

                stockAfter = await _db.Products
                    .AsNoTracking()
                    .Where(p => p.Id == item.ProductId && p.TenantId == tenantId)
                    .Select(p => p.Stock)
                    .FirstOrDefaultAsync(cancellationToken)
                    .ConfigureAwait(false);
            }

            // Same transaction as the restore: the ledger records why the units came back, and the shared stock
            // hook fires the 0 → >0 back-in-stock trigger (a cancellation can genuinely restock a sold-out item).
            StockLedger.Add(_db, StockLedger.Record(
                tenantId,
                item.ProductId,
                item.Quantity,
                stockAfter,
                source,
                now,
                orderId: orderId,
                orderNumber: orderNumber));

            await _stockLifecycle
                .TrackChangeAsync(
                    item.ProductId,
                    stockAfter - item.Quantity,
                    stockAfter,
                    source,
                    cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private OrderDetailDto MapDetail(Order order, bool includeMerchantVariantSku = true) =>
        new(
            order.Id,
            order.OrderNumber,
            order.CustomerId,
            order.Customer?.DisplayName,
            order.Status.ToString(),
            order.SubtotalAmount,
            order.ShippingAmount,
            order.TotalAmount,
            order.Currency,
            order.ShippingMethodNameSnapshot,
            order.IsShippingPayAtDestination,
            order.RecipientName,
            order.RecipientPhone,
            order.ShippingProvince,
            order.ShippingCity,
            order.ShippingAddressSnapshot,
            order.ShippingPostalCode,
            order.PaymentMethod.ToString(),
            order.PaymentStatus.ToString(),
            string.IsNullOrWhiteSpace(order.ReceiptStoragePath)
                ? null
                : _storage.GetPublicUrl(order.ReceiptStoragePath),
            order.ReceiptSubmittedAt,
            order.PaymentVerifiedAt,
            order.PaymentRejectionReason,
            order.PaymentExpiresAt,
            order.CarrierName,
            order.TrackingCode,
            order.ShippedAt,
            order.Note,
            order.PlacedAt,
            order.RowVersion,
            order.Items
                .OrderBy(i => i.ProductNameSnapshot, StringComparer.Ordinal)
                .Select(i => new OrderItemDto(
                    i.Id,
                    i.ProductId,
                    i.ProductNameSnapshot,
                    i.UnitPrice,
                    i.Quantity,
                    i.UnitPrice * i.Quantity,
                    i.VariantId,
                    i.VariantLabelSnapshot,
                    includeMerchantVariantSku ? i.VariantSkuSnapshot : null,
                    DeserializeVariantOptions(i.VariantOptionsSnapshotJson)))
                .ToList(),
            order.StatusHistory
                .OrderBy(h => h.OccurredAt)
                .Select(h => new OrderStatusHistoryDto(
                    h.Id,
                    h.FromStatus.HasValue ? h.FromStatus.Value.ToString() : null,
                    h.ToStatus.ToString(),
                    h.ActorUserId,
                    h.ActorRole,
                    h.Reason,
                    h.OccurredAt))
                .ToList(),
            order.CouponCode,
            order.CouponDiscountAmount);

    /// <summary>Parses the frozen placement-time options snapshot; null for variant-less lines (and for a
    /// corrupt snapshot a detail read must never fail on, the line simply carries no options).</summary>
    private static List<OrderItemVariantOptionDto>? DeserializeVariantOptions(string? snapshotJson)
    {
        if (string.IsNullOrWhiteSpace(snapshotJson))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<List<OrderItemVariantOptionDto>>(snapshotJson, _json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// Applies the v0.3.0-c §2.1 filter set to the caller's already tenant-scoped order query. Every branch is
    /// additive and a blank value means "no filter", exactly like the existing <c>q</c>/<c>status</c> parameters.
    /// </summary>
    private async Task<IQueryable<Order>> ApplyAdvancedFiltersAsync(
        IQueryable<Order> query,
        string? province,
        string? city,
        Guid? categoryId,
        Guid? productId,
        DateTimeOffset? fromDate,
        DateTimeOffset? toDate,
        Guid? globalCategoryId,
        CancellationToken cancellationToken)
    {
        if (!string.IsNullOrWhiteSpace(province))
        {
            // Case-insensitive exact match, following the W6-6 search convention: Application has no Npgsql
            // reference (ILike is a provider extension), so both sides are lowered instead. The column is
            // trimmed too, so the value the facet list offers («Tehran») still selects a snapshot stored as
            // «tehran ». No wildcard is added and the input's LIKE metacharacters are escaped, so a merchant
            // typing «%» cannot turn the filter into a match-all.
            var pattern = EscapeLikeValue(province.Trim().ToLowerInvariant());

#pragma warning disable CA1304, CA1311
            // Same rationale as ApplyTextSearch: this ToLower() is not executed on the client — EF translates
            // it to SQL lower(), which is culture-independent, and the compared value was already lowered
            // invariantly above.
            query = query.Where(o =>
                o.ShippingProvince != null &&
                EF.Functions.Like(o.ShippingProvince.Trim().ToLower(), pattern, SearchPattern.EscapeChar));
#pragma warning restore CA1304, CA1311
        }

        if (!string.IsNullOrWhiteSpace(city))
        {
            // Exact equality by contract: it rides the existing (TenantId, ShippingCity) index.
            var trimmedCity = city.Trim();
            query = query.Where(o => o.ShippingCity == trimmedCity);
        }

        if (categoryId.HasValue)
        {
            // The closure is tenant-scoped by construction (CollectSubtreeIdsAsync walks only the caller's
            // category set), so a foreign id resolves to itself and matches no product of this shop — the
            // response is empty instead of confirming that the category exists somewhere else.
            var subtreeIds = await CategoryHierarchy
                .CollectSubtreeIdsAsync(_db.Categories, categoryId.Value, cancellationToken)
                .ConfigureAwait(false);

            var productIdsInSubtree = _db.Products
                .Where(p => p.CategoryId != null && subtreeIds.Contains(p.CategoryId!.Value))
                .Select(p => p.Id);

            query = query.Where(o => o.Items.Any(i => productIdsInSubtree.Contains(i.ProductId)));
        }

        if (globalCategoryId.HasValue)
        {
            // v0.11.0 §4.4: shared taxonomy subtree (GlobalCategories.ParentId) -> products linked to a
            // node in it -> orders carrying one of those products. Unknown id -> 404 global_category_not_found.
            var taxonomyExists = await _db.GlobalCategories
                .AsNoTracking()
                .AnyAsync(c => c.Id == globalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false);
            if (!taxonomyExists)
            {
                throw new NotFoundException(
                    "global_category_not_found",
                    $"Global category '{globalCategoryId.Value}' was not found in the taxonomy.");
            }

            var globalSubtreeIds = await GlobalCategoryHierarchy
                .SubtreeIdsAsync(_db.GlobalCategories, globalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false);

            var globalProductIds = _db.Products
                .Where(p => p.GlobalCategoryId != null && globalSubtreeIds.Contains(p.GlobalCategoryId.Value))
                .Select(p => p.Id);

            query = query.Where(o => o.Items.Any(i => globalProductIds.Contains(i.ProductId)));
        }

        if (productId.HasValue)
        {
            var id = productId.Value;
            query = query.Where(o => o.Items.Any(i => i.ProductId == id));
        }

        // Inclusive on both ends, on PlacedAt: it is the column the list sorts by and publishes, and
        // (TenantId, Status, PlacedAt) already indexes it, so the range filter stays on that index
        // (ADR/contract C-1) instead of the unindexed CreatedAt audit column.
        if (fromDate.HasValue)
        {
            var lowerBound = fromDate.Value;
            query = query.Where(o => o.PlacedAt >= lowerBound);
        }

        if (toDate.HasValue)
        {
            var upperBound = toDate.Value;
            query = query.Where(o => o.PlacedAt <= upperBound);
        }

        return query;
    }

    /// <summary>Escapes the LIKE/ILIKE metacharacters of a literal value; adds no wildcards of its own.</summary>
    private static string EscapeLikeValue(string value) =>
        value
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("_", "\\_", StringComparison.Ordinal);

    /// <summary>
    /// W6-6 free-text search over the caller's orders: order number (with or without a leading «#», Persian/
    /// Arabic digits normalised to ASCII), customer display name, customer Telegram username, customer phone and
    /// the tracking code. Composes with the status/payment/customer filters in the same tenant-scoped query.
    /// </summary>
    private static IQueryable<Order> ApplyTextSearch(IQueryable<Order> query, string rawTerm)
    {
        var normalized = DigitNormalizer.ToAsciiDigits(rawTerm);
        var pattern = SearchPattern.Contains(normalized);

        // Orders are matched by number, not by text, so «#1003», «1003» and «۱۰۰۳» all reach order 1003:
        // drop the decorative «#» and compare the ASCII digit run against the number's text form.
        var orderNumberTerm = normalized.Trim().TrimStart('#').Trim();
        var matchesOrderNumber = orderNumberTerm.Length > 0 && orderNumberTerm.All(char.IsAsciiDigit);

#pragma warning disable CA1304, CA1311, CA1305
        // CA1305 is suppressed for one reason: OrderNumber is a non-negative int, and int.ToString() yields the
        // same ASCII digits in every culture — the comparison is against an already-normalised ASCII digit run.
        return query.Where(o =>
            (o.TrackingCode != null &&
             EF.Functions.Like(o.TrackingCode.ToLower(), pattern, SearchPattern.EscapeChar)) ||
            (matchesOrderNumber && o.OrderNumber.ToString().Contains(orderNumberTerm)) ||
            (o.Customer != null &&
             ((o.Customer.DisplayName != null &&
               EF.Functions.Like(o.Customer.DisplayName.ToLower(), pattern, SearchPattern.EscapeChar)) ||
              (o.Customer.TelegramUsername != null &&
               EF.Functions.Like(o.Customer.TelegramUsername.ToLower(), pattern, SearchPattern.EscapeChar)) ||
              (o.Customer.Phone != null &&
               EF.Functions.Like(o.Customer.Phone.ToLower(), pattern, SearchPattern.EscapeChar)))));
#pragma warning restore CA1304, CA1311, CA1305
    }

    /// <summary>
    /// Sets (or keeps) the carrier and tracking code of an order without touching its status
    /// (v0.4.0-contract §2.5). Used by <c>PATCH /merchant/orders/{id}/tracking</c> and by the bulk import, so
    /// both paths share one write, one tenant guard and one concurrency check.
    /// </summary>
    /// <remarks>
    /// A tracking edit is not a status transition: it writes no <c>OrderStatusHistory</c> row, no
    /// <c>StockMovement</c> and no outbox message. Only <c>UpdatedAt</c> changes (plus the edited columns).
    /// </remarks>
    /// <exception cref="NotFoundException"><c>404 order_not_found</c> for unknown and foreign ids alike.</exception>
    /// <exception cref="DomainException"><c>concurrency_conflict</c> (409) or the supplied status-rejection code.</exception>
    public async Task UpdateTrackingAsync(
        Guid orderId,
        string? carrierName,
        string? trackingCode,
        uint? expectedRowVersion,
        IReadOnlyCollection<OrderStatus> editableStatuses,
        string notEditableCode,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();

        var order = await _db.Orders
            .FirstOrDefaultAsync(o => o.Id == orderId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(orderId);

        if (!editableStatuses.Contains(order.Status))
        {
            throw new DomainException(
                notEditableCode,
                $"An order with status '{order.Status}' does not accept carrier/tracking edits.",
                new Dictionary<string, object?> { ["currentStatus"] = order.Status.ToString() });
        }

        if (expectedRowVersion.HasValue && order.RowVersion != expectedRowVersion.Value)
        {
            throw ConcurrencyConflict();
        }

        if (carrierName is not null)
        {
            order.CarrierName = carrierName;
        }

        if (trackingCode is not null)
        {
            order.TrackingCode = trackingCode;
        }

        order.UpdatedAt = _clock.UtcNow;

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateConcurrencyException)
        {
            // xmin changed between the read and the write: another request edited the same row.
            throw ConcurrencyConflict();
        }
    }

    /// <summary>
    /// Reads the caller's orders by id and takes a row lock on each, for the duration of the ambient
    /// transaction (v0.4.0 §2.4 atomic bulk).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <c>FOR UPDATE</c> plus the tenant query filter is what makes «validate everything, then apply
    /// everything» safe: no concurrent transition can commit between the two phases.
    /// </para>
    /// <para>
    /// The SQL is raw because <c>FOR UPDATE</c> has no LINQ form, but it stays parameterised, and <c>xmin</c> is
    /// projected explicitly because it is a system column that <c>*</c> does not return while
    /// <c>Orders.RowVersion</c> is mapped to it.
    /// </para>
    /// </remarks>
    public async Task<IReadOnlyList<Order>> LockOrdersForUpdateAsync(
        IReadOnlyCollection<Guid> orderIds,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();

        var ids = orderIds.Distinct().ToArray();

        var isRelational = !string.Equals(
            _db.Database.ProviderName,
            "Microsoft.EntityFrameworkCore.InMemory",
            StringComparison.Ordinal);

        if (!isRelational)
        {
            return await _db.Orders
                .Where(o => ids.Contains(o.Id))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
        }

        return await _db.Orders
            .FromSql($"""
                SELECT o.*, xmin
                FROM "Orders" AS o
                WHERE o."Id" = ANY({ids})
                FOR UPDATE
                """)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private Guid RequireTenantId() =>
        _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidOperationException("OrderService ran without a resolved tenant.");

    private bool IsInMemory() =>
        string.Equals(_db.Database.ProviderName, "Microsoft.EntityFrameworkCore.InMemory", StringComparison.Ordinal);

    private static NotFoundException NotFound(Guid orderId) =>
        new("order_not_found", $"Order '{orderId}' was not found.");

    private static DomainException ConcurrencyConflict() =>
        new("concurrency_conflict", "The order was modified concurrently; reload and retry.");

    /// <summary>
    /// Parses a comma-separated enum filter (<c>statuses</c>, <c>paymentMethods</c>): every token must name a
    /// defined member, duplicates collapse, and the bound is enforced before it reaches SQL.
    /// </summary>
    /// <exception cref="DomainException"><c>400 invalid_filter</c> for an unknown member, an empty list or too many values.</exception>
    private static List<TEnum> ParseEnumList<TEnum>(string raw, int maxValues, string parameter)
        where TEnum : struct, Enum
    {
        var values = new List<TEnum>();

        foreach (var token in raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!Enum.TryParse<TEnum>(token, ignoreCase: true, out var value) || !Enum.IsDefined(value))
            {
                throw new DomainException(
                    "invalid_filter",
                    $"Unknown value '{token}' for '{parameter}'.",
                    new Dictionary<string, object?> { ["parameter"] = parameter });
            }

            if (!values.Contains(value))
            {
                values.Add(value);
            }
        }

        if (values.Count == 0)
        {
            throw new DomainException(
                "invalid_filter",
                $"'{parameter}' must name at least one value.",
                new Dictionary<string, object?> { ["parameter"] = parameter });
        }

        if (values.Count > maxValues)
        {
            throw new DomainException(
                "invalid_filter",
                $"'{parameter}' accepts at most {maxValues} values.",
                new Dictionary<string, object?> { ["parameter"] = parameter });
        }

        return values;
    }
}
