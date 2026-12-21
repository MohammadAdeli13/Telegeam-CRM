using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Application.Telegram.Payloads;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Digital;

/// <summary>One delivered secret as stored in <c>OrderDigitalDeliveries.DeliveredItemsJson</c>.</summary>
public sealed record DeliveredItem(int Index, string Value);

/// <summary>A resolved download: the stream plus the metadata the HTTP layer needs for its headers.</summary>
public sealed record DigitalDownloadContent(Stream Content, string FileName, string ContentType, long SizeBytes);

/// <summary>
/// The delivery engine (v0.6.0 §3.1–§3.6): claims codes atomically, writes the delivery ledger, stages the buyer/seller
/// notifications, mints download tokens and hands the buyer's view back to the storefront.
/// </summary>
/// <remarks>
/// <para>
/// Tenant scoping: every query here uses <c>IgnoreQueryFilters()</c> plus an explicit <c>TenantId</c> predicate. The same
/// service runs inside a buyer/merchant request (tenant resolved from the JWT) and inside the outbox worker (no ambient
/// tenant at all), and an explicit predicate is the only form that behaves identically in both while never widening.
/// </para>
/// <para>
/// Payment gate (§3.0): nothing is claimed and nothing is shown unless <c>PaymentStatus</c> is
/// <see cref="PaymentStatus.Verified"/> or <see cref="PaymentStatus.NotRequired"/>.
/// </para>
/// </remarks>
public sealed partial class DigitalDeliveryService : IDigitalDeliveryTrigger
{
    /// <summary>Serialises <see cref="DeliveredItem"/> and the buyer DTOs consistently with the public API (camelCase).</summary>
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Polling-free retry ceiling: after this many failed attempts the item still retries, but only on demand.</summary>
    public static readonly TimeSpan TokenLifetime = TimeSpan.FromMinutes(2);

    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly IClock _clock;
    private readonly IDigitalDownloadTokenStore _tokens;
    private readonly IFileStorageService _storage;
    private readonly DigitalResendLimiter _resendLimiter;
    private readonly DigitalDeliveryNotifier _notifier;
    private readonly ILogger<DigitalDeliveryService> _logger;

    public DigitalDeliveryService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IDigitalDownloadTokenStore tokens,
        IFileStorageService storage,
        DigitalResendLimiter resendLimiter,
        DigitalDeliveryNotifier notifier,
        ILogger<DigitalDeliveryService> logger)
    {
        _db = db;
        _tenantContext = tenantContext;
        _clock = clock;
        _tokens = tokens;
        _storage = storage;
        _resendLimiter = resendLimiter;
        _notifier = notifier;
        _logger = logger;
    }

    private Guid TenantId =>
        _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidOperationException("A digital-delivery request ran without a resolved tenant.");

    /// <summary>
    /// Merchant «تکمیل/ارسال مجدد تحویل» (endpoint 17). Retries every failed/out-of-stock item of the order and reports
    /// what happened; nothing retryable at all is a 409 <c>digital_delivery_not_retryable</c>.
    /// </summary>
    public async Task<RetryDigitalDeliveryResult> RetryOrderAsync(Guid orderId, CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var pass = await EnsureDeliveredAsync(tenantId, orderId, allowRetry: true, throwOnUnpaid: true, cancellationToken)
            .ConfigureAwait(false);

        if (pass.Delivered == 0 && pass.OutOfStock == 0)
        {
            throw new DomainException(
                "digital_delivery_not_retryable",
                $"Order '{orderId}' has no digital delivery left to retry.");
        }

        return new RetryDigitalDeliveryResult(pass.Delivered + pass.OutOfStock, pass.Delivered, pass.OutOfStock);
    }

    /// <summary>
    /// Buyer order detail extension (endpoint 21). Delivers anything still pending (the buyer opening the order is the
    /// trigger after payment), then returns only <c>Delivered</c> rows of this buyer's own order.
    /// </summary>
    public async Task<IReadOnlyList<BuyerDigitalDeliveryDto>> GetBuyerDeliveriesAsync(
        Guid orderId,
        Guid customerId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;

        var ownsOrder = await _db.Orders
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AnyAsync(
                o => o.Id == orderId && o.TenantId == tenantId && o.CustomerId == customerId,
                cancellationToken)
            .ConfigureAwait(false);

        if (!ownsOrder)
        {
            throw new NotFoundException("order_not_found", $"Order '{orderId}' was not found.");
        }

        // A read-triggered pass never retries an OutOfStock row (that is the merchant's explicit action) and never throws
        // on an unpaid order — it simply has nothing to show.
        await EnsureDeliveredAsync(tenantId, orderId, allowRetry: false, throwOnUnpaid: false, cancellationToken)
            .ConfigureAwait(false);

        return await LoadBuyerDtosAsync(tenantId, orderId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Buyer «ارسال مجدد در تلگرام» (endpoint 18): re-sends the already delivered DM, three times an hour at most.</summary>
    public async Task<ResendDigitalDeliveryResult> ResendAsync(
        Guid orderId,
        long telegramUserId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var order = await LoadOrderAsync(tenantId, orderId, cancellationToken).ConfigureAwait(false);
        await EnsureBuyerOwnsOrderAsync(tenantId, order.Id, order.CustomerId, telegramUserId, cancellationToken)
            .ConfigureAwait(false);

        if (!IsPaid(order.PaymentStatus))
        {
            throw new DomainException(
                "digital_delivery_not_paid",
                "Digital delivery is only available once the payment is confirmed.");
        }

        var deliveries = await _db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .Where(d => d.TenantId == tenantId && d.OrderId == orderId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // ADR-0020 D3 keeps «this order is not a digital order at all» apart from «it is digital but nothing is
        // delivered yet»: 404 `digital_delivery_not_found` vs 409 `digital_delivery_not_retryable`. Before this split
        // both fell into the 409, and the buyer was told to retry something that can never exist.
        if (deliveries.Count == 0)
        {
            throw new NotFoundException(
                "digital_delivery_not_found",
                $"Order '{orderId}' has no digital delivery.");
        }

        var delivered = deliveries.Where(d => d.Status == DigitalDeliveryStatus.Delivered).ToList();
        if (delivered.Count == 0)
        {
            throw new DomainException(
                "digital_delivery_not_retryable",
                $"Order '{orderId}' has nothing delivered to resend yet.");
        }

        _resendLimiter.Record(tenantId, orderId, telegramUserId);

        var now = _clock.UtcNow;
        foreach (var row in delivered)
        {
            row.AttemptCount++;
            row.LastAttemptAtUtc = now;
            row.UpdatedAt = now;
        }

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        int sent;
        try
        {
            sent = await _notifier
                .SendAsync(tenantId, delivered.Select(d => d.Id).ToArray(), cancellationToken)
                .ConfigureAwait(false);
        }
        catch (TelegramRateLimitException rateLimited)
        {
            // Telegram itself asked us to wait: expose the same code and the remaining seconds so the buyer's UI can
            // say «چند دقیقه بعد» instead of a generic failure.
            throw new DomainException(
                "digital_resend_rate_limited",
                "Telegram is throttling this chat; try again later.",
                new Dictionary<string, object?> { ["retryAfterSeconds"] = rateLimited.RetryAfterSeconds });
        }
        catch (DomainException exception) when (exception.Code is "channel_permission_denied" or "channel_invalid")
        {
            // Bot API 403 on a DM: the customer blocked the bot, deleted the chat, or the stored chat id is unusable.
            // Retrying is pointless and a 500 would hide the one thing the buyer can actually fix.
            throw new DomainException(
                "robot_blocked",
                "Telegram refuses to deliver messages to this chat; the customer must unblock the bot first.");
        }
        catch (DomainException exception) when (exception.Code is "channel_send_failed" or "channel_partial_send_failed")
        {
            throw new DomainException(
                "telegram_unavailable",
                "Telegram did not accept the message; try again in a moment.");
        }

        LogResent(orderId, sent);
        return new ResendDigitalDeliveryResult(sent > 0);
    }

    /// <summary>Mints a two-minute download token for one delivered file (endpoint 19).</summary>
    public async Task<DigitalDownloadTokenDto> MintDownloadTokenAsync(
        Guid orderId,
        Guid deliveryId,
        long telegramUserId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var order = await LoadOrderAsync(tenantId, orderId, cancellationToken).ConfigureAwait(false);
        await EnsureBuyerOwnsOrderAsync(tenantId, order.Id, order.CustomerId, telegramUserId, cancellationToken)
            .ConfigureAwait(false);

        var delivery = await _db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(
                d => d.Id == deliveryId && d.TenantId == tenantId && d.OrderId == orderId,
                cancellationToken)
            .ConfigureAwait(false);

        if (delivery is null
            || delivery.Status != DigitalDeliveryStatus.Delivered
            || string.IsNullOrWhiteSpace(delivery.FileStoragePath)
            || string.IsNullOrWhiteSpace(delivery.FileName))
        {
            throw new DomainException(
                "digital_delivery_disabled",
                "This order item has no downloadable file.");
        }

        var sizeBytes = await ReadFileSizeAsync(tenantId, delivery, cancellationToken).ConfigureAwait(false);

        var expiresAt = _clock.UtcNow.Add(TokenLifetime);
        var contentType = DigitalAssetValidator.GetContentType(delivery.FileName);
        var token = _tokens.Mint(
            new StoredDigitalDownload(
                tenantId,
                orderId,
                delivery.Id,
                delivery.FileName,
                contentType,
                delivery.FileStoragePath,
                expiresAt));

        return new DigitalDownloadTokenDto(token, delivery.FileName, contentType, sizeBytes, expiresAt);
    }

    /// <summary>Resolves a download token to a stream, re-verifying the row and the tenant (endpoint 20).</summary>
    public async Task<DigitalDownloadContent> OpenDownloadAsync(string? token, CancellationToken cancellationToken = default)
    {
        var stored = _tokens.Find(token)
            ?? throw new NotFoundException("digital_download_not_found", "This download link is not valid any more.");

        var stillDelivered = await _db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AnyAsync(
                d => d.Id == stored.DeliveryId
                     && d.TenantId == stored.TenantId
                     && d.OrderId == stored.OrderId
                     && d.Status == DigitalDeliveryStatus.Delivered,
                cancellationToken)
            .ConfigureAwait(false);

        if (!stillDelivered)
        {
            throw new NotFoundException("digital_download_not_found", "This download link is not valid any more.");
        }

        var stream = await _storage
            .OpenReadAsync(stored.TenantId, stored.StoragePath, cancellationToken)
            .ConfigureAwait(false);

        if (stream is null)
        {
            throw new NotFoundException("digital_download_not_found", "This download link is not valid any more.");
        }

        var sizeBytes = stream.CanSeek ? stream.Length : 0;
        return new DigitalDownloadContent(stream, stored.FileName, stored.ContentType, sizeBytes);
    }

    /// <summary>
    /// The paid path's entry point (v0.6.0 §3.3): a single non-retrying pass, silent when the order is not paid yet so a
    /// review endpoint can call it without having to re-check the gate itself.
    /// </summary>
    public Task<DigitalDeliveryPassResult> DeliverPaidOrderAsync(
        Guid tenantId,
        Guid orderId,
        CancellationToken cancellationToken = default) =>
        EnsureDeliveredAsync(tenantId, orderId, allowRetry: false, throwOnUnpaid: false, cancellationToken);

    /// <summary>
    /// One delivery pass over an order. Idempotent: an item that is already <c>Delivered</c> is skipped, and
    /// <c>OutOfStock</c>/<c>Failed</c> rows are only retried when <paramref name="allowRetry"/> is set.
    /// </summary>
    public async Task<DigitalDeliveryPassResult> EnsureDeliveredAsync(
        Guid tenantId,
        Guid orderId,
        bool allowRetry,
        bool throwOnUnpaid,
        CancellationToken cancellationToken = default)
    {
        var order = await LoadOrderAsync(tenantId, orderId, cancellationToken).ConfigureAwait(false);

        if (!IsPaid(order.PaymentStatus))
        {
            if (throwOnUnpaid)
            {
                throw new DomainException(
                    "digital_delivery_not_paid",
                    "Digital delivery is only available once the payment is confirmed.");
            }

            LogSkippedUnpaid(orderId);
            return new DigitalDeliveryPassResult(0, 0, 0);
        }

        var items = await _db.OrderItems
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(i => i.TenantId == tenantId && i.OrderId == orderId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (items.Count == 0)
        {
            return new DigitalDeliveryPassResult(0, 0, 0);
        }

        var productIds = items.Select(i => i.ProductId).Distinct().ToArray();
        var configs = await _db.ProductDigitalConfigs
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(c => c.TenantId == tenantId && productIds.Contains(c.ProductId) && c.Enabled)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // v0.9.0 Axis 1 §1.3: configs are keyed by (ProductId, VariantId) with zero fallback — a variant line
        // reads only its own variant-scoped config, a simple-product line reads only the VariantId IS NULL row.
        var configsByScope = configs
            .GroupBy(c => (c.ProductId, c.VariantId))
            .ToDictionary(g => g.Key, g => g.First());

        if (configsByScope.Count == 0)
        {
            return new DigitalDeliveryPassResult(0, 0, 0);
        }

        var existing = await _db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .Where(d => d.TenantId == tenantId && d.OrderId == orderId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var tenant = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new TenantContact(t.Name, t.Slug, t.DefaultLanguage))
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? new TenantContact("Shop", string.Empty, "fa");

        var delivered = 0;
        var outOfStock = 0;
        var skipped = 0;

        foreach (var item in items)
        {
            if (!configsByScope.TryGetValue((item.ProductId, item.VariantId), out var config)
                || config.DeliveryType == DigitalDeliveryType.None)
            {
                continue;
            }

            var row = existing.FirstOrDefault(d => d.OrderItemId == item.Id);

            if (row is not null && row.Status == DigitalDeliveryStatus.Delivered)
            {
                skipped++;
                continue;
            }

            if (row is not null && !allowRetry)
            {
                skipped++;
                continue;
            }

            if (item.Quantity <= 0)
            {
                skipped++;
                continue;
            }

            switch (config.DeliveryType)
            {
                case DigitalDeliveryType.CodePool:
                    {
                        var claimed = await ClaimCodesAsync(tenantId, order, item, config, row, tenant, cancellationToken)
                            .ConfigureAwait(false);

                        if (claimed is not null)
                        {
                            delivered++;
                            break;
                        }

                        await RecordOutOfStockAsync(tenantId, order, item, row, tenant, cancellationToken)
                            .ConfigureAwait(false);
                        outOfStock++;
                        break;
                    }

                case DigitalDeliveryType.StaticContent:
                    {
                        await RecordStaticDeliveryAsync(tenantId, order, item, config, row, tenant, cancellationToken)
                            .ConfigureAwait(false);
                        delivered++;
                        break;
                    }

                case DigitalDeliveryType.FileAsset:
                    {
                        if (string.IsNullOrWhiteSpace(config.FileStoragePath) || string.IsNullOrWhiteSpace(config.FileName))
                        {
                            await RecordFailedAsync(tenantId, order, item, config, row, "file_missing", cancellationToken)
                                .ConfigureAwait(false);
                            outOfStock++;
                            break;
                        }

                        await RecordFileDeliveryAsync(tenantId, order, item, config, row, tenant, cancellationToken)
                            .ConfigureAwait(false);
                        delivered++;
                        break;
                    }

                default:
                    skipped++;
                    break;
            }
        }

        if (delivered > 0 || outOfStock > 0)
        {
            LogPass(orderId, delivered, outOfStock, skipped);
        }

        return new DigitalDeliveryPassResult(delivered, outOfStock, skipped);
    }

    /// <summary>
    /// The all-or-nothing claim (§3.2). Returns the created row, or <c>null</c> when the pool cannot satisfy the whole
    /// quantity — in which case the transaction is rolled back and not a single code stays reserved.
    /// </summary>
    private async Task<OrderDigitalDelivery?> ClaimCodesAsync(
        Guid tenantId,
        OrderRow order,
        OrderItem item,
        ProductDigitalConfig config,
        OrderDigitalDelivery? row,
        TenantContact tenant,
        CancellationToken cancellationToken)
    {
        var quantity = item.Quantity;
        var now = _clock.UtcNow;

        // Inventory is reserved in the order-placement transaction (source OrderPlaced): that write already changes
        // the exact Product/Variant stock, records StockMovement with VariantId, and runs the lifecycle/channel sync.
        // Do not decrement again here: this post-payment claim only converts that reservation into delivered code rows.
        // A failed/short claim rolls its code locks back, while delivered codes remain claimed on later order cancel;
        // cancellation restores the reservation through the ordinary stock lifecycle rather than recycling a code.
        var transaction = await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            // Exact claim query from §3.2: order by creation, lock the rows, skip whatever another transaction holds.
            // Strict isolation: VariantId != null draws only codes matching the same VariantId — falling back to the
            // VariantId IS NULL pool is forbidden (§1 Axis 1, §3).
            // Two separate FormattableString queries so EF Core parameterises every value correctly.
            // VariantId IS NULL vs VariantId = <guid> are two distinct query shapes.
            FormattableString claimSql;
            if (item.VariantId is not null)
            {
                claimSql = $"""
                    SELECT c."Id"
                    FROM "ProductDigitalCodes" AS c
                    WHERE c."TenantId" = {tenantId}
                      AND c."ProductId" = {item.ProductId}
                      AND c."VariantId" = {item.VariantId.Value}
                      AND c."IsClaimed" = FALSE
                    ORDER BY c."CreatedAtUtc", c."Id"
                    FOR UPDATE SKIP LOCKED
                    LIMIT {quantity}
                    """;
            }
            else
            {
                claimSql = $"""
                    SELECT c."Id"
                    FROM "ProductDigitalCodes" AS c
                    WHERE c."TenantId" = {tenantId}
                      AND c."ProductId" = {item.ProductId}
                      AND c."VariantId" IS NULL
                      AND c."IsClaimed" = FALSE
                    ORDER BY c."CreatedAtUtc", c."Id"
                    FOR UPDATE SKIP LOCKED
                    LIMIT {quantity}
                    """;
            }
            var ids = await _db.Database
                .SqlQuery<Guid>(claimSql)
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            if (ids.Count < quantity)
            {
                // All-or-nothing: the locks are released and the buyer keeps waiting for a restock.
                await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
                return null;
            }

            var codes = await _db.ProductDigitalCodes
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(c => c.TenantId == tenantId && ids.Contains(c.Id))
                .OrderBy(c => c.CreatedAtUtc)
                .ThenBy(c => c.Id)
                .Select(c => c.CodeValue)
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            await _db.ProductDigitalCodes
                .IgnoreQueryFilters()
                .Where(c => c.TenantId == tenantId && ids.Contains(c.Id))
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(c => c.IsClaimed, true)
                        .SetProperty(c => c.ClaimedOrderId, order.Id)
                        .SetProperty(c => c.ClaimedOrderItemId, item.Id)
                        .SetProperty(c => c.ClaimedAtUtc, now)
                        .SetProperty(c => c.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);

            var delivery = UpsertDeliveryRow(row, order, item, config, now);
            delivery.Status = DigitalDeliveryStatus.Delivered;
            delivery.DeliveredItemsJson = JsonSerializer.Serialize(
                codes.Select((value, index) => new DeliveredItem(index + 1, value)).ToArray(),
                Json);
            delivery.DeliveryNoteSnapshot = config.DeliveryNote;
            delivery.FileStoragePath = null;
            delivery.FileName = null;
            delivery.FailureReason = null;
            delivery.AttemptCount++;
            delivery.LastAttemptAtUtc = now;
            delivery.DeliveredAtUtc = now;

            AddReadyNotification(tenantId, order, tenant, delivery, now);

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);

            return delivery;
        }
        catch
        {
            await SafeRollbackAsync(transaction, cancellationToken).ConfigureAwait(false);
            throw;
        }
        finally
        {
            await transaction.DisposeAsync().ConfigureAwait(false);
        }
    }

    private async Task RecordStaticDeliveryAsync(
        Guid tenantId,
        OrderRow order,
        OrderItem item,
        ProductDigitalConfig config,
        OrderDigitalDelivery? row,
        TenantContact tenant,
        CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        var delivery = UpsertDeliveryRow(row, order, item, config, now);
        delivery.Status = DigitalDeliveryStatus.Delivered;
        delivery.DeliveredItemsJson = JsonSerializer.Serialize(
            new[] { new DeliveredItem(1, config.StaticContentText ?? string.Empty) },
            Json);
        delivery.DeliveryNoteSnapshot = config.DeliveryNote;
        delivery.AttemptCount++;
        delivery.LastAttemptAtUtc = now;
        delivery.DeliveredAtUtc = now;
        delivery.FailureReason = null;

        AddReadyNotification(tenantId, order, tenant, delivery, now);

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task RecordFileDeliveryAsync(
        Guid tenantId,
        OrderRow order,
        OrderItem item,
        ProductDigitalConfig config,
        OrderDigitalDelivery? row,
        TenantContact tenant,
        CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        var delivery = UpsertDeliveryRow(row, order, item, config, now);
        delivery.Status = DigitalDeliveryStatus.Delivered;
        delivery.DeliveredItemsJson = "[]";
        delivery.DeliveryNoteSnapshot = config.DeliveryNote;
        delivery.FileStoragePath = config.FileStoragePath;
        delivery.FileName = config.FileName;
        delivery.AttemptCount++;
        delivery.LastAttemptAtUtc = now;
        delivery.DeliveredAtUtc = now;
        delivery.FailureReason = null;

        AddReadyNotification(tenantId, order, tenant, delivery, now);

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task RecordFailedAsync(
        Guid tenantId,
        OrderRow order,
        OrderItem item,
        ProductDigitalConfig config,
        OrderDigitalDelivery? row,
        string reason,
        CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        var delivery = UpsertDeliveryRow(row, order, item, config, now);
        delivery.Status = DigitalDeliveryStatus.Failed;
        delivery.DeliveredItemsJson = "[]";
        delivery.AttemptCount++;
        delivery.LastAttemptAtUtc = now;
        delivery.FailureReason = reason;

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        LogDeliveryFailed(order.Id, item.Id, reason);
    }

    /// <summary>
    /// Writes the <c>OutOfStock</c> row and the seller notice in their own committed transaction (§3.3): the failed claim
    /// above was rolled back, so this row must survive it.
    /// </summary>
    private async Task RecordOutOfStockAsync(
        Guid tenantId,
        OrderRow order,
        OrderItem item,
        OrderDigitalDelivery? row,
        TenantContact tenant,
        CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;

        var freeCodesQuery = _db.ProductDigitalCodes
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(c => c.TenantId == tenantId && c.ProductId == item.ProductId && !c.IsClaimed);
        freeCodesQuery = item.VariantId is { } variantId
            ? freeCodesQuery.Where(c => c.VariantId == variantId)
            : freeCodesQuery.Where(c => c.VariantId == null);
        var freeCodeCount = await freeCodesQuery
            .CountAsync(cancellationToken)
            .ConfigureAwait(false);

        var delivery = row ?? new OrderDigitalDelivery
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            OrderId = order.Id,
            OrderItemId = item.Id,
            ProductId = item.ProductId,
            VariantId = item.VariantId,
            DeliveryType = DigitalDeliveryType.CodePool,
            CreatedAt = now,
        };

        if (row is null)
        {
            _db.OrderDigitalDeliveries.Add(delivery);
        }

        delivery.Status = DigitalDeliveryStatus.OutOfStock;
        delivery.DeliveredItemsJson = "[]";
        delivery.AttemptCount++;
        delivery.LastAttemptAtUtc = now;
        delivery.FailureReason = "insufficient_codes";
        delivery.UpdatedAt = now;

        var merchantTelegramIds = await _db.TenantMembers
            .AsNoTracking()
            .Where(m => m.TenantId == tenantId && m.Role == MemberRole.MerchantOwner)
            .Join(_db.Users.AsNoTracking(), m => m.UserId, u => u.Id, (_, u) => u.TelegramUserId)
            .Distinct()
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = DigitalOutboxEvents.OutOfStock,
            Payload = JsonSerializer.Serialize(
                new DigitalDeliveryOutOfStockOutboxPayload(
                    tenantId,
                    order.Id,
                    order.OrderNumber,
                    item.ProductId,
                    item.ProductNameSnapshot,
                    item.Quantity,
                    freeCodeCount,
                    tenant.Name,
                    tenant.Slug,
                    tenant.Language,
                    merchantTelegramIds,
                    now),
                Json),
            OccurredAt = now,
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        LogOutOfStock(order.Id, item.ProductId, freeCodeCount);
    }

    private OrderDigitalDelivery UpsertDeliveryRow(
        OrderDigitalDelivery? row,
        OrderRow order,
        OrderItem item,
        ProductDigitalConfig config,
        DateTimeOffset now)
    {
        if (row is not null)
        {
            row.UpdatedAt = now;
            return row;
        }

        var delivery = new OrderDigitalDelivery
        {
            Id = Guid.NewGuid(),
            TenantId = order.TenantId,
            OrderId = order.Id,
            OrderItemId = item.Id,
            ProductId = item.ProductId,
            VariantId = item.VariantId,
            DeliveryType = config.DeliveryType,
            CreatedAt = now,
            UpdatedAt = now,
        };

        _db.OrderDigitalDeliveries.Add(delivery);
        return delivery;
    }

    /// <summary>Stages the buyer DM inside the caller's transaction, before its <c>SaveChangesAsync</c>.</summary>
    private void AddReadyNotification(
        Guid tenantId,
        OrderRow order,
        TenantContact tenant,
        OrderDigitalDelivery delivery,
        DateTimeOffset now)
    {
        if (order.CustomerTelegramUserId <= 0)
        {
            // Nobody to DM; the codes are still visible on the order itself.
            return;
        }

        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = DigitalOutboxEvents.Ready,
            Payload = JsonSerializer.Serialize(
                new DigitalDeliveryReadyOutboxPayload(
                    tenantId,
                    order.Id,
                    order.OrderNumber,
                    order.CustomerTelegramUserId,
                    tenant.Name,
                    tenant.Slug,
                    tenant.Language,
                    [delivery.Id],
                    now),
                Json),
            OccurredAt = now,
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });
    }

    private async Task<IReadOnlyList<BuyerDigitalDeliveryDto>> LoadBuyerDtosAsync(
        Guid tenantId,
        Guid orderId,
        CancellationToken cancellationToken)
    {
        var rows = await _db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(d => d.TenantId == tenantId && d.OrderId == orderId && d.Status == DigitalDeliveryStatus.Delivered)
            .OrderBy(d => d.CreatedAt)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (rows.Count == 0)
        {
            return [];
        }

        var itemIds = rows.Select(d => d.OrderItemId).Distinct().ToArray();
        var names = await _db.OrderItems
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(i => i.TenantId == tenantId && itemIds.Contains(i.Id))
            .Select(i => new { i.Id, i.ProductNameSnapshot })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var dtos = new List<BuyerDigitalDeliveryDto>(rows.Count);
        foreach (var row in rows)
        {
            var productName = names.FirstOrDefault(n => n.Id == row.OrderItemId)?.ProductNameSnapshot ?? string.Empty;
            var items = DigitalDeliveryNotifier.ParseItems(row.DeliveredItemsJson)
                .Select(i => new BuyerDigitalDeliveryItemDto(i.Index, i.Value))
                .ToArray();

            var file = string.IsNullOrWhiteSpace(row.FileName)
                ? null
                : new BuyerDigitalDeliveryFileDto(
                    row.FileName,
                    await ReadFileSizeAsync(tenantId, row, cancellationToken).ConfigureAwait(false),
                    !string.IsNullOrWhiteSpace(row.FileStoragePath));

            dtos.Add(
                new BuyerDigitalDeliveryDto(
                    row.Id,
                    row.ProductId,
                    productName,
                    row.DeliveryType.ToString(),
                    row.Status.ToString(),
                    items,
                    row.DeliveryNoteSnapshot,
                    file));
        }

        return dtos;
    }

    private async Task<long> ReadFileSizeAsync(Guid tenantId, OrderDigitalDelivery row, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(row.FileStoragePath))
        {
            return 0;
        }

        var stream = await _storage.OpenReadAsync(tenantId, row.FileStoragePath, cancellationToken).ConfigureAwait(false);
        if (stream is null)
        {
            return 0;
        }

        await using (stream.ConfigureAwait(false))
        {
            return stream.CanSeek ? stream.Length : 0;
        }
    }

    private async Task<OrderRow> LoadOrderAsync(Guid tenantId, Guid orderId, CancellationToken cancellationToken)
    {
        var order = await _db.Orders
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.Id == orderId)
            .Select(o => new OrderRow(o.Id, o.TenantId, o.OrderNumber, o.CustomerId, o.PaymentStatus))
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("order_not_found", $"Order '{orderId}' was not found.");

        var telegramUserId = await _db.Customers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(c => c.TenantId == tenantId && c.Id == order.CustomerId)
            .Select(c => c.TelegramUserId)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        return order with { CustomerTelegramUserId = telegramUserId };
    }

    private async Task EnsureBuyerOwnsOrderAsync(
        Guid tenantId,
        Guid orderId,
        Guid customerId,
        long telegramUserId,
        CancellationToken cancellationToken)
    {
        var ownerTelegramUserId = await _db.Customers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(c => c.TenantId == tenantId && c.Id == customerId)
            .Select(c => c.TelegramUserId)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        // 404, never 403: a foreign order id must be indistinguishable from a non-existent one (§5.2).
        if (ownerTelegramUserId != telegramUserId)
        {
            throw new NotFoundException("order_not_found", $"Order '{orderId}' was not found.");
        }
    }

    private static bool IsPaid(PaymentStatus status) =>
        status is PaymentStatus.Verified or PaymentStatus.NotRequired;

    private static async Task SafeRollbackAsync(
        Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction transaction,
        CancellationToken cancellationToken)
    {
        try
        {
            await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (InvalidOperationException)
        {
            // The transaction already completed (or never started); the original exception is the interesting one.
        }
    }

    private sealed record OrderRow(
        Guid Id,
        Guid TenantId,
        int OrderNumber,
        Guid CustomerId,
        PaymentStatus PaymentStatus)
    {
        public long CustomerTelegramUserId { get; init; }
    }

    private sealed record TenantContact(string Name, string Slug, string Language);

    [LoggerMessage(EventId = 5100, Level = LogLevel.Information, Message = "Digital delivery pass on order {OrderId}: {Delivered} delivered, {OutOfStock} out of stock, {Skipped} skipped.")]
    private partial void LogPass(Guid orderId, int delivered, int outOfStock, int skipped);

    [LoggerMessage(EventId = 5101, Level = LogLevel.Warning, Message = "Digital claim on order {OrderId} for product {ProductId} found no free codes ({FreeCodeCount} free).")]
    private partial void LogOutOfStock(Guid orderId, Guid productId, int freeCodeCount);

    [LoggerMessage(EventId = 5102, Level = LogLevel.Information, Message = "Digital delivery for order {OrderId} skipped: payment not confirmed.")]
    private partial void LogSkippedUnpaid(Guid orderId);

    [LoggerMessage(EventId = 5103, Level = LogLevel.Warning, Message = "Digital delivery for order {OrderId}, item {OrderItemId} failed: {Reason}.")]
    private partial void LogDeliveryFailed(Guid orderId, Guid orderItemId, string reason);

    [LoggerMessage(EventId = 5104, Level = LogLevel.Information, Message = "Resent digital delivery for order {OrderId} ({SentCount} message(s)).")]
    private partial void LogResent(Guid orderId, int sentCount);
}
