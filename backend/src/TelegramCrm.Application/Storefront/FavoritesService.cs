using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Buyer wishlist (v0.6.0-contract §8.1): favourite products of the current shop plus favourite shops of the
/// signed-in customer. Every save is idempotent — the heart in the Mini App fires optimistically and may retry,
/// so «already saved» must be a success and never a 409.
/// </summary>
public sealed partial class FavoritesService
{
    /// <summary>SQLSTATE PostgreSQL raises for a unique-constraint violation.</summary>
    private const string _uniqueViolationSqlState = "23505";

    private const string _favoriteProductIndex = "UX_CustomerFavoriteProducts_Tenant_User_Product";
    private const string _favoriteShopIndex = "UX_CustomerFavoriteShops_User_Tenant";

    /// <summary>Static per-user quota from contract §6; exceeding it is <c>429 favorite_limit_reached</c>.</summary>
    private const int _favoriteProductsPerUser = 500;

    private const int _defaultPageSize = 20;
    private const int _maxPageSize = 50;

    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUser _currentUser;
    private readonly IFileStorageService _storage;
    private readonly IClock _clock;
    private readonly ILogger<FavoritesService> _logger;

    public FavoritesService(
        IAppDbContext db,
        ITenantContext tenantContext,
        ICurrentUser currentUser,
        IFileStorageService storage,
        IClock clock,
        ILogger<FavoritesService> logger)
    {
        _db = db;
        _tenantContext = tenantContext;
        _currentUser = currentUser;
        _storage = storage;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>
    /// Favourite products of the *current* shop that are still buyable: active, in a storefront-visible
    /// category, newest heart first. Cards are produced by the very same projection as the catalogue, flagged
    /// <c>isFavorite = true</c>; <see cref="StorefrontFavoriteProductsDto.ProductIds"/> is the flat array the
    /// client hydrates every heart from.
    /// </summary>
    public async Task<StorefrontFavoriteProductsDto> ListFavoriteProductsAsync(
        int page = 1,
        int pageSize = _defaultPageSize,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var userId = RequireUserId();
        var (safePage, safeSize) = NormalizePaging(page, pageSize);

        var favoriteIds = await _db.CustomerFavoriteProducts
            .AsNoTracking()
            .Where(f => f.UserId == userId)
            .OrderByDescending(f => f.CreatedAtUtc)
            .Select(f => f.ProductId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (favoriteIds.Count == 0)
        {
            return new StorefrontFavoriteProductsDto([], 0, safePage, safeSize, []);
        }

        var visibility = await StorefrontCategoryVisibility
            .LoadAsync(_db.Categories, tenantId, _logger, cancellationToken)
            .ConfigureAwait(false);
        var visibleIds = visibility.VisibleIds();

        var products = await _db.Products
            .AsNoTracking()
            .Where(p => favoriteIds.Contains(p.Id) && p.IsActive && visibleIds.Contains(p.CategoryId))
            .Include(p => p.Images)
            .Include(p => p.Variants)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // Preserve the heart order (newest first) instead of the database's arbitrary row order: a saved
        // product whose row could not be projected (deactivated, hidden category) is simply dropped.
        var byId = products.ToDictionary(p => p.Id);
        var ordered = favoriteIds
            .Where(byId.ContainsKey)
            .Select(id => byId[id])
            .ToList();

        var defaultImagePath = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.DefaultProductImageStoragePath)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);
        var defaultImageUrl = StorefrontProductSummaryMapper.ResolveDefaultImageUrl(defaultImagePath, _storage);

        var pageItems = ordered
            .Skip((safePage - 1) * safeSize)
            .Take(safeSize)
            .Select(p => StorefrontProductSummaryMapper.Map(p, defaultImageUrl, _storage, isFavorite: true))
            .ToList();

        return new StorefrontFavoriteProductsDto(
            pageItems,
            ordered.Count,
            safePage,
            safeSize,
            pageItems.Select(c => c.Id).ToList());
    }

    /// <summary>
    /// Hearts one product. Idempotent: a second POST (including the race that loses the unique index) is a
    /// success. Only an active product of this shop is accepted — everything else is <c>404 product_not_found</c>
    /// so a foreign id never leaks existence. A user at the static quota gets <c>429 favorite_limit_reached</c>
    /// only when a *new* row would be created, so re-tapping an existing heart never fails.
    /// </summary>
    public async Task<FavoriteStateDto> AddFavoriteProductAsync(
        string productId,
        CancellationToken cancellationToken = default)
    {
        var userId = RequireUserId();
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: true, cancellationToken)
            .ConfigureAwait(false);

        var exists = await _db.CustomerFavoriteProducts
            .AnyAsync(f => f.UserId == userId && f.ProductId == product.Id, cancellationToken)
            .ConfigureAwait(false);
        if (exists)
        {
            return new FavoriteStateDto(true);
        }

        var total = await _db.CustomerFavoriteProducts
            .CountAsync(f => f.UserId == userId, cancellationToken)
            .ConfigureAwait(false);
        if (total >= _favoriteProductsPerUser)
        {
            throw new DomainException(
                "favorite_limit_reached",
                $"A wishlist can hold at most {_favoriteProductsPerUser} products.");
        }

        var now = _clock.UtcNow;
        _db.CustomerFavoriteProducts.Add(new CustomerFavoriteProduct
        {
            TenantId = product.TenantId,
            UserId = userId,
            ProductId = product.Id,
            CreatedAtUtc = now,
            CreatedAt = now,
            UpdatedAt = now,
        });

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (IsUniqueViolation(exception, _favoriteProductIndex))
        {
            // Two rapid taps (or an optimistic-UI retry) raced this insert; the row exists, which is the
            // post-condition the caller asked for.
            LogDuplicateIgnored(_logger, "product favorite", product.Id);
            DetachFavorites();
        }

        return new FavoriteStateDto(true);
    }

    /// <summary>
    /// Removes one product from the wishlist. Idempotent for the same reason as
    /// <see cref="AddFavoriteProductAsync"/>; a product that is not part of this shop is a 404.
    /// </summary>
    public async Task RemoveFavoriteProductAsync(string productId, CancellationToken cancellationToken = default)
    {
        var userId = RequireUserId();
        // A product that was deactivated after the heart was set must still be un-heartable.
        var product = await StorefrontProductLookup
            .ResolveAsync(_db, productId, requireActive: false, cancellationToken)
            .ConfigureAwait(false);

        var existing = await _db.CustomerFavoriteProducts
            .FirstOrDefaultAsync(f => f.UserId == userId && f.ProductId == product.Id, cancellationToken)
            .ConfigureAwait(false);
        if (existing is null)
        {
            return;
        }

        _db.CustomerFavoriteProducts.Remove(existing);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Header hydration: «is this shop saved» plus «how many hearts do I have here», in one round trip.</summary>
    public async Task<StorefrontFavoritesSummaryDto> GetSummaryAsync(CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var userId = RequireUserId();

        var isFavoriteShop = await _db.CustomerFavoriteShops
            .AsNoTracking()
            .AnyAsync(f => f.UserId == userId && f.TenantId == tenantId, cancellationToken)
            .ConfigureAwait(false);

        // Counts the hearts that belong to *this* shop's catalogue, so the badge matches what route 1 can list.
        var favoriteProductCount = await _db.CustomerFavoriteProducts
            .AsNoTracking()
            .CountAsync(
                f => f.UserId == userId && _db.Products.Any(p => p.Id == f.ProductId && p.TenantId == tenantId),
                cancellationToken)
            .ConfigureAwait(false);

        return new StorefrontFavoritesSummaryDto(isFavoriteShop, favoriteProductCount);
    }

    /// <summary>Saves the shop of the current <c>shopSlug</c>. Idempotent.</summary>
    public async Task<FavoriteStateDto> SaveShopAsync(CancellationToken cancellationToken = default)
    {
        var tenant = await RequireActiveTenantAsync(cancellationToken).ConfigureAwait(false);
        var userId = RequireUserId();

        var exists = await _db.CustomerFavoriteShops
            .AnyAsync(f => f.UserId == userId && f.TenantId == tenant.Id, cancellationToken)
            .ConfigureAwait(false);
        if (exists)
        {
            return new FavoriteStateDto(true);
        }

        var now = _clock.UtcNow;
        _db.CustomerFavoriteShops.Add(new CustomerFavoriteShop
        {
            UserId = userId,
            TenantId = tenant.Id,
            CreatedAtUtc = now,
            CreatedAt = now,
            UpdatedAt = now,
        });

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (IsUniqueViolation(exception, _favoriteShopIndex))
        {
            LogDuplicateIgnored(_logger, "shop favorite", tenant.Id);
            DetachFavorites();
        }

        return new FavoriteStateDto(true);
    }

    /// <summary>Unsaves the shop of the current <c>shopSlug</c>. Idempotent.</summary>
    public async Task UnsaveShopAsync(CancellationToken cancellationToken = default)
    {
        var tenant = await RequireActiveTenantAsync(cancellationToken).ConfigureAwait(false);
        var userId = RequireUserId();

        var existing = await _db.CustomerFavoriteShops
            .FirstOrDefaultAsync(f => f.UserId == userId && f.TenantId == tenant.Id, cancellationToken)
            .ConfigureAwait(false);
        if (existing is null)
        {
            return;
        }

        _db.CustomerFavoriteShops.Remove(existing);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// «My shops», newest first. User-level rows, so this query is intentionally *not* tenant-filtered — every
    /// row is joined against <see cref="Tenant.IsActive"/> instead, which is what keeps a deactivated shop out.
    /// </summary>
    public async Task<FavoriteShopListDto> ListFavoriteShopsAsync(CancellationToken cancellationToken = default)
    {
        var userId = RequireUserId();

        var rows = await (
                from favorite in _db.CustomerFavoriteShops.AsNoTracking()
                join tenant in _db.Tenants.AsNoTracking() on favorite.TenantId equals tenant.Id
                where favorite.UserId == userId && tenant.IsActive
                orderby favorite.CreatedAtUtc descending, tenant.Name
                select new
                {
                    tenant.Id,
                    tenant.Slug,
                    tenant.Name,
                    tenant.LogoStoragePath,
                    favorite.CreatedAtUtc,
                })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var items = rows
            .Select(row => new FavoriteShopDto(
                row.Id,
                row.Slug,
                row.Name,
                string.IsNullOrWhiteSpace(row.LogoStoragePath) ? null : _storage.GetPublicUrl(row.LogoStoragePath),
                row.CreatedAtUtc))
            .ToList();

        return new FavoriteShopListDto(items);
    }

    private async Task<Tenant> RequireActiveTenantAsync(CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        return await _db.Tenants
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Id == tenantId && t.IsActive, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("shop_not_found", "Shop was not found.");
    }

    private static (int Page, int Size) NormalizePaging(int page, int pageSize) =>
        (page < 1 ? 1 : page, pageSize is < 1 or > _maxPageSize ? _defaultPageSize : pageSize);

    /// <summary>
    /// True only when the rejected statement was the wishlist insert itself — matching «any 23505» would also
    /// swallow an unrelated integrity violation raised by the same SaveChanges.
    /// </summary>
    private static bool IsUniqueViolation(DbUpdateException exception, string constraint) =>
        exception.InnerException is DbException { SqlState: _uniqueViolationSqlState } violation
        && violation.Message.Contains(constraint, StringComparison.Ordinal);

    /// <summary>
    /// Drops the failed insert from the change tracker so the caller's scope is not left dirty after a tolerated
    /// unique violation.
    /// </summary>
    private void DetachFavorites()
    {
        foreach (var entry in _db.ChangeTracker.Entries<CustomerFavoriteProduct>()
                     .Where(e => e.State == EntityState.Added)
                     .ToList())
        {
            entry.State = EntityState.Detached;
        }

        foreach (var entry in _db.ChangeTracker.Entries<CustomerFavoriteShop>()
                     .Where(e => e.State == EntityState.Added)
                     .ToList())
        {
            entry.State = EntityState.Detached;
        }
    }

    private Guid RequireTenantId() =>
        _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidOperationException("FavoritesService ran without a resolved storefront tenant.");

    private Guid RequireUserId() =>
        _currentUser.UserId is { } id && id != Guid.Empty
            ? id
            : throw new UnauthorizedAccessException("The caller carries no user identity.");

    [LoggerMessage(EventId = 3300, Level = LogLevel.Debug,
        Message = "Ignored a concurrent duplicate {Kind} insert for {TargetId}.")]
    private static partial void LogDuplicateIgnored(ILogger logger, string kind, Guid targetId);
}
