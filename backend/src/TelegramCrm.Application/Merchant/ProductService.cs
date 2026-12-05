using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Product CRUD and stock management (contract v1.2 §4.3). Stock changes are applied with a
/// single conditional set-based statement so two concurrent adjustments can never drive the
/// stock below zero (§3.3): the guard lives in the <c>WHERE</c> clause, not in application code.
/// </summary>
public sealed class ProductService : MerchantServiceBase
{
    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;

    public ProductService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
        _miniAppLinks = miniAppLinks;
    }

    /// <summary>
    /// Filtered, sorted, paged back-office catalogue. <paramref name="sortBy"/> is one of
    /// <c>newest</c> (default), <c>price_asc</c>, <c>price_desc</c>, <c>name</c>; anything else is
    /// rejected with <c>invalid_sort_by</c>. <paramref name="lowStockBelow"/> selects products with
    /// <c>0 &lt; Stock &lt;= lowStockBelow</c> (out-of-stock rows are never "low stock").
    /// </summary>
    public async Task<PagedResult<ProductDto>> ListAsync(
        int? page,
        int? pageSize,
        Guid? categoryId,
        string? q,
        bool? isActive,
        string? sortBy = null,
        bool? onSaleOnly = null,
        int? lowStockBelow = null,
        CancellationToken cancellationToken = default)
    {
        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);
        var normalizedSort = sortBy?.Trim().ToLowerInvariant();

        var query = Db.Products.AsNoTracking();

        if (categoryId.HasValue)
        {
            query = query.Where(p => p.CategoryId == categoryId.Value);
        }

        if (!string.IsNullOrWhiteSpace(q))
        {
            var pattern = SearchPattern.Contains(q);
#pragma warning disable CA1304, CA1311
            query = query.Where(p =>
                EF.Functions.Like(p.Name.ToLower(), pattern, SearchPattern.EscapeChar) ||
                (p.NameEn != null && EF.Functions.Like(p.NameEn.ToLower(), pattern, SearchPattern.EscapeChar)));
#pragma warning restore CA1304, CA1311
        }

        if (isActive.HasValue)
        {
            query = query.Where(p => p.IsActive == isActive.Value);
        }

        if (onSaleOnly == true)
        {
            query = query.Where(p => p.CompareAtPrice != null && p.CompareAtPrice > p.Price);
        }

        if (lowStockBelow.HasValue)
        {
            query = query.Where(p => p.Stock > 0 && p.Stock <= lowStockBelow.Value);
        }

        var ordered = normalizedSort switch
        {
            null or "" or "newest" => query.OrderByDescending(p => p.CreatedAt).ThenBy(p => p.Name),
            "price_asc" => query.OrderBy(p => p.Price).ThenBy(p => p.Name),
            "price_desc" => query.OrderByDescending(p => p.Price).ThenBy(p => p.Name),
            "name" => query.OrderBy(p => p.Name),
            _ => throw new DomainException(
                "invalid_sort_by",
                "sortBy must be one of: newest, price_asc, price_desc, name."),
        };

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var products = await ordered
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .Include(p => p.Images)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var slug = await GetShopSlugAsync(cancellationToken).ConfigureAwait(false);

        return new PagedResult<ProductDto>(
            products.Select(p => ToDto(p, slug)).ToList(),
            total,
            normalizedPage,
            normalizedSize);
    }

    public async Task<ProductDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var product = await Db.Products
            .AsNoTracking()
            .Include(p => p.Images)
            .FirstOrDefaultAsync(p => p.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        return ToDto(product, await GetShopSlugAsync(cancellationToken).ConfigureAwait(false));
    }

    public async Task<ProductDto> CreateAsync(
        CreateProductRequest request,
        CancellationToken cancellationToken = default)
    {
        await EnsureCategoryExistsAsync(request.CategoryId, cancellationToken).ConfigureAwait(false);
        EnsureValidCompareAtPrice(request.Price, request.CompareAtPrice);

        var now = Clock.UtcNow;
        var product = new Product
        {
            TenantId = TenantId,
            CategoryId = request.CategoryId,
            Name = request.Name.Trim(),
            NameEn = request.NameEn?.Trim(),
            Description = request.Description,
            Price = request.Price,
            CompareAtPrice = request.CompareAtPrice,
            Stock = request.Stock,
            IsActive = request.IsActive ?? true,
            CreatedAt = now,
            UpdatedAt = now,
        };

        Db.Products.Add(product);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(product, await GetShopSlugAsync(cancellationToken).ConfigureAwait(false));
    }

    public async Task<ProductDto> UpdateAsync(
        Guid id,
        UpdateProductRequest request,
        CancellationToken cancellationToken = default)
    {
        var product = await Db.Products
            .Include(p => p.Images)
            .FirstOrDefaultAsync(p => p.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        // Validate the post-patch pair before mutating anything: the effective price is the patched
        // one (or the stored one), and the effective compare-at price is the cleared value, the
        // patched value, or the stored one. A PATCH that only lowers Price must still respect the
        // stored CompareAtPrice, and the database check constraint mirrors this rule.
        var effectivePrice = request.Price ?? product.Price;
        var effectiveCompareAtPrice = request.ClearCompareAtPrice == true
            ? null
            : request.CompareAtPrice ?? product.CompareAtPrice;

        EnsureValidCompareAtPrice(effectivePrice, effectiveCompareAtPrice);

        if (request.CategoryId.HasValue && request.CategoryId.Value != product.CategoryId)
        {
            await EnsureCategoryExistsAsync(request.CategoryId.Value, cancellationToken).ConfigureAwait(false);
            product.CategoryId = request.CategoryId.Value;
        }

        if (request.Name is not null)
        {
            product.Name = request.Name.Trim();
        }

        if (request.NameEn is not null)
        {
            product.NameEn = request.NameEn.Trim();
        }

        if (request.Description is not null)
        {
            product.Description = request.Description;
        }

        if (request.Price.HasValue)
        {
            product.Price = request.Price.Value;
        }

        if (request.ClearCompareAtPrice == true)
        {
            product.CompareAtPrice = null;
        }
        else if (request.CompareAtPrice.HasValue)
        {
            product.CompareAtPrice = request.CompareAtPrice.Value;
        }

        if (request.IsActive.HasValue)
        {
            product.IsActive = request.IsActive.Value;
        }

        product.UpdatedAt = Clock.UtcNow;
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(product, await GetShopSlugAsync(cancellationToken).ConfigureAwait(false));
    }

    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var product = await Db.Products
            .FirstOrDefaultAsync(p => p.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        // OrderItem references the product with ON DELETE RESTRICT: a product that has ever
        // been ordered must not vanish, or order history would lose its anchor.
        var isReferenced = await Db.OrderItems
            .AnyAsync(i => i.ProductId == id, cancellationToken)
            .ConfigureAwait(false);

        if (isReferenced)
        {
            throw new DomainException(
                "product_in_use",
                "The product appears in existing orders; deactivate it instead of deleting it.");
        }

        Db.Products.Remove(product);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Applies <paramref name="request"/>.Delta to the stock atomically. A negative result is
    /// impossible: the conditional update only matches when <c>Stock + delta &gt;= 0</c>, and
    /// zero affected rows means either the product is not visible to this tenant (404) or the
    /// adjustment would go negative (409 <c>insufficient_stock</c>).
    /// </summary>
    public async Task<StockAdjustResult> AdjustStockAsync(
        Guid id,
        StockAdjustRequest request,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var delta = request.Delta;

        var affected = await Db.Products
            .Where(p => p.Id == id && p.TenantId == tenantId && p.Stock + delta >= 0)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(p => p.Stock, p => p.Stock + delta)
                    .SetProperty(p => p.UpdatedAt, Clock.UtcNow),
                cancellationToken)
            .ConfigureAwait(false);

        if (affected == 0)
        {
            // Distinguish "not yours / not there" (404) from "would go negative" (409).
            var exists = await Db.Products
                .AnyAsync(p => p.Id == id, cancellationToken)
                .ConfigureAwait(false);

            if (!exists)
            {
                throw NotFound(id);
            }

            throw new DomainException(
                "insufficient_stock",
                $"Adjusting the stock by {delta} would make it negative.");
        }

        var stock = await Db.Products
            .AsNoTracking()
            .Where(p => p.Id == id)
            .Select(p => p.Stock)
            .FirstAsync(cancellationToken)
            .ConfigureAwait(false);

        return new StockAdjustResult(id, stock, delta);
    }

    /// <summary>Slug of the active shop, needed to build the product's Mini App deep link.</summary>
    private async Task<string?> GetShopSlugAsync(CancellationToken cancellationToken)
    {
        var tenantId = TenantId;
        return await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.Slug)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task EnsureCategoryExistsAsync(Guid categoryId, CancellationToken cancellationToken)
    {
        var exists = await Db.Categories
            .AnyAsync(c => c.Id == categoryId, cancellationToken)
            .ConfigureAwait(false);

        if (!exists)
        {
            throw new DomainException(
                "category_not_found",
                $"Category '{categoryId}' was not found in this shop.");
        }
    }

    private static NotFoundException NotFound(Guid id) =>
        new("product_not_found", $"Product '{id}' was not found.");

    /// <summary>
    /// Enforces <c>CompareAtPrice &gt; Price</c> strictly when a compare-at price is present — the
    /// application-side mirror of <c>CK_Products_CompareAtPrice</c>.
    /// </summary>
    private static void EnsureValidCompareAtPrice(decimal price, decimal? compareAtPrice)
    {
        if (compareAtPrice.HasValue && compareAtPrice.Value <= price)
        {
            throw new DomainException(
                "invalid_compare_at_price",
                "The compare-at price must be strictly greater than the price.");
        }
    }

    private ProductDto ToDto(Product p, string? shopSlug)
    {
        var primary = p.Images
            .OrderByDescending(i => i.IsPrimary)
            .ThenBy(i => i.SortOrder)
            .FirstOrDefault();

        return new ProductDto(
            p.Id,
            p.CategoryId,
            p.Name,
            p.NameEn,
            p.Description,
            p.Price,
            p.CompareAtPrice,
            p.Stock,
            p.IsActive,
            primary is null ? null : _storage.GetPublicUrl(primary.StoragePath),
            p.CreatedAt,
            p.UpdatedAt,
            ProductShortId.Encode(p.Id),
            _miniAppLinks.BuildProductLink(shopSlug, p.Id));
    }
}
