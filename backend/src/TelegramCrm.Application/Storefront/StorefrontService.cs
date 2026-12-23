using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Application.Digital;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Domain.Variants;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Customer storefront catalog, shipping options, cart validation, and idempotent order
/// placement (contract v1.2 §4.4). Every call runs under the tenant resolved from
/// <c>{shopSlug}</c> by <c>StorefrontTenantFilter</c>, so EF Core global filters isolate all queries.
/// </summary>
public sealed class StorefrontService
{
    public const int MaxIdempotencyKeyLength = 128;

    /// <summary>
    /// Number of category levels a storefront breadcrumb may carry (root → child → grandchild), the
    /// same cap the category tree enforces on the write path. Eligibility is checked against the
    /// complete tenant-local graph before loading this breadcrumb; hidden/corrupt chains never reach it.
    /// PR-3 removes this legacy breadcrumb with the tenant-category surface.
    /// </summary>
    private const int _categoryPathDepth = CategoryHierarchy.MaxDepth;

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IFileStorageService _storage;
    private readonly OrderService _orderService;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly IStockLifecycleService _stockLifecycle;
    private readonly DigitalDeliveryService? _digitalDelivery;

    public StorefrontService(
        IAppDbContext db,
        ITenantContext tenantContext,
        ICurrentUser currentUser,
        IClock clock,
        IFileStorageService storage,
        OrderService orderService,
        MiniAppLinkBuilder miniAppLinks,
        IStockLifecycleService stockLifecycle,
        DigitalDeliveryService? digitalDelivery = null)
    {
        _db = db;
        _tenantContext = tenantContext;
        _currentUser = currentUser;
        _clock = clock;
        _storage = storage;
        _orderService = orderService;
        _miniAppLinks = miniAppLinks;
        _stockLifecycle = stockLifecycle;
        _digitalDelivery = digitalDelivery;
    }

    public async Task<StorefrontShopDto> GetShopAsync(CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var tenant = await _db.Tenants
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Id == tenantId && t.IsActive, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("shop_not_found", "Shop was not found.");

        // One tenant-filtered read; only Key/Value are materialised, so no row identity leaves the database.
        var settings = await _db.ShopSettings
            .AsNoTracking()
            .Select(s => new { s.Key, s.Value })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var about = StorefrontAboutProjection.Project(
            settings.Select(s => new KeyValuePair<string, string>(s.Key, s.Value)));

        return new StorefrontShopDto(
            tenant.Id,
            tenant.Slug,
            tenant.Name,
            tenant.DefaultLanguage,
            tenant.Currency,
            string.IsNullOrWhiteSpace(tenant.LogoStoragePath)
                ? null
                : _storage.GetPublicUrl(tenant.LogoStoragePath),
            string.IsNullOrWhiteSpace(tenant.DefaultProductImageStoragePath)
                ? null
                : _storage.GetPublicUrl(tenant.DefaultProductImageStoragePath),
            tenant.RequireOrderApproval,
            tenant.ShowStockCount,
            tenant.LowStockThreshold,
            tenant.EnableCardToCard,
            tenant.EnablePayOnDelivery,
            tenant.EnableCardToCard ? tenant.CardNumber : null,
            tenant.EnableCardToCard ? tenant.CardHolderName : null,
            tenant.EnableCardToCard ? tenant.BankName : null,
            _miniAppLinks.BuildShopLink(tenant.Slug),
            about.StoreBio,
            about.SupportTelegram,
            about.SupportTelegramAccounts,
            about.SupportPhone,
            about.SupportPhones,
            about.SupportEmail,
            about.SupportEmails,
            about.TelegramChannel,
            about.TelegramChannels,
            about.Instagram,
            about.Instagrams,
            about.Website,
            about.Websites,
            about.WorkingHours,
            about.ShopAddress,
            about.ShippingNote,
            about.CustomFields,
            tenant.AllowPublicWebCatalog);
    }

    public async Task<IReadOnlyList<StorefrontShippingMethodDto>> ListShippingMethodsAsync(
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();

        return await _db.ShippingMethods
            .AsNoTracking()
            .Where(m => m.IsActive)
            .OrderBy(m => m.SortOrder)
            .ThenBy(m => m.Name)
            .Select(m => new StorefrontShippingMethodDto(
                m.Id,
                m.Name,
                m.Description,
                m.Price,
                m.FreeAboveAmount,
                m.IsPayAtDestination,
                m.RequiresAddress,
                m.EstimatedDaysText,
                m.SortOrder))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<StorefrontCategoryDto>> ListCategoriesAsync(
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();

        // v0.11.0 §4.2/§4.5: the category-visibility gate is deleted — the legacy tenant-category
        // list stays served (until PR-3) without intersecting any visibility set.
        return await _db.Categories
            .AsNoTracking()
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.Name)
            .Select(c => new StorefrontCategoryDto(c.Id, c.Name, c.NameEn, c.Slug, c.SortOrder, c.ParentCategoryId))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Storefront taxonomy chips (v0.11.0 contract §4.2, owner decision D2): the shop's active global
    /// <em>leaves</em> with <c>activeProductCount &gt;= 1</c>, grouped under their depth-1 root headers.
    /// Roots are section headers only — a root appears as a chip only when it is itself childless
    /// (e.g. <c>other-products</c>) and carries at least one active product. Counts are exact per-shop
    /// counts computed on read; nothing is cached. The legacy tenant <c>Category</c> list
    /// (<see cref="ListCategoriesAsync"/>) stays untouched until PR-3.
    /// </summary>
    public async Task<StorefrontCategoryGroupsDto> ListCategoryGroupsAsync(
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();

        var categories = await _db.GlobalCategories
            .AsNoTracking()
            .Select(c => new { c.Id, c.Slug, c.TitleFa, c.PathFa, c.ParentId, c.Depth, c.SortOrder })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var activeCounts = await _db.Products
            .AsNoTracking()
            .Where(p => p.IsActive && p.TenantId == tenantId && p.GlobalCategoryId != null)
            .GroupBy(p => p.GlobalCategoryId!.Value)
            .Select(g => new { CategoryId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var countsByCategory = activeCounts.ToDictionary(x => x.CategoryId, x => x.Count);
        var parentOf = categories.ToDictionary(c => c.Id, c => c.ParentId);
        var byId = categories.ToDictionary(c => c.Id);
        var hasChildren = categories
            .Where(c => c.ParentId != null)
            .Select(c => c.ParentId!.Value)
            .ToHashSet();

        var chips = new List<StorefrontCategoryChipDto>();
        foreach (var category in categories)
        {
            if (hasChildren.Contains(category.Id))
            {
                continue;
            }

            if (!countsByCategory.TryGetValue(category.Id, out var count) || count < 1)
            {
                continue;
            }

            // Walk up to the depth-1 group header (bounded by the three-level tree contract).
            var root = category;
            while (root.Depth > 1 && parentOf.TryGetValue(root.Id, out var parentId) && parentId is { } id
                   && byId.TryGetValue(id, out var parent))
            {
                root = parent;
            }

            chips.Add(new StorefrontCategoryChipDto(
                category.Id,
                category.Slug,
                category.TitleFa,
                category.TitleFa,
                root.Id,
                root.TitleFa,
                category.PathFa,
                count,
                category.SortOrder));
        }

        var groups = chips
            .GroupBy(c => c.RootId)
            .Select(g =>
            {
                var rootId = g.Key;
                var root = byId[rootId];
                return new StorefrontCategoryGroupDto(
                    rootId,
                    root.TitleFa,
                    root.SortOrder,
                    g.OrderBy(c => c.SortOrder).ThenBy(c => c.NameFa, StringComparer.Ordinal).ToList());
            })
            .OrderBy(g => g.RootSortOrder)
            .ThenBy(g => g.RootTitleFa, StringComparer.Ordinal)
            .ToList();

        return new StorefrontCategoryGroupsDto(groups);
    }

    /// <summary>
    /// Filtered, sorted, paged storefront catalogue. <paramref name="sortBy"/> accepts
    /// <c>newest</c>, <c>price_asc</c>, <c>price_desc</c> and <c>discount_desc</c> (deepest
    /// <c>CompareAtPrice - Price</c> first, products without a compare-at price last — an explicit
    /// CASE, never the database's default NULL ordering). Price bounds are inclusive; an invalid
    /// range is rejected before any query runs.
    /// </summary>
    public async Task<PagedResult<StorefrontProductSummaryDto>> ListProductsAsync(
        int? page,
        int? pageSize,
        Guid? categoryId,
        Guid? globalCategoryId,
        string? q,
        string? sortBy,
        bool? inStockOnly,
        decimal? minPrice = null,
        decimal? maxPrice = null,
        bool? onSaleOnly = null,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);
        var normalizedSort = sortBy?.Trim().ToLowerInvariant();

        EnsureValidPriceRange(minPrice, maxPrice);

        // v0.11.0 §4.5: the sole public visibility predicate is p.IsActive — the tenant
        // category-visibility set is never consulted any more.
        var query = _db.Products
            .AsNoTracking()
            .Where(p => p.IsActive);

        // Legacy tenant-category filter: kept alive until PR-3, it narrows by subtree only.
        if (categoryId is { } legacyCategoryId)
        {
            var legacySubtree = await CategoryHierarchy
                .CollectSubtreeIdsAsync(_db.Categories, legacyCategoryId, cancellationToken)
                .ConfigureAwait(false);
            // PR-1b: a product may have no legacy tenant category at all — it never matches a tenant subtree.
            query = query.Where(p => p.CategoryId != null && legacySubtree.Contains(p.CategoryId!.Value));
        }

        // v0.11.0 §4.2: the catalogue filter is the shared global taxonomy (subtree over ParentId),
        // never a tenant Category id. An unknown global node is 404 global_category_not_found — on this
        // route every caller can read the taxonomy, so a silent empty page would be a misleading 200.
        if (globalCategoryId is { } requestedNodeId)
        {
            var taxonomyNodeExists = await _db.GlobalCategories
                .AsNoTracking()
                .AnyAsync(c => c.Id == requestedNodeId, cancellationToken)
                .ConfigureAwait(false);
            if (!taxonomyNodeExists)
            {
                throw new NotFoundException(
                    "global_category_not_found",
                    $"Global category '{requestedNodeId}' was not found in the taxonomy.");
            }

            var subtreeIds = await GlobalCategoryHierarchy
                .SubtreeIdsAsync(_db.GlobalCategories, requestedNodeId, cancellationToken)
                .ConfigureAwait(false);
            query = query.Where(p =>
                p.GlobalCategoryId != null && subtreeIds.Contains(p.GlobalCategoryId.Value));
        }

        // v0.7.0 §1.5: every catalog filter/sort below reads the EFFECTIVE price/stock — for a product with
        // variants the minimum active-variant price (minimum over all variants when none is active) and the
        // summed active-variant stock; variant-less products keep the base columns, so their rows are unchanged.
        if (inStockOnly == true)
        {
            query = query.Where(p =>
                (p.Variants.Any()
                    ? (p.Variants.Where(v => v.IsActive).Sum(v => (int?)v.Stock) ?? 0)
                    : p.Stock) > 0);
        }

        if (minPrice.HasValue)
        {
            query = query.Where(p =>
                (p.Variants.Any()
                    ? ((p.Variants.Any(v => v.IsActive)
                    ? p.Variants.Where(v => v.IsActive).Min(v => v.Price ?? p.Price)
                    : p.Variants.Min(v => v.Price ?? p.Price)))
                    : p.Price) >= minPrice.Value);
        }

        if (maxPrice.HasValue)
        {
            query = query.Where(p =>
                (p.Variants.Any()
                    ? ((p.Variants.Any(v => v.IsActive)
                    ? p.Variants.Where(v => v.IsActive).Min(v => v.Price ?? p.Price)
                    : p.Variants.Min(v => v.Price ?? p.Price)))
                    : p.Price) <= maxPrice.Value);
        }

        // The captured bulk-discount base takes precedence over the legacy compare-at value. Apply
        // this expression in SQL so sale filtering, ordering, and pagination see the same price.
        // A variant product is on sale when any ACTIVE variant carries a strike above its own price (§1.5).
        if (onSaleOnly == true)
        {
            query = query.Where(p => p.Variants.Any()
                ? p.Variants.Any(v => v.IsActive && (v.DiscountBasePrice ?? v.CompareAtPrice) > (v.Price ?? p.Price))
                : (p.DiscountBasePrice ?? p.CompareAtPrice) > p.Price);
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

        var ordered = normalizedSort switch
        {
            null or "" => query.OrderBy(p => p.Name),
            "newest" => query.OrderByDescending(p => p.CreatedAt).ThenBy(p => p.Name),
            "price_asc" => query.OrderBy(p =>
                    p.Variants.Any()
                        ? (p.Variants.Any(v => v.IsActive)
                            ? p.Variants.Where(v => v.IsActive).Min(v => v.Price ?? p.Price)
                            : p.Variants.Min(v => v.Price ?? p.Price))
                        : p.Price)
                .ThenBy(p => p.Name),
            "price_desc" => query.OrderByDescending(p =>
                    p.Variants.Any()
                        ? (p.Variants.Any(v => v.IsActive)
                            ? p.Variants.Where(v => v.IsActive).Min(v => v.Price ?? p.Price)
                            : p.Variants.Min(v => v.Price ?? p.Price))
                        : p.Price)
                .ThenBy(p => p.Name),

            // Sort by the same effective strike price used by the filter and response projection.
            "discount_desc" => query
                .OrderBy(p => (p.DiscountBasePrice ?? p.CompareAtPrice) == null ? 1 : 0)
                .ThenByDescending(p => ((p.DiscountBasePrice ?? p.CompareAtPrice) ?? 0m) - p.Price)
                .ThenBy(p => p.Name),

            _ => throw new DomainException(
                "invalid_sort_by",
                "sortBy must be one of: newest, price_asc, price_desc, discount_desc."),
        };

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);

        var products = await ordered
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .Include(p => p.Images)
            .Include(p => p.Variants)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // Shop-wide placeholder shown when a product has no image of its own — resolved once, not
        // once per row (the projection below runs in memory only).
        var defaultImagePath = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.DefaultProductImageStoragePath)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var defaultImageUrl = StorefrontProductSummaryMapper.ResolveDefaultImageUrl(defaultImagePath, _storage);

        var items = products
            .Select(p => StorefrontProductSummaryMapper.Map(p, defaultImageUrl, _storage))
            .ToList();

        return new PagedResult<StorefrontProductSummaryDto>(items, total, normalizedPage, normalizedSize);
    }

    /// <summary>
    /// Loads one active product. <paramref name="id"/> may be the GUID (legacy links) or the
    /// 22-character <see cref="ProductShortId"/> used in Mini App deep links; anything else is a
    /// 404 (never a 400 — a wrong token shape must not be distinguishable from a missing product).
    /// </summary>
    public async Task<StorefrontProductDetailDto> GetProductAsync(
        string id,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();

        if (!Guid.TryParse(id, out var productId) && !ProductShortId.TryDecode(id, out productId))
        {
            throw new NotFoundException("product_not_found", $"Product '{id}' was not found.");
        }

        var product = await _db.Products
            .AsNoTracking()
            .Include(p => p.Images)
            .Include(p => p.Variants)
                .ThenInclude(v => v.Options)
            .Include(p => p.Variants)
                .ThenInclude(v => v.Image)
            .Include(p => p.Category)
                .ThenInclude(c => c!.ParentCategory)
                .ThenInclude(c => c!.ParentCategory)
            .FirstOrDefaultAsync(p => p.Id == productId && p.IsActive, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("product_not_found", $"Product '{id}' was not found.");

        var slug = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.Slug)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var images = product.Images
            .OrderByDescending(i => i.IsPrimary)
            .ThenBy(i => i.SortOrder)
            .Select(i => new StorefrontProductImageDto(
                i.Id,
                _storage.GetPublicUrl(i.StoragePath),
                i.AltText,
                i.SortOrder,
                i.IsPrimary))
            .ToList();

        var isSubscribed = _currentUser.UserId is { } currentUserId &&
            await _db.BackInStockSubscriptions
                .AsNoTracking()
                .AnyAsync(
                    row => row.ProductId == product.Id && row.UserId == currentUserId && row.NotifiedAtUtc == null,
                    cancellationToken)
                .ConfigureAwait(false);

        // v0.7.0 §3.2: active variants only, PDP default first by SortOrder; no variants ⇒ empty list and the
        // base price/stock above stay exactly today's values.
        var subscribedVariantIds = new HashSet<Guid>();
        string? defaultImageUrl = null;
        if (product.Variants.Count > 0)
        {
            if (_currentUser.UserId is { } subscriberId)
            {
                subscribedVariantIds = (await _db.BackInStockSubscriptions
                    .AsNoTracking()
                    .Where(row => row.ProductId == product.Id
                        && row.UserId == subscriberId
                        && row.VariantId != null
                        && row.NotifiedAtUtc == null)
                    .Select(row => row.VariantId!.Value)
                    .ToListAsync(cancellationToken)
                    .ConfigureAwait(false)).ToHashSet();
            }

            defaultImageUrl = StorefrontProductSummaryMapper.ResolveDefaultImageUrl(
                await _db.Tenants
                    .AsNoTracking()
                    .Where(t => t.Id == tenantId)
                    .Select(t => t.DefaultProductImageStoragePath)
                    .FirstOrDefaultAsync(cancellationToken)
                    .ConfigureAwait(false),
                _storage);
        }

        var primaryImageUrl = images.OrderByDescending(i => i.IsPrimary).ThenBy(i => i.SortOrder).FirstOrDefault()?.Url;
        var variantDtos = product.Variants
            .Where(v => v.IsActive)
            .OrderBy(v => v.SortOrder)
            .ThenBy(v => v.Label)
            .Select(v => new StorefrontProductVariantDto(
                v.Id,
                v.Label,
                v.Price,
                StorefrontProductSummaryMapper.EffectiveCompareAtPrice(v, product),
                v.Stock,
                v.Image is not null
                    ? _storage.GetPublicUrl(v.Image.StoragePath)
                    : primaryImageUrl ?? defaultImageUrl,
                v.Options
                    .OrderBy(o => o.SortOrder)
                    .ThenBy(o => o.Name)
                    .Select(o => new StorefrontProductVariantOptionDto(
                        o.Id, o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.UnitCode, o.SortOrder))
                    .ToList(),
                subscribedVariantIds.Contains(v.Id),
                VariantPricing.EffectivePrice(v.Price, product.Price),
                v.Price is null))
            .ToList();

        // v0.10.0 §4.3: PDP structured specification table from the ProductAttributeValues rows of a
        // product linked to a global leaf; empty list when unlinked or when no values are stored.
        var globalSpecificationGroups = await BuildGlobalSpecificationGroupsAsync(product, cancellationToken)
            .ConfigureAwait(false);

        // v0.11.0 §4.2/§6.2: the PDP breadcrumb is the server-built Persian taxonomy path, and the
        // merchant custom specification rows travel with the detail payload (positions dense, 0-based).
        var globalLeafId = product.GlobalCategoryId;
        var globalLeaf = globalLeafId is { } leafId
            ? await _db.GlobalCategories
                .AsNoTracking()
                .Where(c => c.Id == leafId)
                .Select(c => new { c.PathFa, c.Slug, c.AllowCustomAttributes })
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false)
            : null;
        // v0.11.0 §3.6/§4.2: merchant custom rows are only a legal payload for a leaf that allows
        // custom attributes — a leaf with AllowCustomAttributes=false never projects stale rows.
        var customSpecifications = globalLeafId is { } specLeafId && globalLeaf?.AllowCustomAttributes == true
            ? await _db.ProductCustomSpecifications
                .AsNoTracking()
                .Where(s => s.ProductId == product.Id)
                .OrderBy(s => s.Position)
                .Select(s => new ProductCustomSpecificationDto(s.Title, s.Value))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false)
            : [];

        return new StorefrontProductDetailDto(
            product.Id,
            // PR-1b: legacy tenant-category response field kept non-nullable (`Guid.Empty` when NULL)
            // so the untouched frontend stays wire-compatible; deleted in PR-3.
            product.CategoryId ?? Guid.Empty,
            product.Name,
            product.NameEn,
            product.Description,
            StorefrontProductSummaryMapper.EffectivePrice(product),
            EffectiveCompareAtPrice(product),
            StorefrontProductSummaryMapper.EffectiveStock(product),
            images,
            ProductShortId.Encode(product.Id),
            _miniAppLinks.BuildProductLink(slug, product.Id),
            BuildCategoryPath(product.Category),
            ProductSpecifications.Deserialize(product.SpecificationsJson),
            globalLeafId ?? Guid.Empty,
            globalLeaf?.PathFa ?? string.Empty,
            globalLeaf?.Slug ?? string.Empty,
            customSpecifications,
            isSubscribed,
            variantDtos,
            globalSpecificationGroups);
    }

    /// <summary>
    /// Root-first breadcrumb for the product's own (legacy) category — kept alive in PR-1 so the
    /// untouched frontend keeps rendering; PR-3 deletes it with the tenant-category surface.
    /// </summary>
    private static List<StorefrontCategoryDto> BuildCategoryPath(Category? category)
    {
        if (category is null)
        {
            return [];
        }

        var path = new List<StorefrontCategoryDto>(_categoryPathDepth);
        var current = category;

        for (var hop = 0; hop < _categoryPathDepth && current is not null; hop++)
        {
            path.Add(new StorefrontCategoryDto(
                current.Id,
                current.Name,
                current.NameEn,
                current.Slug,
                current.SortOrder,
                current.ParentCategoryId));

            current = current.ParentCategory;
        }

        path.Reverse();
        return path;
    }

    /// <summary>
    /// Projects a product's structured values into the PDP <c>globalSpecificationGroups</c> shape
    /// (v0.10.0 §4.3): attributes of the linked leaf ordered by <c>SortOrder</c>, grouped by
    /// <c>GroupFa</c> (groups ordered by their first attribute's <c>SortOrder</c>, then name).
    /// <c>select</c> surfaces <c>optionLabelFa</c>; <c>number</c> surfaces the value + unit symbol;
    /// <c>boolean</c> a Persian label; <c>text</c> the stored text. Rows whose attribute does not
    /// belong to the linked leaf are ignored. <c>sku</c>/<c>costPrice</c> are never projected.
    /// </summary>
    private async Task<List<StorefrontGlobalSpecificationGroupDto>> BuildGlobalSpecificationGroupsAsync(
        Product product,
        CancellationToken cancellationToken)
    {
        var groups = new List<StorefrontGlobalSpecificationGroupDto>();
        var leafId = product.GlobalCategoryId;

        var values = await _db.ProductAttributeValues
            .AsNoTracking()
            .Where(v => v.ProductId == product.Id)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (values.Count == 0)
        {
            return groups;
        }

        var attributeIds = values.Select(v => v.AttributeId).Distinct().ToList();
        var attributes = await _db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leafId && attributeIds.Contains(a.Id))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (attributes.Count == 0)
        {
            return groups;
        }

        var selectIds = attributes
            .Where(a => string.Equals(a.DataType, "select", StringComparison.Ordinal))
            .Select(a => a.Id)
            .ToList();
        var optionLabels = new Dictionary<(Guid AttributeId, string Code), string>();
        if (selectIds.Count > 0)
        {
            var options = await _db.GlobalAttributeOptions
                .AsNoTracking()
                .Where(o => selectIds.Contains(o.AttributeId))
                .Select(o => new { o.AttributeId, o.Code, o.LabelFa })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            foreach (var option in options)
            {
                optionLabels[(option.AttributeId, option.Code)] = option.LabelFa;
            }
        }

        var unitCodes = attributes
            .Where(a => a.UnitCode is not null)
            .Select(a => a.UnitCode!)
            .Distinct()
            .ToList();
        var unitSymbols = new Dictionary<string, string>(StringComparer.Ordinal);
        if (unitCodes.Count > 0)
        {
            var units = await _db.GlobalUnits
                .AsNoTracking()
                .Where(u => unitCodes.Contains(u.Code))
                .Select(u => new { u.Code, u.Symbol })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            foreach (var unit in units)
            {
                unitSymbols[unit.Code] = unit.Symbol;
            }
        }

        var valueByAttribute = values
            .GroupBy(v => v.AttributeId)
            .ToDictionary(group => group.Key, group => group.First());

        // §5.3: an active variant axis is described by the variant selector, never by a single-value
        // specification row — omit every attribute code carried by the product's active variant options.
        var variantAxisCodes = product.Variants
            .Where(v => v.IsActive)
            .SelectMany(v => v.Options)
            .Where(o => !string.IsNullOrWhiteSpace(o.AttributeCode))
            .Select(o => o.AttributeCode!)
            .ToHashSet(StringComparer.Ordinal);

        var orderedAttributes = attributes
            .Where(a => !variantAxisCodes.Contains(a.Code))
            .OrderBy(a => a.SortOrder)
            .ThenBy(a => a.Code, StringComparer.Ordinal)
            .ToList();

        var grouped = orderedAttributes
            .Select(attribute => (Attribute: attribute, Value: valueByAttribute.GetValueOrDefault(attribute.Id)))
            .Where(pair => pair.Value is not null)
            .Select(pair =>
            {
                var attribute = pair.Attribute;
                var value = pair.Value!;
                string? optionLabelFa = null;
                string? displayValue = null;
                string? unitCode = null;
                string? unitSymbol = null;

                switch (attribute.DataType)
                {
                    case "select":
                        if (value.OptionCode is not null)
                        {
                            optionLabelFa = optionLabels.GetValueOrDefault((attribute.Id, value.OptionCode));
                            displayValue = optionLabelFa;
                        }
                        else
                        {
                            // M1: a custom-text select value keeps its text as displayValue and no label.
                            displayValue = value.TextValue;
                        }

                        break;
                    case "number":
                        if (value.NumberValue is { } number)
                        {
                            // §5.4 bug 2: the server owns the whole string — value, unit and Persian
                            // digits in FA — so the client renders displayValue verbatim.
                            var formatted = PersianTextNormalizer.ToPersianDigits(
                                number.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture));
                            unitCode = attribute.UnitCode;
                            unitSymbol = unitCode is null ? null : unitSymbols.GetValueOrDefault(unitCode);
                            displayValue = unitSymbol is null ? formatted : $"{formatted} {unitSymbol}";
                        }

                        break;
                    case "boolean":
                        if (value.BooleanValue is { } flag)
                        {
                            displayValue = flag ? "بله" : "خیر";
                        }

                        break;
                    default:
                        displayValue = value.TextValue;
                        break;
                }

                return (
                    GroupFa: attribute.GroupFa,
                    SortOrder: attribute.SortOrder,
                    Item: new StorefrontGlobalSpecificationItemDto(
                        attribute.Code,
                        attribute.TitleFa,
                        attribute.DataType,
                        optionLabelFa,
                        displayValue,
                        unitCode,
                        unitSymbol));
            })
            .ToList();

        return grouped
            .GroupBy(entry => entry.GroupFa ?? string.Empty)
            .OrderBy(group => group.Min(entry => entry.SortOrder))
            .ThenBy(group => group.Key, StringComparer.Ordinal)
            .Select(group => new StorefrontGlobalSpecificationGroupDto(
                group.Key,
                group.Select(entry => entry.Item).ToList()))
            .ToList();
    }

    private static decimal? EffectiveCompareAtPrice(Product product) =>
        StorefrontProductSummaryMapper.EffectiveCompareAtPrice(product);

    public async Task<CartValidationResponse> ValidateCartAsync(
        ValidateCartRequest request,
        CancellationToken cancellationToken = default)
    {
        var shop = await GetShopAsync(cancellationToken).ConfigureAwait(false);
        var merged = MergeLines(request.Items);
        var productIds = merged.Select(m => m.ProductId).ToList();

        var products = await _db.Products
            .AsNoTracking()
            .Include(p => p.Images)
            .Where(p => productIds.Contains(p.Id) && p.IsActive)
            .ToDictionaryAsync(p => p.Id, cancellationToken)
            .ConfigureAwait(false);

        // v0.7.0: every variant row of the carted products, so a line resolves against exactly one row.
        // A variant-less cart loads an empty list and every branch below stays on the legacy path.
        var cartVariants = await _db.ProductVariants
            .AsNoTracking()
            .Include(v => v.Image)
            .Where(v => productIds.Contains(v.ProductId))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var variantsById = cartVariants.ToDictionary(v => v.Id);
        var variantsByProduct = cartVariants
            .GroupBy(v => v.ProductId)
            .ToDictionary(g => g.Key, g => g.ToList());

        // v0.3.0-b: the reorder flow rebuilds cart lines from this response, so it needs the same image
        // fallback the product list uses. Resolved once for the whole request, not per line.
        var defaultImagePath = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == RequireTenantId())
            .Select(t => t.DefaultProductImageStoragePath)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var defaultImageUrl = string.IsNullOrWhiteSpace(defaultImagePath)
            ? null
            : _storage.GetPublicUrl(defaultImagePath);

        static string? ResolveImageUrl(Product product, string? fallbackUrl, IFileStorageService storage)
        {
            var primary = product.Images
                .OrderByDescending(i => i.IsPrimary)
                .ThenBy(i => i.SortOrder)
                .FirstOrDefault();

            return primary is null ? fallbackUrl : storage.GetPublicUrl(primary.StoragePath);
        }

        var validatedLines = new List<ValidatedCartLineDto>(merged.Count);
        decimal subtotalAmount = 0m;
        var allValid = true;

        foreach (var line in merged)
        {
            if (!products.TryGetValue(line.ProductId, out var product))
            {
                allValid = false;
                validatedLines.Add(new ValidatedCartLineDto(
                    line.ProductId,
                    null,
                    0m,
                    line.Quantity,
                    0,
                    0m,
                    false,
                    "product_not_available"));
                continue;
            }

            var productImageUrl = ResolveImageUrl(product, defaultImageUrl, _storage);

            // v0.7.0 §2.1 per-line variant resolution. A product with variants is never priced from
            // Product.Price: without a variantId the line is unpriceable (variant_required), and a
            // variantId that is foreign, cross-product or deactivated is variant_unavailable.
            if (variantsByProduct.TryGetValue(product.Id, out var productVariants))
            {
                if (line.VariantId is null)
                {
                    allValid = false;
                    validatedLines.Add(new ValidatedCartLineDto(
                        product.Id,
                        product.Name,
                        0m,
                        line.Quantity,
                        productVariants.Where(v => v.IsActive).Sum(v => v.Stock),
                        0m,
                        false,
                        "variant_required",
                        product.NameEn,
                        productImageUrl));
                    continue;
                }

                if (!variantsById.TryGetValue(line.VariantId.Value, out var variant)
                    || variant.ProductId != product.Id
                    || !variant.IsActive)
                {
                    allValid = false;
                    validatedLines.Add(new ValidatedCartLineDto(
                        product.Id,
                        product.Name,
                        0m,
                        line.Quantity,
                        variant?.Stock ?? 0,
                        0m,
                        false,
                        "variant_unavailable",
                        product.NameEn,
                        productImageUrl,
                        line.VariantId,
                        variant?.Label,
                        variant?.Image is not null
                            ? _storage.GetPublicUrl(variant.Image.StoragePath)
                            : productImageUrl));
                    continue;
                }

                var variantImageUrl = variant.Image is not null
                    ? _storage.GetPublicUrl(variant.Image.StoragePath)
                    : productImageUrl;
                var effectiveVariantPrice = VariantPricing.EffectivePrice(variant.Price, product.Price);
                var variantLineTotal = effectiveVariantPrice * line.Quantity;
                if (variant.Stock < line.Quantity)
                {
                    allValid = false;
                    validatedLines.Add(new ValidatedCartLineDto(
                        product.Id,
                        product.Name,
                        effectiveVariantPrice,
                        line.Quantity,
                        variant.Stock,
                        variantLineTotal,
                        false,
                        "insufficient_stock",
                        product.NameEn,
                        productImageUrl,
                        variant.Id,
                        variant.Label,
                        variantImageUrl));
                    continue;
                }

                subtotalAmount += variantLineTotal;
                validatedLines.Add(new ValidatedCartLineDto(
                    product.Id,
                    product.Name,
                    effectiveVariantPrice,
                    line.Quantity,
                    variant.Stock,
                    variantLineTotal,
                    true,
                    null,
                    product.NameEn,
                    productImageUrl,
                    variant.Id,
                    variant.Label,
                    variantImageUrl));
                continue;
            }

            if (line.VariantId is not null)
            {
                allValid = false;
                validatedLines.Add(new ValidatedCartLineDto(
                    product.Id,
                    product.Name,
                    0m,
                    line.Quantity,
                    product.Stock,
                    0m,
                    false,
                    "variant_not_applicable",
                    product.NameEn,
                    productImageUrl,
                    line.VariantId));
                continue;
            }

            var lineTotal = product.Price * line.Quantity;
            if (product.Stock < line.Quantity)
            {
                allValid = false;
                validatedLines.Add(new ValidatedCartLineDto(
                    product.Id,
                    product.Name,
                    product.Price,
                    line.Quantity,
                    product.Stock,
                    lineTotal,
                    false,
                    "insufficient_stock",
                    product.NameEn,
                    ResolveImageUrl(product, defaultImageUrl, _storage)));
                continue;
            }

            subtotalAmount += lineTotal;
            validatedLines.Add(new ValidatedCartLineDto(
                product.Id,
                product.Name,
                product.Price,
                line.Quantity,
                product.Stock,
                lineTotal,
                true,
                null,
                product.NameEn,
                ResolveImageUrl(product, defaultImageUrl, _storage)));
        }

        decimal shippingAmount = 0m;
        var isPayAtDestination = false;

        if (request.ShippingMethodId.HasValue)
        {
            var shippingMethod = await _db.ShippingMethods
                .AsNoTracking()
                .FirstOrDefaultAsync(
                    m => m.Id == request.ShippingMethodId.Value && m.IsActive,
                    cancellationToken)
                .ConfigureAwait(false)
                ?? throw new DomainException(
                    "shipping_method_not_found",
                    "The selected shipping method is not available.");

            isPayAtDestination = shippingMethod.IsPayAtDestination;
            shippingAmount = ComputeShippingCost(shippingMethod, subtotalAmount);
        }

        var totalAmount = subtotalAmount + shippingAmount;

        return new CartValidationResponse(
            allValid,
            subtotalAmount,
            shippingAmount,
            isPayAtDestination,
            totalAmount,
            shop.Currency,
            validatedLines);
    }

    /// <summary>
    /// True when at least one line of the server-priced cart carries a product the storefront renders as
    /// discounted (<c>(DiscountBasePrice ?? CompareAtPrice) &gt; Price</c>). Evaluated against the
    /// <see cref="Product"/> rows directly: the priced cart line intentionally exposes no price flags.
    /// </summary>
    public async Task<bool> CartContainsDiscountedProductAsync(
        IReadOnlyList<CartLineRequest> items,
        CancellationToken cancellationToken = default)
    {
        var merged = MergeLines(items);
        if (merged.Count == 0)
        {
            return false;
        }

        // v0.7.0 §2.5: a variant line is judged on its variant row, a variant-less line on its product row —
        // the base product price of a variant product is never the line the customer pays for.
        var simpleProductIds = merged
            .Where(line => line.VariantId is null)
            .Select(line => line.ProductId)
            .Distinct()
            .ToList();
        var variantIds = merged
            .Where(line => line.VariantId is not null)
            .Select(line => line.VariantId!.Value)
            .Distinct()
            .ToList();

        var query = IsInMemory() ? _db.Products : _db.Products.AsNoTracking();
        var simpleDiscounted = simpleProductIds.Count > 0 && await query
            .Where(p => simpleProductIds.Contains(p.Id) && (p.DiscountBasePrice ?? p.CompareAtPrice) > p.Price)
            .AnyAsync(cancellationToken)
            .ConfigureAwait(false);
        if (simpleDiscounted)
        {
            return true;
        }

        if (variantIds.Count == 0)
        {
            return false;
        }

        var variantQuery = IsInMemory() ? _db.ProductVariants : _db.ProductVariants.AsNoTracking();
        var productQuery = IsInMemory() ? _db.Products : _db.Products.AsNoTracking();
        return await (from variant in variantQuery
                      join product in productQuery on variant.ProductId equals product.Id
                      where variantIds.Contains(variant.Id)
                          && (variant.DiscountBasePrice ?? variant.CompareAtPrice)
                              > (variant.Price ?? product.Price)
                      select variant.Id)
            .AnyAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Places an order atomically with a mandatory <c>Idempotency-Key</c>. Resolves optional
    /// saved address snapshot, shipping method &amp; fee, payment method &amp; expiry, sequential
    /// <c>OrderNumber</c>, and automatic confirmation according to <c>Tenant.RequireOrderApproval</c>.
    /// </summary>
    public async Task<(OrderDetailDto Order, bool Created)> PlaceOrderAsync(
        PlaceOrderRequest request,
        string? idempotencyKey,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("Authenticated Telegram user is required.");

        if (string.IsNullOrWhiteSpace(idempotencyKey) || idempotencyKey.Trim().Length > MaxIdempotencyKeyLength)
        {
            throw new DomainException(
                "idempotency_key_required",
                $"Header 'Idempotency-Key' is required and must be at most {MaxIdempotencyKeyLength} characters.");
        }

        // v0.5.0: a reachable buyer phone is mandatory for every payment method (post, pay-on-delivery, card-to-card).
        // Validated here — before the customer upsert, the idempotent-replay probe, the transaction and any stock
        // write — so a rejected checkout cannot create a customer row or hold stock.
        if (string.IsNullOrWhiteSpace(request.Phone))
        {
            throw new DomainException(PhoneRules.RequiredCode, PhoneRules.RequiredMessage);
        }

        var recipientPhone = PhoneNumber.Normalize(request.Phone)
            ?? throw new DomainException(PhoneRules.InvalidCode, PhoneRules.InvalidMessage);

        var paymentMethod = ParsePaymentMethod(request.PaymentMethod);
        var normalizedKey = idempotencyKey.Trim();
        var merged = MergeLines(request.Items);
        var customer = await GetOrCreateCustomerAsync(tenantId, telegramUserId, recipientPhone, cancellationToken)
            .ConfigureAwait(false);

        var orderId = DeterministicGuid.FromOrderIdempotencyKey(tenantId, customer.Id, normalizedKey);

        // Fast-path idempotent replay.
        var existingOrder = await _db.Orders
            .AsNoTracking()
            .AnyAsync(o => o.Id == orderId && o.CustomerId == customer.Id, cancellationToken)
            .ConfigureAwait(false);

        if (existingOrder)
        {
            var existingDetail = await _orderService
                .LoadOrderDetailAsync(orderId, customer.Id, cancellationToken)
                .ConfigureAwait(false);

            return (existingDetail, false);
        }

        // Validate optional customer address snapshot (must belong to caller in this tenant).
        CustomerAddress? selectedAddress = null;
        if (request.AddressId.HasValue)
        {
            selectedAddress = await _db.CustomerAddresses
                .AsNoTracking()
                .FirstOrDefaultAsync(
                    a => a.Id == request.AddressId.Value && a.CustomerId == customer.Id,
                    cancellationToken)
                .ConfigureAwait(false)
                ?? throw new NotFoundException("address_not_found", "Selected delivery address was not found.");
        }

        // Validate optional shipping method.
        ShippingMethod? shippingMethod = null;
        if (request.ShippingMethodId.HasValue)
        {
            shippingMethod = await _db.ShippingMethods
                .AsNoTracking()
                .FirstOrDefaultAsync(
                    m => m.Id == request.ShippingMethodId.Value && m.IsActive,
                    cancellationToken)
                .ConfigureAwait(false)
                ?? throw new DomainException(
                    "shipping_method_not_found",
                    "The selected shipping method is not available.");
        }

        var isInMemory = IsInMemory();
        var transaction = isInMemory
            ? null
            : await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            var tenant = await (isInMemory ? _db.Tenants : _db.Tenants.AsNoTracking())
                .FirstAsync(t => t.Id == tenantId, cancellationToken)
                .ConfigureAwait(false);

            ValidatePaymentMethodAgainstTenant(paymentMethod, tenant);

            var productIds = merged.Select(m => m.ProductId).ToList();
            var productQuery = isInMemory ? _db.Products : _db.Products.AsNoTracking();
            var products = await productQuery
                .Where(p => productIds.Contains(p.Id) && p.IsActive)
                .ToDictionaryAsync(p => p.Id, cancellationToken)
                .ConfigureAwait(false);

            // Reject the complete cart before any stock write, including the in-memory test path.
            if (merged.Any(line => !products.ContainsKey(line.ProductId)))
            {
                throw new DomainException("product_not_available", "A product is not available in this shop.");
            }

            // v0.7.0: resolve every line against the variant rows loaded inside this transaction
            // (tracked on the in-memory path so the decrement mutates the row; set-based otherwise).
            var variantQuery = isInMemory
                ? _db.ProductVariants.Include(v => v.Options)
                : _db.ProductVariants.AsNoTracking().Include(v => v.Options);
            var placedVariants = await variantQuery
                .Where(v => productIds.Contains(v.ProductId))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            var placedVariantsById = placedVariants.ToDictionary(v => v.Id);
            var placedVariantProductIds = placedVariants.Select(v => v.ProductId).ToHashSet();

            // Checkout delivery requirements are line-scoped: a line is digital only when an enabled config
            // matches its exact (ProductId, VariantId). Never inherit a product config for a variant line.
            var configuredDigitalLines = await _db.ProductDigitalConfigs
                .AsNoTracking()
                .Where(c => c.TenantId == tenantId
                    && c.Enabled
                    && c.DeliveryType != DigitalDeliveryType.None
                    && productIds.Contains(c.ProductId))
                .Select(c => new { c.ProductId, c.VariantId })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            var digitalScopes = configuredDigitalLines
                .Select(c => (c.ProductId, c.VariantId))
                .ToHashSet();
            var hasPhysicalLine = merged.Any(line => !digitalScopes.Contains((line.ProductId, line.VariantId)));
            var requiresAddress = hasPhysicalLine && (shippingMethod?.RequiresAddress ?? true);
            if (requiresAddress && request.AddressId is null)
            {
                throw new DomainException(
                    "delivery_address_required",
                    "This shipping method requires a delivery address.");
            }

            var now = _clock.UtcNow;
            var orderItems = new List<OrderItem>(merged.Count);
            var resolvedVariants = new List<ProductVariant?>(merged.Count);
            decimal subtotalAmount = 0m;

            // Validate every line and derive the full goods subtotal before any stock write.
            foreach (var line in merged)
            {
                if (!products.TryGetValue(line.ProductId, out var product))
                {
                    throw new DomainException("product_not_available", $"Product '{line.ProductId}' is not available in this shop.");
                }

                // v0.7.0 §2.1: a variant product can only be placed as a resolved variant line —
                // Product.Price/Stock must never price or fulfil it.
                ProductVariant? variant = null;
                if (placedVariantProductIds.Contains(product.Id))
                {
                    if (line.VariantId is null)
                    {
                        throw new DomainException(
                            "variant_required",
                            $"Product '{product.Name}' has variants; select a variant for this product.");
                    }

                    if (!placedVariantsById.TryGetValue(line.VariantId.Value, out variant)
                        || variant.ProductId != product.Id
                        || !variant.IsActive)
                    {
                        throw new DomainException(
                            "variant_unavailable",
                            $"The selected variant is not available for product '{product.Name}'.");
                    }
                }
                else if (line.VariantId is not null)
                {
                    throw new DomainException(
                        "variant_not_applicable",
                        $"Product '{product.Name}' has no variants.");
                }

                resolvedVariants.Add(variant);

                if (variant is not null)
                {
                    if (variant.Stock < line.Quantity)
                    {
                        throw new DomainException("insufficient_stock", $"Insufficient stock for product '{product.Name}'.");
                    }

                    var effectiveVariantPrice = VariantPricing.EffectivePrice(variant.Price, product.Price);
                    subtotalAmount += effectiveVariantPrice * line.Quantity;
                    orderItems.Add(new OrderItem
                    {
                        TenantId = tenantId,
                        OrderId = orderId,
                        ProductId = product.Id,
                        ProductNameSnapshot = product.Name,
                        UnitPrice = effectiveVariantPrice,
                        Quantity = line.Quantity,
                        VariantId = variant.Id,
                        VariantLabelSnapshot = variant.Label,
                        VariantSkuSnapshot = variant.Sku,
                        VariantOptionsSnapshotJson = JsonSerializer.Serialize(
                            variant.Options
                                .OrderBy(o => o.SortOrder)
                                .ThenBy(o => o.Name)
                                .Select(o => new OrderItemVariantOptionDto(
                                    o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.UnitCode))
                                .ToList(),
                            _json),
                        CreatedAt = now,
                        UpdatedAt = now,
                    });
                    continue;
                }

                if (product.Stock < line.Quantity)
                {
                    throw new DomainException("insufficient_stock", $"Insufficient stock for product '{product.Name}'.");
                }

                subtotalAmount += product.Price * line.Quantity;
                orderItems.Add(new OrderItem
                {
                    TenantId = tenantId,
                    OrderId = orderId,
                    ProductId = product.Id,
                    ProductNameSnapshot = product.Name,
                    UnitPrice = product.Price,
                    Quantity = line.Quantity,
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }

            Coupon? appliedCoupon = null;
            var couponDiscountAmount = 0m;
            // Whitespace in a submitted code is refused outright; an empty value simply means "no coupon".
            // Codes are case-sensitive, so the lookup is exact ordinal equality against the stored value.
            CouponRequestRules.EnsureCodeHasNoWhitespace(request.CouponCode);
            var couponCode = string.IsNullOrEmpty(request.CouponCode) ? null : request.CouponCode;
            if (couponCode is not null)
            {
                appliedCoupon = await _db.Coupons
                    .FirstOrDefaultAsync(c => c.TenantId == tenantId && c.Code == couponCode, cancellationToken)
                    .ConfigureAwait(false);
                CouponPricing.EnsureEligible(appliedCoupon, subtotalAmount, now);
                // Buyer conditions run before the usage claim and before any stock write: a rejected
                // coupon must not consume its usage limit or decrement stock.
                await CouponEligibility.EnsureCustomerHasTagAsync(_db, appliedCoupon!, customer.Id, cancellationToken).ConfigureAwait(false);
                // v0.7.0 §2.5: judge each priced line on the row it was priced from — the resolved variant
                // for a variant line, the product for a simple line (resolvedVariants is parallel to merged).
                var cartHasDiscountedProduct = merged
                    .Select((line, index) => CouponEligibility.IsDiscountedLine(products[line.ProductId], resolvedVariants[index]))
                    .Any(discounted => discounted);
                CouponEligibility.EnsureDiscountedProductsAllowed(appliedCoupon!, cartHasDiscountedProduct);
                couponDiscountAmount = CouponPricing.CalculateDiscount(appliedCoupon!, subtotalAmount);

                if (isInMemory)
                {
                    if (!appliedCoupon!.IsActive || (appliedCoupon.UsageLimit.HasValue && appliedCoupon.UsedCount >= appliedCoupon.UsageLimit.Value))
                    {
                        throw new DomainException("coupon_usage_limit_reached", "Coupon usage limit has been reached.");
                    }

                    appliedCoupon.UsedCount++;
                    appliedCoupon.UpdatedAt = now;
                }
                else
                {
                    var claimed = await _db.Coupons
                        .Where(c => c.Id == appliedCoupon!.Id && c.TenantId == tenantId &&
                            c.Code == appliedCoupon.Code && c.IsActive == appliedCoupon.IsActive &&
                            c.StartsAt == appliedCoupon.StartsAt && c.ExpiresAt == appliedCoupon.ExpiresAt &&
                            c.MinOrderAmount == appliedCoupon.MinOrderAmount &&
                            c.Type == appliedCoupon.Type && c.Value == appliedCoupon.Value &&
                            c.MaxDiscountAmount == appliedCoupon.MaxDiscountAmount &&
                            c.UsageLimit == appliedCoupon.UsageLimit &&
                            (!c.UsageLimit.HasValue || c.UsedCount < c.UsageLimit.Value))
                        .ExecuteUpdateAsync(setters => setters
                            .SetProperty(c => c.UsedCount, c => c.UsedCount + 1)
                            .SetProperty(c => c.UpdatedAt, now), cancellationToken)
                        .ConfigureAwait(false);
                    if (claimed != 1)
                    {
                        var currentCoupon = await _db.Coupons
                            .AsNoTracking()
                            .FirstOrDefaultAsync(c => c.Id == appliedCoupon!.Id && c.TenantId == tenantId, cancellationToken)
                            .ConfigureAwait(false);
                        CouponPricing.EnsureEligible(currentCoupon, subtotalAmount, _clock.UtcNow);
                        throw new DomainException(
                            "concurrency_conflict",
                            "Coupon changed during checkout; please retry.");
                    }
                }
            }

            // Coupon claim is the serialization point; only after it succeeds may stock be written.
            // v0.8.3: one product may appear on several lines (e.g. two variants of the same product); the
            // channel caption reflects the live product, so defer its single bump/enqueue to the product's
            // LAST line — after every line's stock write — instead of bumping the stale in-between state.
            var lastLineIndexByProduct = new Dictionary<Guid, int>();
            for (var i = 0; i < merged.Count; i++)
            {
                lastLineIndexByProduct[merged[i].ProductId] = i;
            }

            for (var lineIndex = 0; lineIndex < merged.Count; lineIndex++)
            {
                var line = merged[lineIndex];
                var product = products[line.ProductId];
                var resolvedVariant = resolvedVariants[lineIndex];
                var skipChannelSync = lastLineIndexByProduct[line.ProductId] != lineIndex;

                if (resolvedVariant is not null)
                {
                    // v0.7.0 §2.1: the conditional atomic decrement on the VARIANT row, copying the
                    // product-row shape below. Product.Stock is never written for a variant product.
                    var previousVariantStock = resolvedVariant.Stock;
                    if (isInMemory)
                    {
                        resolvedVariant.Stock -= line.Quantity;
                        resolvedVariant.UpdatedAt = now;
                    }
                    else
                    {
                        var variantAffected = await _db.ProductVariants
                            .Where(v => v.Id == resolvedVariant.Id && v.TenantId == tenantId && v.IsActive && v.Stock >= line.Quantity)
                            .ExecuteUpdateAsync(setters => setters
                                .SetProperty(v => v.Stock, v => v.Stock - line.Quantity)
                                .SetProperty(v => v.UpdatedAt, now), cancellationToken)
                            .ConfigureAwait(false);
                        if (variantAffected == 0)
                        {
                            throw new DomainException("insufficient_stock", $"Insufficient stock for product '{product.Name}'.");
                        }
                    }

                    await _stockLifecycle
                        .TrackChangeAsync(
                            line.ProductId,
                            previousVariantStock,
                            previousVariantStock - line.Quantity,
                            StockMovementSource.OrderPlaced,
                            cancellationToken,
                            variantId: resolvedVariant.Id,
                            skipChannelSync: skipChannelSync)
                        .ConfigureAwait(false);
                    continue;
                }

                var previousStock = product.Stock;
                if (isInMemory)
                {
                    product.Stock -= line.Quantity;
                    product.UpdatedAt = now;
                }
                else
                {
                    var affected = await _db.Products
                        .Where(p => p.Id == line.ProductId && p.TenantId == tenantId && p.IsActive && p.Stock >= line.Quantity)
                        .ExecuteUpdateAsync(setters => setters
                            .SetProperty(p => p.Stock, p => p.Stock - line.Quantity)
                            .SetProperty(p => p.UpdatedAt, now), cancellationToken)
                        .ConfigureAwait(false);
                    if (affected == 0)
                    {
                        throw new DomainException("insufficient_stock", $"Insufficient stock for product '{product.Name}'.");
                    }
                }

                // v0.6.0 §4: the shared hook runs in this same transaction, so a sale that drains the last units
                // raises the seller's out-of-stock alert atomically with the order, and a 0 → >0 restore wakes the
                // waiting customers.
                await _stockLifecycle
                    .TrackChangeAsync(
                        line.ProductId,
                        previousStock,
                        previousStock - line.Quantity,
                        StockMovementSource.OrderPlaced,
                        cancellationToken,
                        skipChannelSync: skipChannelSync)
                    .ConfigureAwait(false);
            }


            // Allocate sequential per-tenant OrderNumber atomically inside the transaction.
            int orderNumber;
            if (isInMemory)
            {
                orderNumber = tenant.NextOrderNumber;
                tenant.NextOrderNumber = orderNumber + 1;
            }
            else
            {
                await _db.Tenants
                    .Where(t => t.Id == tenantId)
                    .ExecuteUpdateAsync(
                        setters => setters.SetProperty(t => t.NextOrderNumber, t => t.NextOrderNumber + 1),
                        cancellationToken)
                    .ConfigureAwait(false);

                var nextValue = await _db.Tenants
                    .AsNoTracking()
                    .Where(t => t.Id == tenantId)
                    .Select(t => t.NextOrderNumber)
                    .FirstAsync(cancellationToken)
                    .ConfigureAwait(false);

                orderNumber = nextValue - 1;
            }

            var shippingAmount = shippingMethod is null
                ? 0m
                : ComputeShippingCost(shippingMethod, subtotalAmount);
            var totalAmount = Math.Max(0m, subtotalAmount - couponDiscountAmount + shippingAmount);

            var paymentStatus = paymentMethod == PaymentMethod.CardToCard
                ? PaymentStatus.AwaitingReceipt
                : PaymentStatus.NotRequired;

            // v0.5.0: a card-to-card order never expires. The buyer pays, uploads the receipt and the order waits in
            // the merchant's review queue — an unpaid one is cancelled by the merchant, not by a clock. There is
            // therefore no deadline to compute for any payment method.
            DateTimeOffset? paymentExpiresAt = null;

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

            var order = new Order
            {
                Id = orderId,
                TenantId = tenantId,
                CustomerId = customer.Id,
                OrderNumber = orderNumber,
                SubtotalAmount = subtotalAmount,
                ShippingAmount = shippingAmount,
                TotalAmount = totalAmount,
                CouponId = appliedCoupon?.Id,
                CouponCode = couponCode,
                CouponDiscountAmount = couponDiscountAmount,
                Currency = tenant.Currency,
                ShippingMethodId = shippingMethod?.Id,
                ShippingMethodNameSnapshot = shippingMethod?.Name,
                IsShippingPayAtDestination = shippingMethod?.IsPayAtDestination ?? false,
                RecipientName = selectedAddress?.RecipientName,
                // v0.5.0: the phone is required and canonical. A saved address phone wins when it is itself a valid
                // Iranian mobile, so a merchant's own label survives; a legacy/invalid stored one falls back to the
                // canonical number the buyer just confirmed.
                RecipientPhone = PhoneNumber.Normalize(selectedAddress?.Phone) ?? recipientPhone,
                ShippingProvince = selectedAddress?.Province,
                ShippingCity = selectedAddress?.City,
                ShippingAddressSnapshot = selectedAddress is null ? null : FormatAddressSnapshot(selectedAddress),
                ShippingPostalCode = selectedAddress?.PostalCode,
                PaymentMethod = paymentMethod,
                PaymentStatus = paymentStatus,
                PaymentExpiresAt = paymentExpiresAt,
                Note = request.Note?.Trim(),
                PlacedAt = now,
                CreatedAt = now,
                UpdatedAt = now,
            };

            _db.OrderStatusHistories.Add(new OrderStatusHistory
            {
                TenantId = tenantId,
                OrderId = orderId,
                FromStatus = null,
                ToStatus = OrderStatus.Pending,
                ActorUserId = _currentUser.UserId,
                ActorRole = "Customer",
                Reason = null,
                OccurredAt = now,
                CreatedAt = now,
                UpdatedAt = now,
            });

            // Auto-confirm non-card-to-card orders when the shop does not require manual approval.
            if (paymentMethod != PaymentMethod.CardToCard && !tenant.RequireOrderApproval)
            {
                order.TransitionTo(OrderStatus.Confirmed);

                var confirmTimestamp = now.AddMilliseconds(1);
                _db.OrderStatusHistories.Add(new OrderStatusHistory
                {
                    TenantId = tenantId,
                    OrderId = orderId,
                    FromStatus = OrderStatus.Pending,
                    ToStatus = OrderStatus.Confirmed,
                    ActorUserId = null,
                    ActorRole = "System",
                    Reason = "auto_confirmed",
                    OccurredAt = confirmTimestamp,
                    CreatedAt = confirmTimestamp,
                    UpdatedAt = confirmTimestamp,
                });
            }

            _db.Orders.Add(order);
            _db.OrderItems.AddRange(orderItems);

            // Stock ledger: one row per ordered line, tagged with the order that consumed it. Inserted here
            // because the order number is only allocated above; still the same transaction (v0.3.0-b7 §1.4).
            // Keyed by (product, variant): two lines of one product on different variants must not collide.
            var stockAfterByLine = new Dictionary<(Guid ProductId, Guid? VariantId), int>();
            if (isInMemory)
            {
                for (var lineIndex = 0; lineIndex < merged.Count; lineIndex++)
                {
                    var line = merged[lineIndex];
                    stockAfterByLine[(line.ProductId, line.VariantId)] =
                        resolvedVariants[lineIndex]?.Stock ?? products[line.ProductId].Stock;
                }
            }
            else
            {
                var variantLessProductIds = merged
                    .Where(l => l.VariantId is null)
                    .Select(l => l.ProductId)
                    .Distinct()
                    .ToList();
                if (variantLessProductIds.Count > 0)
                {
                    var stockAfterByProduct = await _db.Products
                        .AsNoTracking()
                        .Where(p => p.TenantId == tenantId && variantLessProductIds.Contains(p.Id))
                        .Select(p => new { p.Id, p.Stock })
                        .ToDictionaryAsync(x => x.Id, x => x.Stock, cancellationToken)
                        .ConfigureAwait(false);
                    foreach (var productId in variantLessProductIds)
                    {
                        stockAfterByLine[(productId, null)] = stockAfterByProduct[productId];
                    }
                }

                var orderedVariantIds = resolvedVariants
                    .Where(v => v is not null)
                    .Select(v => v!.Id)
                    .ToList();
                if (orderedVariantIds.Count > 0)
                {
                    var stockAfterByVariant = await _db.ProductVariants
                        .AsNoTracking()
                        .Where(v => v.TenantId == tenantId && orderedVariantIds.Contains(v.Id))
                        .Select(v => new { v.Id, v.Stock })
                        .ToDictionaryAsync(x => x.Id, x => x.Stock, cancellationToken)
                        .ConfigureAwait(false);
                    foreach (var variantId in orderedVariantIds)
                    {
                        var ownerId = placedVariantsById[variantId].ProductId;
                        stockAfterByLine[(ownerId, variantId)] = stockAfterByVariant[variantId];
                    }
                }
            }

            foreach (var line in merged)
            {
                StockLedger.Add(_db, StockLedger.Record(
                    tenantId,
                    line.ProductId,
                    -line.Quantity,
                    stockAfterByLine[(line.ProductId, line.VariantId)],
                    StockMovementSource.OrderPlaced,
                    now,
                    orderId: orderId,
                    orderNumber: orderNumber,
                    variantId: line.VariantId));
            }

            var payload = new OrderPlacedOutboxPayload(
                orderId,
                orderNumber,
                tenantId,
                tenant.Name,
                tenant.Slug,
                tenant.DefaultLanguage,
                order.Currency,
                totalAmount,
                orderItems.Sum(i => i.Quantity),
                telegramUserId,
                customer.DisplayName,
                merchantTelegramIds,
                shippingMethod?.Name,
                paymentMethod.ToString(),
                now);

            _db.OutboxMessages.Add(new OutboxMessage
            {
                Type = OutboxEventTypes.OrderPlaced,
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
        catch (DbUpdateException)
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
                await transaction.DisposeAsync().ConfigureAwait(false);
                transaction = null;
            }

            // Concurrent race on the exact same Idempotency-Key: return the committed order.
            var committed = await _db.Orders
                .AsNoTracking()
                .AnyAsync(o => o.Id == orderId && o.CustomerId == customer.Id, cancellationToken)
                .ConfigureAwait(false);

            if (committed)
            {
                var replay = await _orderService
                    .LoadOrderDetailAsync(orderId, customer.Id, cancellationToken)
                    .ConfigureAwait(false);

                return (replay, false);
            }

            throw;
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }

        var detail = await _orderService
            .LoadOrderDetailAsync(orderId, customer.Id, cancellationToken)
            .ConfigureAwait(false);

        return (detail, true);
    }

    public async Task<PagedResult<OrderSummaryDto>> ListMyOrdersAsync(
        int? page,
        int? pageSize,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("Authenticated Telegram user is required.");

        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);

        var customerId = await _db.Customers
            .AsNoTracking()
            .Where(c => c.TelegramUserId == telegramUserId)
            .Select(c => (Guid?)c.Id)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (!customerId.HasValue)
        {
            return new PagedResult<OrderSummaryDto>([], 0, normalizedPage, normalizedSize);
        }

        var query = _db.Orders
            .AsNoTracking()
            .Where(o => o.CustomerId == customerId.Value);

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

    public async Task<OrderDetailDto> GetMyOrderAsync(
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        _ = RequireTenantId();
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("Authenticated Telegram user is required.");

        var customerId = await _db.Customers
            .AsNoTracking()
            .Where(c => c.TelegramUserId == telegramUserId)
            .Select(c => (Guid?)c.Id)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("order_not_found", $"Order '{orderId}' was not found.");

        var detail = await _orderService
            .LoadOrderDetailAsync(orderId, customerId, cancellationToken)
            .ConfigureAwait(false);

        // Endpoint 21: the codes are only ever attached here — the buyer's own order, a real customer row, and only
        // Delivered rows (this call also completes anything still pending, which is the post-payment safety net).
        if (_digitalDelivery is null)
        {
            return detail;
        }

        var deliveries = await _digitalDelivery
            .GetBuyerDeliveriesAsync(orderId, customerId, cancellationToken)
            .ConfigureAwait(false);

        return detail with { DigitalDeliveries = deliveries };
    }

    private async Task<Customer> GetOrCreateCustomerAsync(
        Guid tenantId,
        long telegramUserId,
        string? phone,
        CancellationToken cancellationToken)
    {
        var user = await _db.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.TelegramUserId == telegramUserId, cancellationToken)
            .ConfigureAwait(false);

        var displayName = user is null
            ? null
            : string.Join(" ", new[] { user.FirstName, user.LastName }.Where(s => !string.IsNullOrWhiteSpace(s)));
        var normalizedDisplayName = string.IsNullOrWhiteSpace(displayName) ? null : displayName;
        var normalizedUsername = TelegramUsernameHelper.Normalize(user?.Username);

        var customer = await _db.Customers
            .FirstOrDefaultAsync(c => c.TelegramUserId == telegramUserId, cancellationToken)
            .ConfigureAwait(false);

        var now = _clock.UtcNow;

        if (customer is not null)
        {
            var modified = false;

            if (!string.IsNullOrWhiteSpace(phone) && !string.Equals(customer.Phone, phone.Trim(), StringComparison.Ordinal))
            {
                customer.Phone = phone.Trim();
                modified = true;
            }

            if (user is not null && !string.Equals(customer.TelegramUsername, normalizedUsername, StringComparison.Ordinal))
            {
                customer.TelegramUsername = normalizedUsername;
                modified = true;
            }

            if (string.IsNullOrWhiteSpace(customer.DisplayName) && normalizedDisplayName is not null)
            {
                customer.DisplayName = normalizedDisplayName;
                modified = true;
            }

            // v0.6.0-contract §2.11: placing an order proves the buyer still talks to the bot, so a campaign 403 must not
            // suppress their marketing messages forever.
            if (customer.IsBotBlocked)
            {
                customer.IsBotBlocked = false;
                modified = true;
            }

            if (modified)
            {
                customer.UpdatedAt = now;
                await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            }

            return customer;
        }

        customer = new Customer
        {
            TenantId = tenantId,
            TelegramUserId = telegramUserId,
            TelegramUsername = normalizedUsername,
            DisplayName = normalizedDisplayName,
            Phone = string.IsNullOrWhiteSpace(phone) ? null : phone.Trim(),
            CreatedAt = now,
            UpdatedAt = now,
        };

        _db.Customers.Add(customer);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return customer;
    }

    /// <summary>
    /// Rejects a negative bound or an inverted range before any query is built, so the API answers
    /// 400 <c>invalid_price_range</c> instead of silently returning an empty catalogue.
    /// </summary>
    private static void EnsureValidPriceRange(decimal? minPrice, decimal? maxPrice)
    {
        if (minPrice is < 0 || maxPrice is < 0)
        {
            throw new DomainException(
                "invalid_price_range",
                "minPrice and maxPrice must not be negative.");
        }

        if (minPrice.HasValue && maxPrice.HasValue && minPrice.Value > maxPrice.Value)
        {
            throw new DomainException(
                "invalid_price_range",
                "minPrice must not be greater than maxPrice.");
        }
    }

    private static decimal ComputeShippingCost(ShippingMethod method, decimal subtotalAmount)
    {
        if (method.IsPayAtDestination)
        {
            return 0m;
        }

        if (method.FreeAboveAmount.HasValue && subtotalAmount >= method.FreeAboveAmount.Value)
        {
            return 0m;
        }

        return method.Price;
    }

    private static PaymentMethod ParsePaymentMethod(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return PaymentMethod.None;
        }

        if (!Enum.TryParse<PaymentMethod>(raw.Trim(), ignoreCase: true, out var parsed))
        {
            throw new DomainException("invalid_payment_method", $"Unknown payment method '{raw}'.");
        }

        return parsed;
    }

    private static void ValidatePaymentMethodAgainstTenant(PaymentMethod method, Tenant tenant)
    {
        if (method == PaymentMethod.CardToCard &&
            (!tenant.EnableCardToCard || string.IsNullOrWhiteSpace(tenant.CardNumber)))
        {
            throw new DomainException(
                "payment_method_not_enabled",
                "Card-to-card payment is not enabled for this shop.");
        }

        if (method == PaymentMethod.PayOnDelivery && !tenant.EnablePayOnDelivery)
        {
            throw new DomainException(
                "payment_method_not_enabled",
                "Pay-on-delivery is not enabled for this shop.");
        }
    }

    private static string FormatAddressSnapshot(CustomerAddress address)
    {
        var parts = new List<string> { address.Province, address.City, address.AddressLine };
        if (!string.IsNullOrWhiteSpace(address.Plaque))
        {
            parts.Add($"پلاک {address.Plaque}");
        }

        if (!string.IsNullOrWhiteSpace(address.Unit))
        {
            parts.Add($"واحد {address.Unit}");
        }

        return string.Join("، ", parts);
    }

    private static List<CartLineRequest> MergeLines(IReadOnlyList<CartLineRequest> items) =>
        items
            .GroupBy(i => (i.ProductId, i.VariantId))
            .Select(g => new CartLineRequest(g.Key.ProductId, g.Sum(x => x.Quantity), g.Key.VariantId))
            .OrderBy(i => i.ProductId)
            .ThenBy(i => i.VariantId)
            .ToList();

    private Guid RequireTenantId() =>
        _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidOperationException("StorefrontService ran without a resolved storefront tenant.");

    private bool IsInMemory() =>
        string.Equals(_db.Database.ProviderName, "Microsoft.EntityFrameworkCore.InMemory", StringComparison.Ordinal);
}
