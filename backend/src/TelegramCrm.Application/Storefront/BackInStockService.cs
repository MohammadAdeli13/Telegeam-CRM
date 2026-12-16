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
/// <para>
/// The subscription only records intent. Firing the notification is the job of
/// <see cref="Inventory.IStockLifecycleService"/>, which the 0 → &gt;0 stock transition calls in the same
/// transaction as the stock write, so a customer can never be told «موجود شد» for stock that failed to persist.
/// </para>
/// <para>
/// v0.7.0 §2.7: every method takes an optional variantId. <c>null</c> is the product-level wait — the pre-variant
/// behaviour, preserved byte-for-byte; a variant id keys the row to that variant under the partial unique
/// index's NULLS NOT DISTINCT semantics, which is what lets one customer wait on the product and on a
/// specific variant side by side without colliding. Re-subscribing the same key is idempotent success.
/// </para>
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

    /// <summary>Whether the caller is currently waiting for this product (or, with <paramref name="variantId"/>,
    /// for that one variant of it).</summary>
    public async Task<BackInStockStatusDto> GetStatusAsync(
        string productId,
        Guid? variantId = null,
        CancellationToken cancellationToken = default)
    {
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: false, cancellationToken)
            .ConfigureAwait(false);
        var userId = RequireUserId();

        var subscribed = await _db.BackInStockSubscriptions
            .AsNoTracking()
            .AnyAsync(
                s => s.ProductId == product.Id && s.UserId == userId && s.NotifiedAtUtc == null && s.VariantId == variantId,
                cancellationToken)
            .ConfigureAwait(false);

        return new BackInStockStatusDto(subscribed);
    }

    /// <summary>
    /// Joins the waiting list. Rejects an in-stock product with <c>product_in_stock</c> (AC-13) instead of
    /// silently registering a waiter that would never be notified; a duplicate join is a success, not a conflict.
    /// With a <paramref name="variantId"/> the wait is keyed to that variant: an unknown/foreign or inactive
    /// variant is <c>variant_not_available</c>, and the in-stock check reads that variant row. At product level
    /// a variant product's waitable stock is the active-variant aggregate (§2.7) — the base Product.Stock row
    /// is a placeholder once variants exist.
    /// </summary>
    public async Task<BackInStockStatusDto> SubscribeAsync(
        string productId,
        Guid? variantId = null,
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

        if (variantId is { } wantedVariantId)
        {
            // Resolved inside the tenant-filtered scope: a foreign variant id is masked as not-available,
            // exactly like a foreign product id. The waitable stock is the variant row's own (§2.7).
            var variant = await _db.ProductVariants
                .AsNoTracking()
                .FirstOrDefaultAsync(v => v.Id == wantedVariantId && v.ProductId == product.Id, cancellationToken)
                .ConfigureAwait(false);
            if (variant is null || !variant.IsActive)
            {
                throw new DomainException(
                    "variant_not_available",
                    "This variant is not available for a back-in-stock reminder.");
            }

            if (variant.Stock > 0)
            {
                throw new DomainException("product_in_stock", "This variant is in stock; no reminder is needed.");
            }
        }
        else
        {
            var variantQuery = _db.ProductVariants.AsNoTracking().Where(v => v.ProductId == product.Id);
            var hasVariants = await variantQuery.AnyAsync(cancellationToken).ConfigureAwait(false);
            var inStock = hasVariants
                ? await variantQuery.AnyAsync(v => v.IsActive && v.Stock > 0, cancellationToken).ConfigureAwait(false)
                : product.Stock > 0;
            if (inStock)
            {
                throw new DomainException("product_in_stock", "This product is in stock; no reminder is needed.");
            }
        }

        var pending = await _db.BackInStockSubscriptions
            .AnyAsync(
                s => s.ProductId == product.Id && s.UserId == userId && s.NotifiedAtUtc == null && s.VariantId == variantId,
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
            VariantId = variantId,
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
    /// stays as history, and cancelling twice stays a success. With a <paramref name="variantId"/> only that
    /// variant's wait is removed; without one only the product-level wait (§2.7) — the other wait survives.
    /// </summary>
    public async Task UnsubscribeAsync(
        string productId,
        Guid? variantId = null,
        CancellationToken cancellationToken = default)
    {
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: false, cancellationToken)
            .ConfigureAwait(false);
        var userId = RequireUserId();

        var pending = await _db.BackInStockSubscriptions
            .Where(s => s.ProductId == product.Id && s.UserId == userId && s.NotifiedAtUtc == null && s.VariantId == variantId)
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
