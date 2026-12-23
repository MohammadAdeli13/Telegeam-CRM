using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Product CRUD and stock management (contract v1.2 §4.3). Stock changes are applied with a
/// single conditional set-based statement so two concurrent adjustments can never drive the
/// stock below zero (§3.3): the guard lives in the <c>WHERE</c> clause, not in application code.
/// </summary>
/// <remarks>
/// The SKU is unique inside one shop (partial unique index <c>UX_Products_Sku</c>): the
/// friendly pre-check returns <c>409 sku_taken</c>, and the same code is produced when the index
/// itself wins a race. <c>CostPrice</c>, <c>Sku</c> and the specification sheet are merchant-only —
/// no storefront DTO carries them.
/// </remarks>
public sealed class ProductService : MerchantServiceBase
{
    /// <summary>SQLSTATE PostgreSQL raises for a unique-constraint violation.</summary>
    internal const string UniqueViolationSqlState = "23505";

    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ChannelCaptionSyncService? _channelCaptionSync;
    private readonly IStockLifecycleService _stockLifecycle;
    private readonly ProductAttributeValueService _attributeValues;

    public ProductService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks,
        IStockLifecycleService stockLifecycle,
        ChannelCaptionSyncService? channelCaptionSync = null,
        ProductAttributeValueService? attributeValues = null)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
        _miniAppLinks = miniAppLinks;
        _channelCaptionSync = channelCaptionSync;
        _stockLifecycle = stockLifecycle;
        _attributeValues = attributeValues ?? new ProductAttributeValueService(db);
    }

    /// <summary>
    /// Filtered, sorted, paged back-office catalogue. <paramref name="sortBy"/> is one of
    /// <c>newest</c> (default), <c>price_asc</c>, <c>price_desc</c>, <c>name</c>; anything else is
    /// rejected with <c>invalid_sort_by</c>. <paramref name="lowStockBelow"/> selects products with
    /// <c>0 &lt; Stock &lt;= lowStockBelow</c> (out-of-stock rows are never "low stock").
    /// </summary>
    /// <remarks>
    /// <paramref name="categoryId"/> selects the whole subtree of that category, not only the
    /// products filed directly under it. <paramref name="globalCategoryId"/> (v0.11.0 §6.1) filters
    /// by the subtree of a shared global taxonomy node; an unknown id is 404
    /// <c>global_category_not_found</c>.
    /// </remarks>
    public async Task<PagedResult<ProductDto>> ListAsync(
        int? page,
        int? pageSize,
        Guid? categoryId,
        string? q,
        bool? isActive,
        string? sortBy = null,
        bool? onSaleOnly = null,
        int? lowStockBelow = null,
        Guid? globalCategoryId = null,
        CancellationToken cancellationToken = default)
    {
        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);
        var normalizedSort = sortBy?.Trim().ToLowerInvariant();

        var query = Db.Products.AsNoTracking();

        if (categoryId.HasValue)
        {
            // Contract §1.5: the merchant list filter stays **exact-match** — the panel's chips name one
            // category each, and the back office wants that category's stock and prices, not a subtree
            // roll-up. Only the storefront expands a category into its descendants.
            query = query.Where(p => p.CategoryId == categoryId.Value);
        }

        if (globalCategoryId.HasValue)
        {
            // v0.11.0 §6.1: the global taxonomy filter DOES expand to the subtree (mirrors the
            // storefront and merchant order list); unknown id -> 404 global_category_not_found.
            var taxonomyExists = await Db.GlobalCategories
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
                .SubtreeIdsAsync(Db.GlobalCategories, globalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false);
            query = query.Where(p => p.GlobalCategoryId != null && globalSubtreeIds.Contains(p.GlobalCategoryId.Value));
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

        // Same expression as the storefront list: the captured bulk-discount base takes
        // precedence over the legacy compare-at value, so the «only discounted» filter
        // also matches bulk-discounted products whose CompareAtPrice is still null.
        if (onSaleOnly == true)
        {
            query = query.Where(p => (p.DiscountBasePrice ?? p.CompareAtPrice) > p.Price);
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

        var shop = await GetShopAsync(cancellationToken).ConfigureAwait(false);

        // v0.6.0 §4: one grouped COUNT for the whole page — never a query per row.
        var waiterCounts = await BackInStockWaiterCountsAsync(
                products.Select(p => p.Id).ToList(), cancellationToken)
            .ConfigureAwait(false);

        // PR-1 corrective F3: one grouped variant read for the whole page carries the derived
        // effective price/stock (§1.5) for variant products; plain products stay absent (null).
        var effectiveValues = await EffectiveValuesAsync(
                products.Select(p => p.Id).ToList(), cancellationToken)
            .ConfigureAwait(false);

        // v0.10.0 §4.2: one batched read for the whole page carries the taxonomy link path and the
        // structured value rows (never a query per row).
        var structured = await LoadStructuredProjectionsAsync(products, cancellationToken)
            .ConfigureAwait(false);

        return new PagedResult<ProductDto>(
            products
                .Select(p => ToDto(
                    p,
                    shop,
                    waiterCounts.GetValueOrDefault(p.Id),
                    effectiveValues.TryGetValue(p.Id, out var effective) ? effective.EffectivePrice : null,
                    effectiveValues.TryGetValue(p.Id, out var effectiveStock) ? effectiveStock.EffectiveStock : null,
                    structured.GetValueOrDefault(p.Id)))
                .ToList(),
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

        var waiterCounts = await BackInStockWaiterCountsAsync([product.Id], cancellationToken)
            .ConfigureAwait(false);
        var effective = await EffectiveValueAsync(id, cancellationToken).ConfigureAwait(false);
        var structured = await LoadStructuredProjectionsAsync([product], cancellationToken)
            .ConfigureAwait(false);

        return ToDto(
            product,
            await GetShopAsync(cancellationToken).ConfigureAwait(false),
            waiterCounts.GetValueOrDefault(product.Id),
            effective?.EffectivePrice,
            effective?.EffectiveStock,
            structured.GetValueOrDefault(product.Id));
    }

    public async Task<ProductDto> CreateAsync(
        CreateProductRequest request,
        CancellationToken cancellationToken = default)
    {
        if (request.CategoryId.HasValue)
        {
            await EnsureCategoryExistsAsync(request.CategoryId.Value, cancellationToken).ConfigureAwait(false);
        }

        EnsureValidCompareAtPrice(request.Price, request.CompareAtPrice);
        var specifications = await ValidateSpecificationsAsync(
            request.CategoryId, request.Specifications, cancellationToken).ConfigureAwait(false);

        // v0.11.0 §0 (PR-1, locked): `globalCategoryId` is additive-optional on create — omitted links the
        // new product to the locked `other-products` catch-all leaf (server-side default, not a shim);
        // present is accepted and leaf-validated (invalid_global_category_id / global_category_not_found
        // / global_category_not_selectable). Required-on-create lands in PR-3.
        var leaf = request.GlobalCategoryId.HasValue
            ? await _attributeValues
                .ResolveLeafAsync(request.GlobalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false)
            : await _attributeValues
                .ResolveOtherProductsLeafAsync(cancellationToken)
                .ConfigureAwait(false);

        IReadOnlyList<ProductAttributeValue> validatedValues = [];
        if (request.StructuredAttributeValues is not null)
        {
            validatedValues = await _attributeValues.BuildValidatedValuesAsync(
                    TenantId, Guid.Empty, leaf.Id, request.StructuredAttributeValues, cancellationToken)
                .ConfigureAwait(false);
        }

        // v0.11.0 §3.3: merchant-authored free-form specifications are legal only under an allow-custom
        // leaf; validated before any row is tracked so a failure never writes a partial product.
        var validatedCustomSpecs = ProductCustomSpecificationService.BuildValidatedRows(
            TenantId, Guid.Empty, leaf, request.CustomSpecifications);

        var sku = NormalizeSku(request.Sku);
        if (sku is not null)
        {
            await EnsureSkuIsFreeAsync(sku, excludingId: null, cancellationToken).ConfigureAwait(false);
        }

        var now = Clock.UtcNow;
        var product = new Product
        {
            TenantId = TenantId,
            CategoryId = request.CategoryId,
            GlobalCategoryId = leaf.Id,
            Name = request.Name.Trim(),
            NameEn = request.NameEn?.Trim(),
            Description = request.Description,
            Price = request.Price,
            CompareAtPrice = request.CompareAtPrice,
            CostPrice = request.CostPrice,
            Sku = sku,
            SpecificationsJson = ProductSpecifications.Serialize(specifications),
            Stock = request.Stock,
            IsActive = request.IsActive ?? true,
            CreatedAt = now,
            UpdatedAt = now,
        };

        Db.Products.Add(product);
        foreach (var value in validatedValues)
        {
            value.ProductId = product.Id;
            Db.ProductAttributeValues.Add(value);
        }

        foreach (var specification in validatedCustomSpecs)
        {
            specification.ProductId = product.Id;
            Db.ProductCustomSpecifications.Add(specification);
        }

        await SaveChangesTranslatingSkuRaceAsync(cancellationToken).ConfigureAwait(false);

        var createdStructured = await LoadStructuredProjectionsAsync([product], cancellationToken)
            .ConfigureAwait(false);
        return ToDto(
            product,
            await GetShopAsync(cancellationToken).ConfigureAwait(false),
            structured: createdStructured.GetValueOrDefault(product.Id));
    }

    public async Task<ProductDto> UpdateAsync(
        Guid id,
        UpdateProductRequest request,
        CancellationToken cancellationToken = default)
    {
        var product = await Db.Products
            .Include(p => p.Images)
            // v0.8.3: a variant product's caption is composed from the variant rows, so they ride along for the
            // caption-sync queue below.
            .Include(p => p.Variants)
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

        // v0.10.0 §3.1-3.2 (PATCH semantics, v0.11.0 §6.2):
        //  - globalCategoryId omitted        -> link unchanged;
        //  - globalCategoryId present + null -> 422 invalid_global_category_id (the column is NOT NULL
        //                                       after M1.5; a product can never be unlinked);
        //  - globalCategoryId present + id   -> must resolve to a selectable childless leaf (404/422 otherwise);
        //  - structuredAttributeValues present (incl. []) -> full replace-set validation;
        //  - structuredAttributeValues omitted + leaf changed -> drop now-invalid rows atomically.
        var targetGlobalCategoryId = product.GlobalCategoryId ?? Guid.Empty;
        var globalLeafChanged = false;
        ProductAttributeValueService.LeafInfo? resolvedTargetLeaf = null;
        if (request.GlobalCategoryIdSpecified)
        {
            if (!request.GlobalCategoryId.HasValue)
            {
                throw new DomainException(
                    "invalid_global_category_id",
                    "globalCategoryId cannot be cleared: every product is linked to a global taxonomy leaf.",
                    new Dictionary<string, object?> { ["globalCategoryId"] = null });
            }

            resolvedTargetLeaf = await _attributeValues
                .ResolveLeafAsync(request.GlobalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false);
            targetGlobalCategoryId = resolvedTargetLeaf.Id;
            globalLeafChanged = targetGlobalCategoryId != product.GlobalCategoryId;
        }

        IReadOnlyList<ProductAttributeValue>? validatedValues = null;
        if (request.StructuredAttributeValuesSpecified)
        {
            // PATCH empty is an explicit clear, not an attempt to submit a partially populated
            // leaf value set; required-attribute checks apply to non-empty submissions only.
            validatedValues = request.StructuredAttributeValues is { Count: 0 }
                ? []
                : await _attributeValues.BuildValidatedValuesAsync(
                        TenantId, product.Id, targetGlobalCategoryId, request.StructuredAttributeValues, cancellationToken)
                    .ConfigureAwait(false);
        }

        // v0.11.0 §3.6: relinking to a leaf that does not allow custom attributes makes every stored
        // row illegal, so the rows are cleared whether the payload supplies them or omits them.
        // An unchanged leaf, or a leaf that allows custom rows, keeps the PATCH semantics (omitted =
        // untouched, [] = clear, list = replace).
        var clearStaleCustomSpecs = false;
        if (globalLeafChanged)
        {
            resolvedTargetLeaf ??= await _attributeValues
                .ResolveLeafAsync(targetGlobalCategoryId, cancellationToken)
                .ConfigureAwait(false);
            clearStaleCustomSpecs = !resolvedTargetLeaf.AllowCustomAttributes;
        }

        // v0.11.0 §3.3: customSpecifications omitted -> unchanged; [] -> clear all; supplied list ->
        // validate against the (possibly newly linked) leaf, then delete-and-reinsert.
        IReadOnlyList<ProductCustomSpecification>? validatedCustomSpecs = null;
        if (request.CustomSpecificationsSpecified)
        {
            var targetLeaf = resolvedTargetLeaf
                ?? await _attributeValues
                    .ResolveLeafAsync(targetGlobalCategoryId, cancellationToken)
                    .ConfigureAwait(false);
            validatedCustomSpecs = ProductCustomSpecificationService.BuildValidatedRows(
                TenantId, product.Id, targetLeaf, request.CustomSpecifications);
        }

        // Channel-visible content before the patch (v0.4.0-contract §5.1, extended by v0.8.3): a title, price,
        // compare-at price, specification line, description or visibility change advances the channel revision —
        // a category, SKU or image edit must not. (An inactive product renders as «ناموجود», see IsSoldOut.)
        var channelContent = (
            product.Name,
            product.Description,
            product.Price,
            product.CompareAtPrice,
            product.SpecificationsJson,
            product.IsActive);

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

        if (request.ClearCostPrice == true)
        {
            product.CostPrice = null;
        }
        else if (request.CostPrice.HasValue)
        {
            product.CostPrice = request.CostPrice.Value;
        }

        if (request.ClearSku == true)
        {
            product.Sku = null;
        }
        else if (request.Sku is not null)
        {
            var sku = NormalizeSku(request.Sku);
            if (!string.Equals(sku, product.Sku, StringComparison.Ordinal))
            {
                if (sku is not null)
                {
                    await EnsureSkuIsFreeAsync(sku, id, cancellationToken).ConfigureAwait(false);
                }

                product.Sku = sku;
            }
        }

        // List PATCH semantics: an omitted list leaves the sheet untouched, an empty list clears it.
        if (request.Specifications is not null)
        {
            var specifications = await ValidateSpecificationsAsync(
                product.CategoryId, request.Specifications, cancellationToken).ConfigureAwait(false);
            product.SpecificationsJson = ProductSpecifications.Serialize(specifications);
        }

        IReadOnlyList<CaptionSpecificationRow>? previousCaptionSpecs = null;
        if (globalLeafChanged ||
            request.StructuredAttributeValuesSpecified ||
            request.CustomSpecificationsSpecified ||
            clearStaleCustomSpecs)
        {
            previousCaptionSpecs = await ProductCaptionSpecifications
                .LoadAsync(Db, product, cancellationToken)
                .ConfigureAwait(false);
        }

        if (request.GlobalCategoryIdSpecified)
        {
            product.GlobalCategoryId = targetGlobalCategoryId;
        }

        if (request.StructuredAttributeValuesSpecified || globalLeafChanged)
        {
            var existingValues = await _attributeValues
                .LoadForProductAsync(product.Id, cancellationToken)
                .ConfigureAwait(false);
            var desiredValues = validatedValues
                ?? await _attributeValues
                    .KeepLeafValidAsync(existingValues, targetGlobalCategoryId, cancellationToken)
                    .ConfigureAwait(false);
            _attributeValues.Replace(existingValues, desiredValues);
        }

        if (validatedCustomSpecs is not null || clearStaleCustomSpecs)
        {
            var existingCustomSpecs = await Db.ProductCustomSpecifications
                .Where(s => s.ProductId == product.Id)
                .OrderBy(s => s.Position)
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            foreach (var row in existingCustomSpecs)
            {
                Db.ProductCustomSpecifications.Remove(row);
            }

            foreach (var row in validatedCustomSpecs ?? [])
            {
                Db.ProductCustomSpecifications.Add(row);
            }
        }

        if (request.IsActive.HasValue)
        {
            product.IsActive = request.IsActive.Value;
        }

        var channelContentChanged =
            !string.Equals(channelContent.Name, product.Name, StringComparison.Ordinal) ||
            !string.Equals(channelContent.Description, product.Description, StringComparison.Ordinal) ||
            channelContent.Price != product.Price ||
            channelContent.CompareAtPrice != product.CompareAtPrice ||
            SpecificationsChanged(channelContent.SpecificationsJson, product.SpecificationsJson) ||
            channelContent.IsActive != product.IsActive;

        product.UpdatedAt = Clock.UtcNow;
        await SaveChangesTranslatingSkuRaceAsync(cancellationToken).ConfigureAwait(false);

        // §4.6: the caption rows live in ProductAttributeValues / ProductCustomSpecifications, so the
        // before/after comparison has to run AFTER the save — an EF query issued before SaveChanges
        // still reads the pre-edit rows and would miss a specification-only edit.
        if (previousCaptionSpecs is not null)
        {
            var nextCaptionSpecs = await ProductCaptionSpecifications
                .LoadAsync(Db, product, cancellationToken)
                .ConfigureAwait(false);
            channelContentChanged = channelContentChanged ||
                !previousCaptionSpecs.SequenceEqual(nextCaptionSpecs);
        }

        if (channelContentChanged)
        {
            if (_channelCaptionSync is not null)
            {
                await _channelCaptionSync.BumpAsync(product, cancellationToken).ConfigureAwait(false);
            }
            else
            {
                product.ChannelRevision++;
            }

            await SaveChangesTranslatingSkuRaceAsync(cancellationToken).ConfigureAwait(false);
        }

        // PR-1 corrective F3: a variant product's update response carries the derived display values
        // (min active price / sum of active stocks) alongside the untouched base Price/Stock; a plain
        // product's stays byte-identical (both fields omitted).
        var effective = await EffectiveValueAsync(id, cancellationToken).ConfigureAwait(false);
        var updatedStructured = await LoadStructuredProjectionsAsync([product], cancellationToken)
            .ConfigureAwait(false);

        return ToDto(
            product,
            await GetShopAsync(cancellationToken).ConfigureAwait(false),
            effectivePrice: effective?.EffectivePrice,
            effectiveStock: effective?.EffectiveStock,
            structured: updatedStructured.GetValueOrDefault(product.Id));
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
        var isInMemory = Db.Database.ProviderName?.Contains("InMemory", StringComparison.Ordinal) == true;
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            // v0.7.0 §2.9/brief S2: a product with variants has no product-level stock — its stock lives on
            // the variant rows (edited through the variant API). Reject before the conditional update so
            // Product.Stock can never move for such a product; a missing/foreign product has no variants
            // under the tenant filter and keeps the existing 404/409 split below.
            var hasVariants = await Db.ProductVariants
                .AnyAsync(v => v.ProductId == id, cancellationToken)
                .ConfigureAwait(false);
            if (hasVariants)
            {
                throw new DomainException(
                    "variant_stock_managed",
                    "This product's stock is managed by its variants; adjust the variant stock instead.");
            }

            // v0.9.0 Axis 1 §1.5: when the product-level digital config syncs stock with its code pool, the
            // pool owns the number — a manual adjustment would silently drift the ledger from the code count.
            var digitalConfig = await Db.ProductDigitalConfigs
                .AsNoTracking()
                .Where(c => c.ProductId == id && c.VariantId == null)
                .Select(c => new { c.SyncStockWithCodePool })
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);
            if (digitalConfig?.SyncStockWithCodePool == true)
            {
                throw new DomainException(
                    "stock_managed_by_code_pool",
                    "This product's stock is managed by its digital code pool; direct stock adjust is forbidden.");
            }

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

            // Same transaction as the update: the ledger can never disagree with Products.Stock.
            StockLedger.Add(Db, StockLedger.Record(
                tenantId,
                id,
                delta,
                stock,
                StockMovementSource.ManualAdjustment,
                Clock.UtcNow,
                request.Reason));

            // v0.6.0 §4: one shared hook owns the 0 → >0 back-in-stock trigger and the low-stock /
            // out-of-stock seller state machine. `stock - delta` is the measured value, because the
            // set-based UPDATE above bypassed the change tracker.
            // v0.8.3: the same hook now also owns the single channel revision bump + caption update for a stock
            // change (the card shows availability), so there is exactly one bump per adjustment.
            await _stockLifecycle
                .TrackChangeAsync(id, stock - delta, stock, StockMovementSource.ManualAdjustment, cancellationToken)
                .ConfigureAwait(false);

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }

            return new StockAdjustResult(id, stock, delta);
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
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
    }

    /// <summary>
    /// Paged stock ledger of one product (v0.3.0-b7 §1.4), newest first.
    /// </summary>
    /// <param name="id">Product id, scoped to the caller's tenant.</param>
    /// <param name="page">1-based page number.</param>
    /// <param name="pageSize">Page size; clamped by <see cref="Paging"/>.</param>
    /// <param name="filter"><c>all</c> (default), <c>manual</c> or <c>orders</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <exception cref="NotFoundException">The product is missing or belongs to another tenant.</exception>
    /// <exception cref="DomainException"><c>400 invalid_stock_filter</c> for an unknown filter value.</exception>
    public async Task<StockHistoryDto> GetStockHistoryAsync(
        Guid id,
        int? page,
        int? pageSize,
        string? filter,
        CancellationToken cancellationToken = default)
    {
        var normalizedFilter = filter?.Trim().ToLowerInvariant();
        var applyFilter = normalizedFilter switch
        {
            null or "" or "all" => (Func<IQueryable<StockMovement>, IQueryable<StockMovement>>)(q => q),
            "manual" => q => q.Where(m => m.Source == StockMovementSource.ManualAdjustment),
            "orders" => q => q.Where(m =>
                m.Source == StockMovementSource.OrderPlaced ||
                m.Source == StockMovementSource.OrderCancelled ||
                m.Source == StockMovementSource.OrderExpired),
            _ => throw new DomainException(
                "invalid_stock_filter",
                $"Unknown stock history filter '{filter}'; expected all, manual or orders."),
        };

        var tenantId = TenantId;
        var exists = await Db.Products
            .AnyAsync(p => p.Id == id && p.TenantId == tenantId, cancellationToken)
            .ConfigureAwait(false);
        if (!exists)
        {
            throw NotFound(id);
        }

        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);
        var query = applyFilter(Db.StockMovements
            .AsNoTracking()
            .Include(m => m.Variant)
            .Where(m => m.TenantId == tenantId && m.ProductId == id));

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var items = await query
            .OrderByDescending(m => m.CreatedAtUtc)
            .ThenByDescending(m => m.Id)
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .Select(m => new StockMovementDto(
                m.Id,
                m.CreatedAtUtc,
                m.Delta,
                m.StockBefore,
                m.StockAfter,
                m.Source.ToString(),
                m.Reason,
                m.OrderId,
                m.OrderNumber,
                m.VariantId,
                m.Variant!.Label))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return new StockHistoryDto(items, total, normalizedPage, normalizedSize);
    }

    /// <summary>
    /// Shop-wide values the product projection needs: the slug for the Mini App deep link and the
    /// default placeholder image shown when a product has no images at all.
    /// </summary>
    private async Task<ShopProjection> GetShopAsync(CancellationToken cancellationToken)
    {
        var tenantId = TenantId;
        var shop = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Slug, t.DefaultProductImageStoragePath })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var defaultImageUrl = string.IsNullOrWhiteSpace(shop?.DefaultProductImageStoragePath)
            ? null
            : _storage.GetPublicUrl(shop!.DefaultProductImageStoragePath!);

        return new ShopProjection(shop?.Slug, defaultImageUrl);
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

    /// <summary>
    /// Validates the merchant's sheet against the effective (inherited) category template
    /// (ADR-0009 §2.3): blank rows are dropped, text rows need a non-empty value, and a choice row's
    /// selections must be a subset of the matched definition's options. Order is preserved exactly.
    /// </summary>
    private async Task<IReadOnlyList<ProductSpecificationDto>> ValidateSpecificationsAsync(
        Guid? categoryId,
        IReadOnlyList<ProductSpecificationDto>? specifications,
        CancellationToken cancellationToken)
    {
        if (specifications is null || specifications.Count == 0)
        {
            return [];
        }

        var definitions = await LoadEffectiveTemplateAsync(categoryId, cancellationToken).ConfigureAwait(false);
        var byKey = new Dictionary<string, CategorySpecificationDefinitionDto>(StringComparer.OrdinalIgnoreCase);
        foreach (var definition in definitions)
        {
            byKey[definition.Key.Trim()] = definition;
        }

        var rows = new List<ProductSpecificationDto>(specifications.Count);
        foreach (var specification in specifications)
        {
            if (specification is null || string.IsNullOrWhiteSpace(specification.Key))
            {
                // An empty suggestion row is omitted, never a validation error.
                continue;
            }

            var key = specification.Key.Trim();
            var selected = (specification.Values ?? [])
                .Where(value => !string.IsNullOrWhiteSpace(value))
                .Select(value => value.Trim())
                .ToList();

            // Tolerate a client that sent only the display string for a choice row.
            if (selected.Count == 0 && !string.IsNullOrWhiteSpace(specification.Value))
            {
                selected.AddRange(specification.Value.Split('،', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Where(value => value.Length != 0));
            }

            byKey.TryGetValue(key, out var definition);
            var isChoice = definition is not null &&
                string.Equals(definition.Type, CategorySpecificationTemplate.ChoiceType, StringComparison.OrdinalIgnoreCase);

            if (!isChoice)
            {
                var value = string.IsNullOrWhiteSpace(specification.Value)
                    ? string.Join("، ", selected)
                    : specification.Value.Trim();
                if (value.Length == 0)
                {
                    throw new DomainException(
                        "spec_value_required",
                        $"The specification '{key}' needs a value.",
                        new Dictionary<string, object?> { ["key"] = key });
                }

                rows.Add(new ProductSpecificationDto(key, value));
                continue;
            }

            if (selected.Count == 0)
            {
                // A choice row with zero selections is an empty suggestion (ADR-0009 §2.3).
                continue;
            }

            var canonical = new List<string>(selected.Count);
            foreach (var option in selected)
            {
                var match = definition!.Options.FirstOrDefault(
                    candidate => string.Equals(candidate.Trim(), option, StringComparison.OrdinalIgnoreCase));
                if (match is null)
                {
                    throw new DomainException(
                        "spec_option_invalid",
                        $"'{option}' is not an option of '{definition.Key}'.",
                        new Dictionary<string, object?> { ["key"] = definition.Key, ["option"] = option });
                }

                var trimmed = match.Trim();
                if (!canonical.Contains(trimmed, StringComparer.Ordinal))
                {
                    canonical.Add(trimmed);
                }
            }

            rows.Add(new ProductSpecificationDto(
                definition!.Key.Trim(),
                string.Join("، ", canonical),
                canonical));
        }

        return rows;
    }

    /// <summary>Root → own definitions of <paramref name="categoryId"/>, with the same cycle/depth guard as the panel read.</summary>
    /// <remarks>
    /// PR-1b: <paramref name="categoryId"/> is the optional legacy tenant category — a product that carries
    /// no tenant category simply has no template chain to inherit from (empty definition set), so the
    /// generic row rules in <see cref="ValidateSpecificationsAsync"/> still apply.
    /// </remarks>
    private async Task<IReadOnlyList<CategorySpecificationDefinitionDto>> LoadEffectiveTemplateAsync(
        Guid? categoryId,
        CancellationToken cancellationToken)
    {
        if (categoryId is not { } rootCategoryId)
        {
            return [];
        }

        var chain = new List<IReadOnlyList<CategorySpecificationDefinitionDto>>();
        var visited = new HashSet<Guid>();
        Guid? currentId = rootCategoryId;

        for (var hops = 0; currentId.HasValue && hops < 8; hops++)
        {
            if (!visited.Add(currentId.Value))
            {
                break;
            }

            var category = await Db.Categories
                .AsNoTracking()
                .Where(c => c.Id == currentId.Value)
                .Select(c => new { c.ParentCategoryId, c.SpecificationTemplateJson })
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);

            if (category is null)
            {
                break;
            }

            chain.Add(CategorySpecificationTemplate.Deserialize(category.SpecificationTemplateJson));
            currentId = category.ParentCategoryId;
        }

        chain.Reverse();
        return CategorySpecificationTemplate.Merge(chain);
    }

    /// <summary>
    /// Friendly pre-check for the duplicate SKU; the unique index still guards the race. A product SKU
    /// must also never collide with a variant SKU (v0.7.0 §1.3, both directions of <c>409 sku_taken</c>) —
    /// the variant side is pre-checked in <see cref="ProductVariantService"/> and index-guarded by
    /// <c>UX_ProductVariants_Sku</c>.
    /// </summary>
    private async Task EnsureSkuIsFreeAsync(string sku, Guid? excludingId, CancellationToken cancellationToken)
    {
        var taken = await Db.Products
            .AnyAsync(
                p => p.Sku == sku && (excludingId == null || p.Id != excludingId),
                cancellationToken)
            .ConfigureAwait(false);

        var takenByVariant = await Db.ProductVariants
            .AnyAsync(v => v.Sku == sku, cancellationToken)
            .ConfigureAwait(false);

        if (taken || takenByVariant)
        {
            throw SkuTaken(sku);
        }
    }

    /// <summary>
    /// Commits the write, mapping a lost race on <c>UX_Products_Sku</c> to the same
    /// <c>409 sku_taken</c> the pre-check produces. The check mirrors
    /// <c>IsTenantsSlugRace</c>: only a <c>unique_violation</c> (23505) raised while a
    /// <see cref="Product"/> is pending is relabelled; any other unique violation — e.g. the
    /// partial index on product images — must keep surfacing as an unhandled error.
    /// </summary>
    private async Task SaveChangesTranslatingSkuRaceAsync(CancellationToken cancellationToken)
    {
        try
        {
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (IsProductsSkuRace(exception))
        {
            throw SkuTaken(sku: null);
        }
        catch (DbUpdateException exception) when (IsProductAttributeValueConflict(exception))
        {
            // Lost race on UX_ProductAttributeValues_Product_Attribute (23505): one value per
            // (product, global attribute), deterministic 409 per §4.4.
            throw new DomainException(
                "product_attribute_value_conflict",
                "Each global specification attribute may hold at most one value per product.");
        }
    }

    /// <summary>
    /// Recognises a lost race on <c>UX_ProductAttributeValues_Product_Attribute</c>. Npgsql is not
    /// referenced by the Application layer, so the constraint name is matched on the exception text
    /// (the SQLSTATE alone would also catch unrelated unique indexes).
    /// </summary>
    private static bool IsProductAttributeValueConflict(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: UniqueViolationSqlState } inner
        && inner.Message.Contains("UX_ProductAttributeValues_Product_Attribute", StringComparison.Ordinal);

    private static bool IsProductsSkuRace(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: UniqueViolationSqlState }
        && exception.Entries.Any(entry => entry.Entity is Product
            && entry.State is EntityState.Added or EntityState.Modified);

    private static DomainException SkuTaken(string? sku) =>
        sku is null
            ? new DomainException(
                "sku_taken",
                "The SKU is already used by another product in this shop.")
            : new DomainException(
                "sku_taken",
                $"The SKU '{sku}' is already used by another product in this shop.");

    /// <summary>
    /// Trims a SKU, treats a blank one as "not set", and stores it uppercase so the plain unique
    /// index <c>UX_Products_Sku</c> is effectively case-insensitive (contract §2.3).
    /// </summary>
    private static string? NormalizeSku(string? sku) =>
        string.IsNullOrWhiteSpace(sku) ? null : sku.Trim().ToUpperInvariant();

    private static NotFoundException NotFound(Guid id) =>
        new("product_not_found", $"Product '{id}' was not found.");

    /// <summary>
    /// True when a specification edit is visible in the channel post (ADR-0020 D1 / triage 1.3.c).
    /// </summary>
    /// <remarks>
    /// The caption renders the sheet in the merchant's stored order, so the comparison is on the rendered lines and
    /// is order-sensitive: a reorder reorders the post and must advance the revision, while a whitespace-only or
    /// re-encoded-but-identical sheet must not. Both sides start from a canonical <c>SpecificationsJson</c>
    /// (<see cref="ProductSpecifications.Serialize"/> trims and drops empties), so normalisation happens before the
    /// comparison rather than inside it.
    /// </remarks>
    private static bool SpecificationsChanged(string? beforeJson, string? afterJson)
    {
        if (string.Equals(beforeJson, afterJson, StringComparison.Ordinal))
        {
            return false;
        }

        var before = ProductSpecifications.Deserialize(beforeJson);
        var after = ProductSpecifications.Deserialize(afterJson);
        if (before.Count != after.Count)
        {
            return true;
        }

        for (var index = 0; index < before.Count; index++)
        {
            if (!string.Equals(
                    ChannelPostCaption.SpecLine(before[index]),
                    ChannelPostCaption.SpecLine(after[index]),
                    StringComparison.Ordinal))
            {
                return true;
            }
        }

        return false;
    }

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

    private ProductDto ToDto(
        Product p,
        ShopProjection shop,
        int backInStockWaiterCount = 0,
        decimal? effectivePrice = null,
        int? effectiveStock = null,
        ProductStructuredProjection? structured = null)
    {
        var primary = p.Images
            .OrderByDescending(i => i.IsPrimary)
            .ThenBy(i => i.SortOrder)
            .FirstOrDefault();

        var structuredValues = structured is { Values.Count: > 0 } ? structured.Values : null;

        return new ProductDto(
            p.Id,
            // PR-1b: legacy tenant-category response field kept non-nullable (`Guid.Empty` when NULL)
            // so the untouched frontend stays wire-compatible; deleted in PR-3.
            p.CategoryId ?? Guid.Empty,
            p.Name,
            p.NameEn,
            p.Description,
            p.Price,
            p.CompareAtPrice,
            p.Stock,
            p.IsActive,
            primary is null ? shop.DefaultProductImageUrl : _storage.GetPublicUrl(primary.StoragePath),
            p.CreatedAt,
            p.UpdatedAt,
            ProductShortId.Encode(p.Id),
            _miniAppLinks.BuildProductLink(shop.Slug, p.Id),
            p.Sku,
            p.CostPrice,
            ProductSpecifications.Deserialize(p.SpecificationsJson),
            p.GlobalCategoryId ?? Guid.Empty,
            p.DiscountBasePrice,
            backInStockWaiterCount,
            effectivePrice,
            effectiveStock,
            structured?.PathFa,
            structuredValues is not null,
            structuredValues,
            structured?.Slug ?? string.Empty,
            structured?.AllowCustomAttributes ?? false,
            structured?.CustomSpecifications ?? []);
    }

    /// <summary>Per-product taxonomy projection carried into <see cref="ToDto"/> (v0.11.0 §6.2).</summary>
    private sealed record ProductStructuredProjection(
        string? PathFa,
        string Slug,
        bool AllowCustomAttributes,
        IReadOnlyList<StructuredAttributeValueDto> Values,
        IReadOnlyList<ProductCustomSpecificationRowDto> CustomSpecifications);

    /// <summary>
    /// Batched read for a product page: the linked leaf's <c>PathFa</c>/<c>Slug</c>/<c>AllowCustomAttributes</c>,
    /// the structured value rows joined to their live attribute code/sort-order, and the merchant custom
    /// specification rows (tenant rows stay behind the global query filter; the reference tables are
    /// non-tenant <c>AsNoTracking</c> reads). One query per table, never one per product.
    /// </summary>
    private async Task<Dictionary<Guid, ProductStructuredProjection>> LoadStructuredProjectionsAsync(
        List<Product> products,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<Guid, ProductStructuredProjection>(products.Count);
        if (products.Count == 0)
        {
            return result;
        }

        var productIds = products.Select(p => p.Id).ToList();
        var leafIds = products
            .Select(p => p.GlobalCategoryId)
            .Distinct()
            .ToList();

        var leavesById = new Dictionary<Guid, (string PathFa, string Slug, bool AllowCustomAttributes)>();
        if (leafIds.Count > 0)
        {
            var leaves = await Db.GlobalCategories
                .AsNoTracking()
                .Where(c => leafIds.Contains(c.Id))
                .Select(c => new { c.Id, c.PathFa, c.Slug, c.AllowCustomAttributes })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            leavesById = leaves.ToDictionary(c => c.Id, c => (c.PathFa, c.Slug, c.AllowCustomAttributes));
        }

        var customSpecRows = await Db.ProductCustomSpecifications
            .AsNoTracking()
            .Where(s => productIds.Contains(s.ProductId))
            .Select(s => new { s.ProductId, s.Title, s.Value, s.Position })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var customSpecsByProduct = customSpecRows
            .GroupBy(s => s.ProductId)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<ProductCustomSpecificationRowDto>)group
                    .OrderBy(s => s.Position)
                    .Select(s => new ProductCustomSpecificationRowDto(s.Title, s.Value, s.Position))
                    .ToList());

        var storedValues = await Db.ProductAttributeValues
            .AsNoTracking()
            .Where(v => productIds.Contains(v.ProductId))
            .Select(v => new
            {
                v.ProductId,
                v.AttributeId,
                v.DataType,
                v.TextValue,
                v.NumberValue,
                v.BooleanValue,
                v.OptionCode,
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var attributeIds = storedValues.Select(v => v.AttributeId).Distinct().ToList();
        var attributesById = new Dictionary<Guid, (string Code, int SortOrder, Guid CategoryId)>();
        if (attributeIds.Count > 0)
        {
            var attributes = await Db.GlobalCategoryAttributes
                .AsNoTracking()
                .Where(a => attributeIds.Contains(a.Id))
                .Select(a => new { a.Id, a.Code, a.SortOrder, a.CategoryId })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            attributesById = attributes.ToDictionary(
                a => a.Id,
                a => (a.Code, a.SortOrder, a.CategoryId));
        }

        var valuesByProduct = storedValues
            .GroupBy(v => v.ProductId)
            .ToDictionary(group => group.Key, group => group.ToList());

        foreach (var product in products)
        {
            (string PathFa, string Slug, bool AllowCustomAttributes) leaf = default;
            if (product.GlobalCategoryId is { } ownLeafId)
            {
                leaf = leavesById.GetValueOrDefault(ownLeafId);
            }

            var values = new List<(int SortOrder, StructuredAttributeValueDto Value)>();
            if (valuesByProduct.TryGetValue(product.Id, out var rows))
            {
                foreach (var row in rows)
                {
                    // A row is only surfaced when its attribute still belongs to the product's leaf.
                    if (!attributesById.TryGetValue(row.AttributeId, out var attribute)
                        || attribute.CategoryId != product.GlobalCategoryId)
                    {
                        continue;
                    }

                    var isCustomSelect = row.DataType == "select" && row.OptionCode is null;
                    values.Add((
                        attribute.SortOrder,
                        new StructuredAttributeValueDto(
                            attribute.Code,
                            row.DataType,
                            isCustomSelect ? null : row.TextValue,
                            row.NumberValue,
                            row.BooleanValue,
                            row.OptionCode,
                            isCustomSelect ? row.TextValue : null)));
                }
            }

            var ordered = values
                .OrderBy(v => v.SortOrder)
                .ThenBy(v => v.Value.AttributeCode, StringComparer.Ordinal)
                .Select(v => v.Value)
                .ToList();
            result[product.Id] = new ProductStructuredProjection(
                leaf.PathFa,
                leaf.Slug ?? string.Empty,
                leaf.AllowCustomAttributes,
                ordered,
                customSpecsByProduct.GetValueOrDefault(product.Id) ?? []);
        }

        return result;
    }

    /// <summary>One product's derived display values (§1.5), or <c>null</c> when it has no variant rows.</summary>
    private async Task<EffectiveValue?> EffectiveValueAsync(Guid productId, CancellationToken cancellationToken)
    {
        var values = await EffectiveValuesAsync([productId], cancellationToken).ConfigureAwait(false);
        return values.TryGetValue(productId, out var value) ? value : null;
    }

    /// <summary>
    /// Derived display values per variant product (PR-1 corrective F3, §1.5): minimum active variant
    /// price and sum of active variant stocks — minimum over <em>all</em> variants when none is active
    /// (stock then sums to 0). Products without variant rows are absent from the map, so their DTO
    /// fields stay null and serialize omitted. One query for a whole page, never a per-row lookup.
    /// </summary>
    private async Task<Dictionary<Guid, EffectiveValue>> EffectiveValuesAsync(
        List<Guid> productIds,
        CancellationToken cancellationToken)
    {
        if (productIds.Count == 0)
        {
            return [];
        }

        var rows = await Db.ProductVariants
            .AsNoTracking()
            .Where(v => productIds.Contains(v.ProductId))
            .Select(v => new { v.ProductId, v.Price, v.Stock, v.IsActive })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return rows
            .GroupBy(row => row.ProductId)
            .ToDictionary(
                group => group.Key,
                group =>
                {
                    var all = group.ToList();
                    var active = all.Where(row => row.IsActive).ToList();
                    // v0.9.0 axis 2: variants with a NULL Price inherit the product base price, so the
                    // effective minimum is taken over EffectivePrice = variant.Price ?? product.Price.
                    var productPrice = Db.Products
                        .Where(p => p.Id == group.Key)
                        .Select(p => p.Price)
                        .First();
                    return new EffectiveValue(
                        (active.Count > 0 ? active : all).Min(row => row.Price ?? productPrice),
                        active.Sum(row => row.Stock));
                });
    }

    private sealed record EffectiveValue(decimal EffectivePrice, int EffectiveStock);

    /// <summary>
    /// Pending «notify me when back in stock» waiters per product (v0.6.0 §4), counted for a whole page in one
    /// grouped query. Only pending rows count: a customer who was already notified is no longer waiting.
    /// </summary>
    private async Task<Dictionary<Guid, int>> BackInStockWaiterCountsAsync(
        List<Guid> productIds,
        CancellationToken cancellationToken)
    {
        if (productIds.Count == 0)
        {
            return [];
        }

        var rows = await Db.BackInStockSubscriptions
            .AsNoTracking()
            .Where(s => s.NotifiedAtUtc == null && productIds.Contains(s.ProductId))
            .GroupBy(s => s.ProductId)
            .Select(g => new { ProductId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return rows.ToDictionary(row => row.ProductId, row => row.Count);
    }

    /// <summary>Shop-wide projection values, resolved once per request.</summary>
    private sealed record ShopProjection(string? Slug, string? DefaultProductImageUrl);
}
