using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.Infrastructure.Orders;

/// <summary>Configuration for the automatic unpaid-order expiry background worker.</summary>
public sealed class OrderLifecycleOptions
{
    public const string SectionName = "Orders";

    public bool EnableExpiryWorker { get; set; } = true;

    public int ExpiryPollingIntervalSeconds { get; set; } = 30;

    public int ExpiryBatchSize { get; set; } = 20;

    /// <summary>
    /// How many minutes before <c>PaymentExpiresAt</c> the receipt reminder is queued (W1). Clamped into
    /// <see cref="PaymentReminderWindow.MinLeadMinutes"/>..<see cref="PaymentReminderWindow.MaxLeadMinutes"/>
    /// when read, so a bad deployment value can neither spam nor never fire.
    /// </summary>
    public int PaymentReminderLeadMinutes { get; set; } = PaymentReminderWindow.DefaultLeadMinutes;
}

/// <summary>
/// Sweeps unpaid card-to-card orders whose <c>PaymentExpiresAt</c> has elapsed, cancelling
/// each order inside an isolated per-tenant scope so <c>GlobalQueryFilters</c> and
/// <c>TenantGuardInterceptor</c> remain strictly enforced while restoring product stock.
/// </summary>
public sealed partial class OrderExpiryProcessor
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IClock _clock;
    private readonly OrderLifecycleOptions _options;
    private readonly ILogger<OrderExpiryProcessor> _logger;

    public OrderExpiryProcessor(
        IServiceScopeFactory scopeFactory,
        IClock clock,
        IOptions<OrderLifecycleOptions> options,
        ILogger<OrderExpiryProcessor> logger)
    {
        _scopeFactory = scopeFactory;
        _clock = clock;
        _options = options.Value;
        _logger = logger;
    }

    public async Task<int> ProcessExpiredOrdersAsync(CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;

        List<(Guid OrderId, Guid TenantId)> due;
        using (var scanScope = _scopeFactory.CreateScope())
        {
            var db = scanScope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var rows = await db.Orders
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(o =>
                    o.Status == OrderStatus.Pending &&
                    (o.PaymentStatus == PaymentStatus.AwaitingReceipt || o.PaymentStatus == PaymentStatus.Rejected) &&
                    // v0.5.0: an order whose buyer already uploaded a receipt is in the merchant's review queue, not
                    // in an expiring one — it must never be auto-cancelled, even if a legacy deadline is still set.
                    o.ReceiptStoragePath == null &&
                    o.ReceiptSubmittedAt == null &&
                    o.PaymentExpiresAt != null &&
                    o.PaymentExpiresAt <= now)
                .OrderBy(o => o.PaymentExpiresAt)
                .Take(_options.ExpiryBatchSize)
                .Select(o => new { o.Id, o.TenantId })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            due = rows.Select(r => (r.Id, r.TenantId)).ToList();
        }

        if (due.Count == 0)
        {
            return 0;
        }

        var cancelled = 0;

        foreach (var (orderId, tenantId) in due)
        {
            using var itemScope = _scopeFactory.CreateScope();
            var tenantSetter = itemScope.ServiceProvider.GetRequiredService<ISystemTenantSetter>();
            tenantSetter.SetSystemTenant(tenantId);

            var orderService = itemScope.ServiceProvider.GetRequiredService<OrderService>();

            try
            {
                var didCancel = await orderService
                    .ExpireUnpaidOrderAsync(orderId, cancellationToken)
                    .ConfigureAwait(false);

                if (didCancel)
                {
                    cancelled++;
                    LogOrderExpired(orderId, tenantId);
                }
            }
#pragma warning disable CA1031
            catch (Exception ex)
#pragma warning restore CA1031
            {
                LogOrderExpiryFailed(ex, orderId, tenantId);
            }
        }

        return cancelled;
    }

    /// <summary>
    /// Queues at most one pre-deadline payment reminder per order (W1). It is a second, independent scan of the
    /// same tick — a separate predicate, not a widened expiry query — and it never touches order status, stock or
    /// <c>PaymentExpiresAt</c>, so the auto-cancel semantics of <see cref="ProcessExpiredOrdersAsync"/> stay
    /// byte-identical (Zero-Feature-Loss, ADR-0008 §1).
    /// </summary>
    public async Task<int> ProcessPaymentRemindersAsync(CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;
        var windowEnd = now.AddMinutes(
            PaymentReminderWindow.NormalizeLeadMinutes(_options.PaymentReminderLeadMinutes));

        List<(Guid OrderId, Guid TenantId)> due;
        using (var scanScope = _scopeFactory.CreateScope())
        {
            var db = scanScope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var rows = await db.Orders
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(o =>
                    o.Status == OrderStatus.Pending &&
                    (o.PaymentStatus == PaymentStatus.AwaitingReceipt || o.PaymentStatus == PaymentStatus.Rejected) &&
                    o.ReceiptStoragePath == null &&
                    o.ReceiptSubmittedAt == null &&
                    o.PaymentExpiresAt != null &&
                    o.PaymentExpiresAt > now &&
                    o.PaymentExpiresAt <= windowEnd &&
                    o.PaymentReminderSentAt == null)
                .OrderBy(o => o.PaymentExpiresAt)
                .Take(_options.ExpiryBatchSize)
                .Select(o => new { o.Id, o.TenantId })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            due = rows.Select(r => (r.Id, r.TenantId)).ToList();
        }

        if (due.Count == 0)
        {
            return 0;
        }

        var queued = 0;

        foreach (var (orderId, tenantId) in due)
        {
            using var itemScope = _scopeFactory.CreateScope();
            var tenantSetter = itemScope.ServiceProvider.GetRequiredService<ISystemTenantSetter>();
            tenantSetter.SetSystemTenant(tenantId);

            var db = itemScope.ServiceProvider.GetRequiredService<CrmDbContext>();

            try
            {
                if (await TryQueuePaymentReminderAsync(db, orderId, tenantId, now, windowEnd, cancellationToken)
                        .ConfigureAwait(false))
                {
                    queued++;
                    LogPaymentReminderQueued(orderId, tenantId);
                }
            }
#pragma warning disable CA1031
            catch (Exception ex)
#pragma warning restore CA1031
            {
                LogPaymentReminderFailed(ex, orderId, tenantId);
            }
        }

        return queued;
    }

    /// <summary>
    /// Claims one order and writes its outbox row in the same transaction. The guarded update is the once-only
    /// guarantee: <c>affected == 1</c> means this worker won and owns the notification; <c>0</c> means another
    /// tick, another pod or a state change (receipt submitted, cancelled, deadline moved out of the window) got
    /// there first, and nothing is enqueued.
    /// </summary>
    private static async Task<bool> TryQueuePaymentReminderAsync(
        CrmDbContext db,
        Guid orderId,
        Guid tenantId,
        DateTimeOffset now,
        DateTimeOffset windowEnd,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database
            .BeginTransactionAsync(cancellationToken)
            .ConfigureAwait(false);

        var affected = await db.Orders
            .Where(o =>
                o.Id == orderId &&
                o.TenantId == tenantId &&
                o.PaymentReminderSentAt == null &&
                o.Status == OrderStatus.Pending &&
                (o.PaymentStatus == PaymentStatus.AwaitingReceipt || o.PaymentStatus == PaymentStatus.Rejected) &&
                o.ReceiptStoragePath == null &&
                o.ReceiptSubmittedAt == null &&
                o.PaymentExpiresAt != null &&
                o.PaymentExpiresAt > now &&
                o.PaymentExpiresAt <= windowEnd)
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(o => o.PaymentReminderSentAt, (DateTimeOffset?)now),
                cancellationToken)
            .ConfigureAwait(false);

        if (affected != 1)
        {
            return false;
        }

        var order = await db.Orders
            .AsNoTracking()
            .Where(o => o.Id == orderId)
            .Select(o => new
            {
                o.OrderNumber,
                o.Currency,
                o.TotalAmount,
                o.PaymentExpiresAt,
                CustomerTelegramUserId = o.Customer != null ? o.Customer.TelegramUserId : 0,
            })
            .FirstAsync(cancellationToken)
            .ConfigureAwait(false);

        var tenant = await db.Tenants
            .AsNoTracking()
            .FirstAsync(t => t.Id == tenantId, cancellationToken)
            .ConfigureAwait(false);

        var paymentExpiresAt = order.PaymentExpiresAt
            ?? throw new InvalidOperationException(
                $"Order {orderId} lost its PaymentExpiresAt between the reminder claim and the payload read.");

        var payload = new OrderPaymentReminderOutboxPayload(
            orderId,
            order.OrderNumber,
            tenantId,
            tenant.Name,
            tenant.Slug,
            tenant.DefaultLanguage,
            order.Currency,
            order.TotalAmount,
            paymentExpiresAt,
            order.CustomerTelegramUserId,
            now);

        db.OutboxMessages.Add(new OutboxMessage
        {
            Type = OutboxEventTypes.OrderPaymentReminder,
            Payload = JsonSerializer.Serialize(payload, _json),
            OccurredAt = now,
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });

        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
        return true;
    }

    [LoggerMessage(
        EventId = 3001,
        Level = LogLevel.Information,
        Message = "Auto-cancelled expired unpaid order {OrderId} in tenant {TenantId} and restored stock.")]
    private partial void LogOrderExpired(Guid orderId, Guid tenantId);

    [LoggerMessage(
        EventId = 3002,
        Level = LogLevel.Warning,
        Message = "Failed to auto-cancel expired order {OrderId} in tenant {TenantId}.")]
    private partial void LogOrderExpiryFailed(Exception exception, Guid orderId, Guid tenantId);

    [LoggerMessage(
        EventId = 3004,
        Level = LogLevel.Information,
        Message = "Queued the pre-deadline payment reminder for order {OrderId} in tenant {TenantId}.")]
    private partial void LogPaymentReminderQueued(Guid orderId, Guid tenantId);

    [LoggerMessage(
        EventId = 3005,
        Level = LogLevel.Warning,
        Message = "Failed to queue the pre-deadline payment reminder for order {OrderId} in tenant {TenantId}.")]
    private partial void LogPaymentReminderFailed(Exception exception, Guid orderId, Guid tenantId);
}

/// <summary>Hosted background worker polling <see cref="OrderExpiryProcessor"/>.</summary>
public sealed partial class OrderExpiryWorker : BackgroundService
{
    private readonly OrderExpiryProcessor _processor;
    private readonly OrderLifecycleOptions _options;
    private readonly ILogger<OrderExpiryWorker> _logger;

    public OrderExpiryWorker(
        OrderExpiryProcessor processor,
        IOptions<OrderLifecycleOptions> options,
        ILogger<OrderExpiryWorker> logger)
    {
        _processor = processor;
        _options = options.Value;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_options.EnableExpiryWorker)
        {
            return;
        }

        var interval = TimeSpan.FromSeconds(Math.Max(5, _options.ExpiryPollingIntervalSeconds));
        using var timer = new PeriodicTimer(interval);

        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
        {
            try
            {
                await _processor.ProcessExpiredOrdersAsync(stoppingToken).ConfigureAwait(false);

                // Second, independent scan of the same tick (W1). It only queues outbox rows; it never
                // cancels, restores stock or resets a deadline, so the sweep above keeps its exact semantics.
                await _processor.ProcessPaymentRemindersAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
#pragma warning disable CA1031
            catch (Exception ex)
#pragma warning restore CA1031
            {
                LogExpiryWorkerIterationFailed(ex);
            }
        }
    }

    [LoggerMessage(EventId = 3003, Level = LogLevel.Error, Message = "Order expiry worker iteration failed.")]
    private partial void LogExpiryWorkerIterationFailed(Exception exception);
}
