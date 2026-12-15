using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// «خبرم کن موجود شد» — lets a signed-in customer register interest in an out-of-stock product (v0.6.0 §4).
/// </summary>
/// <remarks>
/// The subscription only records intent. Firing the notification is the job of
/// <see cref="Inventory.IStockLifecycleService"/>, which the 0 → &gt;0 stock transition calls in the same
/// transaction as the stock write, so a customer can never be told «موجود شد» for stock that failed to persist.
/// </remarks>
public sealed partial class BackInStockService
{
    /// <summary>SQLSTATE PostgreSQL raises for a unique-constraint violation.</summary>
    private const string _uniqueViolationSqlState = "23505";

    private const string _pendingIndex = "UX_BackInStockSubscriptions_Tenant_Product_User_Pending";

    private readonly IAppDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly ILogger<BackInStockService> _logger;

    public BackInStockService(
        IAppDbContext db,
        ICurrentUser currentUser,
        IClock clock,
        ILogger<BackInStockService> logger)
    {
        _db = db;
        _currentUser = currentUser;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>Whether the caller is currently waiting for this product.</summary>
    public async Task<BackInStockStatusDto> GetStatusAsync(
        string productId,
        CancellationToken cancellationToken = default)
    {
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: false, cancellationToken)
            .ConfigureAwait(false);
        var userId = RequireUserId();

        var subscribed = await _db.BackInStockSubscriptions
            .AsNoTracking()
            .AnyAsync(
                s => s.ProductId == product.Id && s.UserId == userId && s.NotifiedAtUtc == null,
                cancellationToken)
            .ConfigureAwait(false);

        return new BackInStockStatusDto(subscribed);
    }

    /// <summary>
    /// Joins the waiting list. Rejects an in-stock product with <c>409 product_in_stock</c> (AC-13) instead of
    /// silently registering a waiter that would never be notified; a duplicate join is a success, not a conflict.
    /// </summary>
    public async Task<BackInStockStatusDto> SubscribeAsync(
        string productId,
        CancellationToken cancellationToken = default)
    {
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: false, cancellationToken)
            .ConfigureAwait(false);
        var userId = RequireUserId();
        var telegramUserId = RequireTelegramUserId();

        // Inactive counts as «not buyable right now» (§7.3): the reminder is equally pointless, but it is not the same
        // situation as «it is in stock», and ADR-0020 D4 keeps the two codes apart — a client that shows «موجود است»
        // for a delisted product is lying to the customer.
        if (!product.IsActive)
        {
            throw new DomainException(
                "product_not_available",
                "This product is not available for a back-in-stock reminder.");
        }

        if (product.Stock > 0)
        {
            throw new DomainException("product_in_stock", "This product is in stock; no reminder is needed.");
        }

        var pending = await _db.BackInStockSubscriptions
            .AnyAsync(
                s => s.ProductId == product.Id && s.UserId == userId && s.NotifiedAtUtc == null,
                cancellationToken)
            .ConfigureAwait(false);
        if (pending)
        {
            return new BackInStockStatusDto(true);
        }

        var now = _clock.UtcNow;
        _db.BackInStockSubscriptions.Add(new BackInStockSubscription
        {
            TenantId = product.TenantId,
            ProductId = product.Id,
            UserId = userId,
            TelegramUserId = telegramUserId,
            CreatedAtUtc = now,
            CreatedAt = now,
            UpdatedAt = now,
        });

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (IsPendingIndexViolation(exception))
        {
            // A double tap lost the race to the partial unique index; the customer is subscribed either way.
            LogDuplicateIgnored(_logger, product.Id);
            DetachSubscriptions();
        }

        return new BackInStockStatusDto(true);
    }

    /// <summary>
    /// Leaves the waiting list. Only pending rows are removed — a subscription that already produced a message
    /// stays as history, and cancelling twice stays a success.
    /// </summary>
    public async Task UnsubscribeAsync(
        string productId,
        CancellationToken cancellationToken = default)
    {
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: false, cancellationToken)
            .ConfigureAwait(false);
        var userId = RequireUserId();

        var pending = await _db.BackInStockSubscriptions
            .Where(s => s.ProductId == product.Id && s.UserId == userId && s.NotifiedAtUtc == null)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (pending.Count > 0)
        {
            _db.BackInStockSubscriptions.RemoveRange(pending);
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    private Guid RequireUserId() =>
        _currentUser.UserId is { } id && id != Guid.Empty
            ? id
            : throw new UnauthorizedAccessException("The caller carries no user identity.");

    private long RequireTelegramUserId() =>
        _currentUser.TelegramUserId is { } id && id != 0
            ? id
            : throw new UnauthorizedAccessException("The caller carries no Telegram identity.");

    private static bool IsPendingIndexViolation(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: _uniqueViolationSqlState } violation
        && violation.Message.Contains(_pendingIndex, StringComparison.Ordinal);

    private void DetachSubscriptions()
    {
        foreach (var entry in _db.ChangeTracker.Entries<BackInStockSubscription>()
                     .Where(e => e.State == EntityState.Added)
                     .ToList())
        {
            entry.State = EntityState.Detached;
        }
    }

    [LoggerMessage(EventId = 3301, Level = LogLevel.Debug,
        Message = "Ignored a concurrent duplicate back-in-stock subscription for product {ProductId}.")]
    private static partial void LogDuplicateIgnored(ILogger logger, Guid productId);
}
