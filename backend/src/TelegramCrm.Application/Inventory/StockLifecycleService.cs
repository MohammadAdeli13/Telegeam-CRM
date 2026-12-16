using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Inventory;

/// <summary>
/// v0.6.0 §4 stock transition rules: the back-in-stock trigger (AC-13) and the seller low-stock / out-of-stock
/// state machine (AC-14).
/// </summary>
/// <remarks>
/// <para>
/// Called inside the caller's transaction right before its <c>SaveChangesAsync</c>. It both stages the outbox
/// rows and — for the seller machine — writes <see cref="Product.LowStockAlertState"/>, so the state and the
/// message queue in the same commit. Nothing here performs its own <c>SaveChanges</c>: the caller owns the unit
/// of work.
/// </para>
/// <para>
/// The state machine is monotonic per downward cycle: <c>None → LowNotified → OutOfStockNotified</c>, and only a
/// top-up above the tenant threshold returns it to <c>None</c>. That is what makes a 5 → 4 → 3 → 2 slide produce
/// one low-stock message instead of four, and a repeat of the same edit produce none.
/// </para>
/// </remarks>
public sealed partial class StockLifecycleService : IStockLifecycleService
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly ILogger<StockLifecycleService> _logger;

    public StockLifecycleService(
        IAppDbContext db,
        IClock clock,
        ILogger<StockLifecycleService> logger)
    {
        _db = db;
        _clock = clock;
        _logger = logger;
    }

    public async Task TrackChangeAsync(
        Guid productId,
        int previousStock,
        int newStock,
        StockMovementSource? movementSource,
        CancellationToken cancellationToken,
        Guid? variantId = null)
    {
        // Idempotent by construction: a write that did not move the number cannot be a transition, which is what
        // makes a repeated merchant edit (or a replayed ledger entry) message-free.
        if (previousStock == newStock)
        {
            return;
        }

        var product = await _db.Products
            .FirstOrDefaultAsync(p => p.Id == productId, cancellationToken)
            .ConfigureAwait(false);

        // Gone, or outside the caller's tenant scope: the tenant query filter already answered «not mine».
        if (product is null)
        {
            return;
        }

        var tenant = await _db.Tenants
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Id == product.TenantId, cancellationToken)
            .ConfigureAwait(false);
        if (tenant is null)
        {
            return;
        }

        var now = _clock.UtcNow;

        // v0.7.0 §2.2 dual-level evaluation: a variant write brackets the variant row, never the product row.
        if (variantId is { } scopedVariantId)
        {
            await TrackVariantChangeAsync(
                    product, tenant, scopedVariantId, previousStock, newStock, movementSource, now, cancellationToken)
                .ConfigureAwait(false);
            return;
        }

        if (previousStock <= 0 && newStock > 0 && product.IsActive)
        {
            await NotifyBackInStockWaitersAsync(product, tenant, now, cancellationToken).ConfigureAwait(false);

            // Contract §7.2 row 1: a restock re-arms the machine, whatever the new level is relative to the
            // threshold — a waiter was already told «موجود شد», so a stale OutOfStockNotified must not suppress
            // the next out-of-stock message.
            product.LowStockAlertState = ProductLowStockAlertState.None;
        }

        await ApplyLowStockStateMachineAsync(product, tenant, previousStock, newStock, now, cancellationToken)
            .ConfigureAwait(false);

        LogTracked(_logger, product.Id, previousStock, newStock, movementSource, product.LowStockAlertState);
    }

    /// <summary>
    /// v0.7.0 §2.2: a variant-level write runs both machines — the variant's own monotonic low-stock machine and
    /// the product machine over the re-derived aggregate (sum of active variant stocks after the write, minus the
    /// variant delta to get the aggregate before it). The aggregate merchant notification is suppressed when the
    /// variant-level machine already notified in this same transition. Back-in-stock waiters are scoped:
    /// variant rows notify only on the variant's own 0 → &gt;0, product rows only on the aggregate 0 → &gt;0.
    /// </summary>
    private async Task TrackVariantChangeAsync(
        Product product,
        Tenant tenant,
        Guid variantId,
        int previousStock,
        int newStock,
        StockMovementSource? movementSource,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var variant = await _db.ProductVariants
            .FirstOrDefaultAsync(v => v.Id == variantId && v.ProductId == product.Id, cancellationToken)
            .ConfigureAwait(false);
        if (variant is null)
        {
            return;
        }

        var aggregateAfter = await _db.ProductVariants
            .AsNoTracking()
            .Where(v => v.ProductId == product.Id && v.IsActive)
            .SumAsync(v => (int?)v.Stock, cancellationToken)
            .ConfigureAwait(false) ?? 0;
        var aggregateBefore = aggregateAfter - (newStock - previousStock);

        if (previousStock <= 0 && newStock > 0 && product.IsActive && variant.IsActive)
        {
            await NotifyBackInStockWaitersAsync(product, tenant, now, cancellationToken, variantId, filterByVariant: true)
                .ConfigureAwait(false);
            variant.LowStockAlertState = ProductLowStockAlertState.None;
        }

        var variantNotified = await ApplyVariantLowStockStateMachineAsync(
                product, variant, tenant, previousStock, newStock, now, cancellationToken)
            .ConfigureAwait(false);

        if (aggregateBefore <= 0 && aggregateAfter > 0 && product.IsActive)
        {
            await NotifyBackInStockWaitersAsync(product, tenant, now, cancellationToken, variantId: null, filterByVariant: true)
                .ConfigureAwait(false);
            product.LowStockAlertState = ProductLowStockAlertState.None;
        }

        await ApplyLowStockStateMachineAsync(
                product, tenant, aggregateBefore, aggregateAfter, now, cancellationToken, suppressNotifications: variantNotified)
            .ConfigureAwait(false);

        LogTracked(_logger, product.Id, previousStock, newStock, movementSource, product.LowStockAlertState);
    }

    /// <summary>The variant-level twin of <see cref="ApplyLowStockStateMachineAsync"/> over the variant's own
    /// monotonic state; returns whether a merchant alert was queued this transition.</summary>
    private async Task<bool> ApplyVariantLowStockStateMachineAsync(
        Product product,
        ProductVariant variant,
        Tenant tenant,
        int previousStock,
        int newStock,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var threshold = tenant.LowStockThreshold;
        if (threshold <= 0)
        {
            return false;
        }

        if (newStock > threshold)
        {
            variant.LowStockAlertState = ProductLowStockAlertState.None;
            return false;
        }

        var notified = false;
        var crossedLow = previousStock > threshold && newStock >= 1 && newStock <= threshold;
        if (crossedLow && variant.LowStockAlertState == ProductLowStockAlertState.None)
        {
            await NotifyMerchantsAsync(product, tenant, newStock, threshold, isOutOfStock: false, now, cancellationToken, variant.Label)
                .ConfigureAwait(false);
            variant.LowStockAlertState = ProductLowStockAlertState.LowNotified;
            notified = true;
        }

        var ranOut = newStock == 0 && variant.LowStockAlertState != ProductLowStockAlertState.OutOfStockNotified;
        if (ranOut)
        {
            await NotifyMerchantsAsync(product, tenant, newStock, threshold, isOutOfStock: true, now, cancellationToken, variant.Label)
                .ConfigureAwait(false);
            variant.LowStockAlertState = ProductLowStockAlertState.OutOfStockNotified;
            notified = true;
        }

        return notified;
    }

    /// <summary>
    /// 0 → &gt;0 with an active product: every still-waiting customer gets exactly one message and is marked
    /// notified in the same transaction, which is what «exactly once per subscriber» (AC-13) rests on.
    /// </summary>
    private async Task NotifyBackInStockWaitersAsync(
        Product product,
        Tenant tenant,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        Guid? variantId = null,
        bool filterByVariant = false)
    {
        var waiterQuery = _db.BackInStockSubscriptions
            .Where(s => s.ProductId == product.Id && s.NotifiedAtUtc == null);
        if (filterByVariant)
        {
            // v0.7.0 §2.2 scoping: variant rows (VariantId == variantId) fire only on the variant's own
            // restock; product rows (VariantId == null) only on the aggregate restock.
            waiterQuery = waiterQuery.Where(s => s.VariantId == variantId);
        }

        var waiters = await waiterQuery
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (waiters.Count == 0)
        {
            return;
        }

        // The buyer's name comes from the shop's customer record, the same source the order reminders use, so a
        // «موجود شد» DM reads «سلام سارا عزیز» instead of addressing the customer by nothing at all. One query for
        // the whole waiting list: a per-waiter lookup would be an N+1 inside the merchant's stock transaction.
        var chatIds = waiters
            .Select(waiter => waiter.TelegramUserId)
            .Where(chatId => chatId > 0)
            .Distinct()
            .ToList();

        var displayNamesByChatId = chatIds.Count == 0
            ? new Dictionary<long, string?>()
            : (await _db.Customers
                .AsNoTracking()
                .Where(customer => customer.TenantId == product.TenantId
                    && chatIds.Contains(customer.TelegramUserId))
                .Select(customer => new { customer.TelegramUserId, customer.DisplayName })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false))
                .GroupBy(row => row.TelegramUserId)
                .ToDictionary(
                    group => group.Key,
                    group => group.Select(row => row.DisplayName).FirstOrDefault(name => !string.IsNullOrWhiteSpace(name)));

        // v0.7.0 §2.8: a variant-scoped notification names the variant beside the product; a product-level
        // one stays exactly the pre-variant payload (VariantLabel omitted when null).
        string? variantLabel = null;
        if (filterByVariant && variantId is { } waitedVariantId)
        {
            variantLabel = await _db.ProductVariants
                .AsNoTracking()
                .Where(v => v.Id == waitedVariantId)
                .Select(v => v.Label)
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);
        }

        foreach (var waiter in waiters)
        {
            // The row is claimed here, in the producing transaction, so a second restock before the DM is delivered
            // cannot queue a duplicate message for the same waiter. ADR-0020 D4: the claim is *released* by the
            // outbox processor when the reminder is abandoned (`OutboxProcessor.ReleaseBackInStockWaiterAsync`), so a
            // Telegram 403 or an exhausted retry budget can never leave a customer permanently un-notified *and*
            // unable to subscribe again.
            waiter.NotifiedAtUtc = now;
            waiter.UpdatedAt = now;

            var payload = new BackInStockAvailableOutboxPayload(
                product.Id,
                product.TenantId,
                product.Name,
                tenant.Name,
                tenant.Slug,
                tenant.DefaultLanguage,
                tenant.Currency,
                product.Price,
                waiter.TelegramUserId,
                displayNamesByChatId.TryGetValue(waiter.TelegramUserId, out var displayName) ? displayName : null,
                now,
                waiter.Id,
                variantLabel);

            Enqueue(OutboxEventTypes.BackInStockAvailable, product.TenantId, payload, now);
        }

        LogBackInStockQueued(_logger, product.Id, waiters.Count, product.TenantId);
    }

    private async Task ApplyLowStockStateMachineAsync(
        Product product,
        Tenant tenant,
        int previousStock,
        int newStock,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        bool suppressNotifications = false)
    {
        var threshold = tenant.LowStockThreshold;

        // 0 disables the badge in the Mini App, so it disables the alert too — otherwise a shop that opted out
        // still receives «ناموجود شد» messages. Contract §7.2: rows 2–4 are skipped entirely, state untouched.
        if (threshold <= 0)
        {
            return;
        }

        if (newStock > threshold)
        {
            // Top-up above the threshold re-arms the machine; the next crossing may notify again.
            product.LowStockAlertState = ProductLowStockAlertState.None;
            return;
        }

        var crossedLow = previousStock > threshold && newStock >= 1 && newStock <= threshold;
        if (crossedLow && product.LowStockAlertState == ProductLowStockAlertState.None)
        {
            if (!suppressNotifications)
            {
                await NotifyMerchantsAsync(
                        product, tenant, newStock, threshold, isOutOfStock: false, now, cancellationToken)
                    .ConfigureAwait(false);
            }

            product.LowStockAlertState = ProductLowStockAlertState.LowNotified;
        }

        // Reaching zero is a second, distinct message. The stricter check (< OutOfStockNotified, and the state
        // already being anything but fresh after the low alert above) is what blocks a duplicate on 1 → 0 → 0.
        var ranOut = newStock == 0 && product.LowStockAlertState != ProductLowStockAlertState.OutOfStockNotified;
        if (ranOut)
        {
            if (!suppressNotifications)
            {
                await NotifyMerchantsAsync(
                        product, tenant, newStock, threshold, isOutOfStock: true, now, cancellationToken)
                    .ConfigureAwait(false);
            }

            product.LowStockAlertState = ProductLowStockAlertState.OutOfStockNotified;
        }
    }

    private async Task NotifyMerchantsAsync(
        Product product,
        Tenant tenant,
        int stock,
        int threshold,
        bool isOutOfStock,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        string? variantLabel = null)
    {
        var owners = await _db.TenantMembers
            .AsNoTracking()
            .Where(m => m.TenantId == product.TenantId && m.Role == MemberRole.MerchantOwner)
            .Join(_db.Users.AsNoTracking(), m => m.UserId, u => u.Id, (_, u) => u.TelegramUserId)
            .Distinct()
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (owners.Count == 0)
        {
            // Nobody to address the DM to; still advance the state so a later edit cannot spam once owners exist.
            return;
        }

        var waiters = await _db.BackInStockSubscriptions
            .AsNoTracking()
            .CountAsync(s => s.ProductId == product.Id && s.NotifiedAtUtc == null, cancellationToken)
            .ConfigureAwait(false);

        var payload = new StockAlertOutboxPayload(
            product.Id,
            product.TenantId,
            product.Name,
            tenant.Name,
            tenant.Slug,
            tenant.DefaultLanguage,
            stock,
            threshold,
            waiters,
            isOutOfStock,
            owners,
            now,
            variantLabel);

        Enqueue(
            isOutOfStock ? OutboxEventTypes.OutOfStockAlert : OutboxEventTypes.LowStockAlert,
            product.TenantId,
            payload,
            now);
    }

    private void Enqueue<T>(string type, Guid tenantId, T payload, DateTimeOffset now) =>
        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = type,
            Payload = JsonSerializer.Serialize(payload, _json),
            OccurredAt = now,
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });

    [LoggerMessage(EventId = 3302, Level = LogLevel.Debug,
        Message = "Stock of product {ProductId} moved {PreviousStock} → {NewStock} ({Source}); alert state is {State}.")]
    private static partial void LogTracked(
        ILogger logger,
        Guid productId,
        int previousStock,
        int newStock,
        StockMovementSource? source,
        ProductLowStockAlertState state);

    [LoggerMessage(EventId = 3303, Level = LogLevel.Information,
        Message = "Queued {Count} back-in-stock reminder(s) for product {ProductId} in tenant {TenantId}.")]
    private static partial void LogBackInStockQueued(ILogger logger, Guid productId, int count, Guid tenantId);
}
