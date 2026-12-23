using System.Data.Common;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Taxonomy;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Domain.Variants;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Merchant back-office management of a product's variants (v0.7.0 §1, §3.1): list/create/update/delete,
/// reorder and activate/deactivate. The tenant always comes from <see cref="MerchantServiceBase.TenantId"/>
/// and the global tenant query filter confines every read/write to it.
/// </summary>
/// <remarks>
/// <para>
/// Guards, all enforced here before any write: the 100-variant cap (<c>422 variant_limit_exceeded</c>), the
/// 5-option cap (<c>422 variant_option_limit_exceeded</c>), duplicate option names
/// (<c>422 duplicate_option_name</c>), a duplicate option combination on the same product
/// (<c>422 duplicate_option_combination</c>), duplicate taxonomy attribute codes
/// (<c>409 attribute_code_taken</c>), SKU collisions against both <see cref="Product.Sku"/> and other
/// variant SKUs (<c>409 sku_taken</c>), image ownership resolved without an existence oracle
/// (<c>404 product_image_not_found</c> / <c>422 variant_image_not_owned</c>), the last-active-variant guard
/// (<c>422 last_active_variant</c>) and the hard-delete guards (<c>409 variant_in_use</c>).
/// </para>
/// <para>
/// Product <see cref="Product.Price"/>/<see cref="Product.Stock"/> are never mutated here — they are derived
/// display values once variants exist (§1.5); the storefront/order/stock services own that derivation.
/// Every mutation bumps <see cref="Product.ChannelRevision"/> and queues at most one caption update,
/// mirroring <see cref="ProductService"/>.
/// </para>
/// <para>
/// PR-1 corrective F1: every merchant variant stock write (create with non-zero initial stock, update
/// that changes <see cref="ProductVariant.Stock"/>, and the variant stock-adjust endpoint) goes through
/// <see cref="IStockLifecycleService.TrackChangeAsync"/> with the variant id, inside the same transaction
/// as the stock write, so a <c>StockMovements</c> ledger row, the dual-level low-stock transitions and
/// the outbox alerts fire exactly like a product-level stock move. Reorder moves no stock and therefore
/// owes no ledger/lifecycle write.
/// </para>
/// </remarks>
public sealed class ProductVariantService : MerchantServiceBase
{
    /// <summary>Hard cap of variant rows per product (v0.7.0 §1.5).</summary>
    public const int MaxVariantsPerProduct = 100;

    /// <summary>Hard cap of items in one bulk create request (§3.1 axis 3).</summary>
    public const int MaxBulkVariantsPerRequest = 100;

    /// <summary>Hard cap of option axes per variant (v0.7.0 §1.2).</summary>
    public const int MaxOptionsPerVariant = 5;

    private const string _uniqueViolationSqlState = "23505";

    private readonly IFileStorageService _storage;
    private readonly ChannelCaptionSyncService? _channelCaptionSync;
    private readonly IStockLifecycleService _stockLifecycle;

    public ProductVariantService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IFileStorageService storage,
        IStockLifecycleService stockLifecycle,
        ChannelCaptionSyncService? channelCaptionSync = null)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
        _channelCaptionSync = channelCaptionSync;
        _stockLifecycle = stockLifecycle;
    }

    /// <summary>All variants of one product in display order, with pending back-in-stock counts.</summary>
    public async Task<IReadOnlyList<ProductVariantDto>> ListAsync(Guid productId, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: false, cancellationToken).ConfigureAwait(false);
        var defaultImageUrl = await GetDefaultImageUrlAsync(cancellationToken).ConfigureAwait(false);

        var variants = await Db.ProductVariants
            .AsNoTracking()
            .Include(v => v.Options)
            .Include(v => v.Image)
            .Where(v => v.ProductId == productId)
            .OrderBy(v => v.SortOrder)
            .ThenBy(v => v.CreatedAt)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var waiterCounts = await GetWaiterCountsAsync(
            variants.Select(v => v.Id).ToList(), cancellationToken).ConfigureAwait(false);

        var variantConfigMap = await Db.ProductDigitalConfigs
            .AsNoTracking()
            .Where(c => variants.Select(v => v.Id).Contains(c.VariantId!.Value))
            .Select(c => new { c.VariantId, c.Enabled, c.SyncStockWithCodePool })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var configByVariant = variantConfigMap
            .ToDictionary(c => c.VariantId!.Value, c => (c.Enabled, c.SyncStockWithCodePool));

        return variants
            .Select(v =>
            {
                var (enabled, sync) = configByVariant.TryGetValue(v.Id, out var cfg) ? cfg : (false, true);
                return ToDto(v, product, defaultImageUrl, waiterCounts.GetValueOrDefault(v.Id), enabled, sync);
            })
            .ToList();
    }

    /// <summary>Creates one variant (201). See the class remarks for the guard catalogue and its codes.</summary>
    public async Task<ProductVariantDto> CreateAsync(Guid productId, UpsertProductVariantRequest request, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);

        var siblings = await Db.ProductVariants
            .AsNoTracking()
            .Where(v => v.ProductId == productId)
            .Select(v => new { v.Id, v.SortOrder, v.IsActive })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (siblings.Count >= MaxVariantsPerProduct)
        {
            throw new DomainException(
                "variant_limit_exceeded",
                $"A product may have at most {MaxVariantsPerProduct} variants.");
        }

        var options = request.PresetAxes == true
            ? await ResolvePresetOptionsAsync(product, ToPresetInputs(request.Options), cancellationToken).ConfigureAwait(false)
            : NormalizeOptions(request.Options);
        await EnsureCombinationIsFreeAsync(productId, options, excludeVariantId: null, cancellationToken).ConfigureAwait(false);

        var sku = NormalizeSku(request.Sku);
        if (sku is not null)
        {
            await EnsureSkuIsFreeAsync(sku, excludeVariantId: null, cancellationToken).ConfigureAwait(false);
        }

        var imageId = request.ClearImage == true
            ? null
            : await ResolveOwnedImageIdAsync(productId, request.ImageId, cancellationToken).ConfigureAwait(false);

        var isActive = request.IsActive ?? true;
        if (product.IsActive && !isActive && !siblings.Any(s => s.IsActive))
        {
            // Creating the first (hence only) variant inactive would strand an active product with
            // variants but nothing purchasable — the all-inactive corner is reachable only by
            // deactivating the product itself (§1.5).
            throw LastActiveVariant();
        }

        EnsureCompareAtPriceIsValid(request.Price ?? product.Price, request.CompareAtPrice);

        var label = ResolveLabel(request.Label, options, fallback: null)
            ?? throw new DomainException(
                "variant_label_required",
                "A variant label is required when it has no options to derive one from.");

        var variant = new ProductVariant
        {
            TenantId = TenantId,
            ProductId = productId,
            Label = label,
            Sku = sku,
            Price = request.Price,
            CompareAtPrice = request.CompareAtPrice,
            CostPrice = request.CostPrice,
            Stock = request.Stock,
            IsActive = isActive,
            SortOrder = request.SortOrder ?? (siblings.Count == 0 ? 0 : siblings.Max(s => s.SortOrder) + 1),
            ImageId = imageId,
            Options = options
                .Select((row, index) => new ProductVariantOption
                {
                    TenantId = TenantId,
                    Name = row.Name,
                    Value = row.Value,
                    AttributeCode = row.AttributeCode,
                    OptionValueCode = row.OptionValueCode,
                    UnitCode = row.UnitCode,
                    SortOrder = row.SortOrder ?? index,
                })
                .ToList(),
        };

        Db.ProductVariants.Add(variant);
        await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);

        // PR-1 corrective F1: a non-zero initial stock is a real stock move (0 -> request.Stock) and must
        // land in the ledger and run the lifecycle machine like every other writer. The variant row is
        // saved first inside one transaction because TrackChangeAsync re-derives the aggregate from the
        // database; the ledger row, any alert-state change and the outbox rows then commit with it.
        var isInMemory = IsInMemory();
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await SaveChangesTranslatingRacesAsync(cancellationToken).ConfigureAwait(false);
            await TrackVariantStockChangeAsync(
                productId, variant.Id, previousStock: 0, newStock: request.Stock, reason: null, cancellationToken)
                .ConfigureAwait(false);
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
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

        var created = await ReloadForDtoAsync(productId, variant.Id, cancellationToken).ConfigureAwait(false);
        return created;
    }

    /// <summary>
    /// Atomically creates up to 100 variants in a single transaction (§3.1 axis 3).
    /// Throws 409 duplicate_variant_options when two items share the same option combination,
    /// 409 sku_taken when any SKU collides with an existing product/variant SKU or another item in the batch.
    /// Supports Price = null (inherits the product price). Bumps ChannelRevision once and enqueues one
    /// outbox row for the whole batch.
    /// </summary>
    public async Task<IReadOnlyList<ProductVariantDto>> CreateBulkAsync(
        Guid productId,
        BulkCreateVariantsRequest request,
        CancellationToken cancellationToken = default)
    {
        if (request.Variants is null || request.Variants.Count == 0)
        {
            throw new DomainException("validation_error", "At least one variant is required.");
        }

        var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);
        var siblings = await Db.ProductVariants
            .AsNoTracking()
            .Where(v => v.ProductId == productId)
            .Select(v => new { v.Id, v.Sku, v.SortOrder, Options = v.Options.Select(o => new { o.Name, o.Value }).ToList() })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (request.Variants.Count > MaxBulkVariantsPerRequest || siblings.Count + request.Variants.Count > MaxVariantsPerProduct)
        {
            throw new DomainException(
                "variant_limit_exceeded",
                $"A product may have at most {MaxBulkVariantsPerRequest} variants (already {siblings.Count}).");
        }

        var seenCombinations = new HashSet<string>();
        var seenSkus = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var sku in siblings.Where(s => s.Sku is not null).Select(s => s.Sku!))
        {
            seenSkus.Add(sku);
        }

        var normalizedItems = new List<(CreateProductVariantRequest Raw, IReadOnlyList<NormalizedOption> Options, string? Sku, string Label)>();
        foreach (var item in request.Variants)
        {
            IReadOnlyList<NormalizedOption> options;
            if (request.PresetAxes == true || item.PresetAxes == true)
            {
                var presetInputs = item.Options?
                    .Select(o => new PresetOptionInput(o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.OptionCode, o.SortOrder))
                    .ToList();
                options = await ResolvePresetOptionsAsync(product, presetInputs, cancellationToken).ConfigureAwait(false);
            }
            else
            {
                var optionRequests = item.Options is null
                    ? null
                    : item.Options.Select(o => new ProductVariantOptionRequest(
                        o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.UnitCode, o.SortOrder, o.OptionCode)).ToList();
                options = NormalizeOptions(optionRequests);
            }

            var comboKey = CombinationKey(options);
            if (!seenCombinations.Add(comboKey))
            {
                throw new DomainException(
                    "duplicate_variant_options",
                    "Two bulk items define the same option combination.");
            }

            var sku = NormalizeSku(item.Sku);
            if (sku is not null)
            {
                if (!seenSkus.Add(sku))
                {
                    throw new DomainException(
                        "sku_taken",
                        $"The SKU '{sku}' is used by more than one item in this bulk request.");
                }
                await EnsureSkuIsFreeAsync(sku, excludeVariantId: null, cancellationToken).ConfigureAwait(false);
            }

            var label = ResolveLabel(item.Label, options, fallback: null)
                ?? throw new DomainException(
                    "variant_label_required",
                    "A variant label is required when it has no options to derive one from.");

            EnsureCompareAtPriceIsValid(item.Price ?? product.Price, item.CompareAtPrice);

            normalizedItems.Add((item, options, sku, label));
        }

        var createdVariants = new List<ProductVariant>(normalizedItems.Count);

        foreach (var (raw, options, sku, label) in normalizedItems)
        {
            var variant = new ProductVariant
            {
                TenantId = TenantId,
                ProductId = productId,
                Label = label,
                Sku = sku,
                Price = raw.Price,
                CompareAtPrice = raw.CompareAtPrice,
                CostPrice = raw.CostPrice,
                Stock = raw.Stock,
                IsActive = raw.IsActive,
                SortOrder = raw.SortOrder,
                Options = options
                    .Select((row, index) => new ProductVariantOption
                    {
                        TenantId = TenantId,
                        Name = row.Name,
                        Value = row.Value,
                        AttributeCode = row.AttributeCode,
                        OptionValueCode = row.OptionValueCode,
                        UnitCode = row.UnitCode,
                        SortOrder = row.SortOrder ?? index,
                    })
                    .ToList(),
            };
            createdVariants.Add(variant);
            Db.ProductVariants.Add(variant);
        }

        await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);

        var isInMemory = IsInMemory();
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await SaveChangesTranslatingRacesAsync(cancellationToken).ConfigureAwait(false);

            foreach (var variant in createdVariants.Where(v => v.Stock > 0))
            {
                await TrackVariantStockChangeAsync(
                    productId, variant.Id, previousStock: 0, newStock: variant.Stock, reason: null, cancellationToken)
                    .ConfigureAwait(false);
            }

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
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

        var result = new List<ProductVariantDto>(createdVariants.Count);
        foreach (var variant in createdVariants)
        {
            var dto = await ReloadForDtoAsync(productId, variant.Id, cancellationToken).ConfigureAwait(false);
            result.Add(dto);
        }
        return result;
    }

    /// <summary>Full upsert of one variant (PATCH semantics of §3.1; see <see cref="UpsertProductVariantRequest"/>).</summary>
    public async Task<ProductVariantDto> UpdateAsync(Guid productId, Guid variantId, UpsertProductVariantRequest request, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);
        var variant = await FindVariantAsync(productId, variantId, cancellationToken).ConfigureAwait(false);

        var options = request.Options is null
            ? null
            : request.PresetAxes == true
                ? await ResolvePresetOptionsAsync(product, ToPresetInputs(request.Options), cancellationToken).ConfigureAwait(false)
                : NormalizeOptions(request.Options);
        if (options is not null)
        {
            await EnsureCombinationIsFreeAsync(productId, options, variantId, cancellationToken).ConfigureAwait(false);
        }

        var sku = NormalizeSku(request.Sku);
        if (sku is not null && !string.Equals(sku, variant.Sku, StringComparison.Ordinal))
        {
            await EnsureSkuIsFreeAsync(sku, variantId, cancellationToken).ConfigureAwait(false);
        }

        Guid? imageId;
        if (request.ClearImage == true)
        {
            imageId = null;
        }
        else if (request.ImageId is not null)
        {
            imageId = await ResolveOwnedImageIdAsync(productId, request.ImageId, cancellationToken).ConfigureAwait(false);
        }
        else
        {
            imageId = variant.ImageId;
        }

        var isActive = request.IsActive ?? variant.IsActive;
        if (isActive != variant.IsActive)
        {
            await EnsureDeactivationIsAllowedAsync(product, variant, isActive, cancellationToken).ConfigureAwait(false);
        }

        var compareAtPrice = request.ClearCompareAtPrice == true
            ? null
            : request.CompareAtPrice ?? variant.CompareAtPrice;
        EnsureCompareAtPriceIsValid(request.Price ?? product.Price, compareAtPrice);

        var costPrice = request.ClearCostPrice == true
            ? null
            : request.CostPrice ?? variant.CostPrice;

        if (options is not null)
        {
            Db.ProductVariantOptions.RemoveRange(variant.Options);
            variant.Options = options
                .Select((row, index) => new ProductVariantOption
                {
                    TenantId = TenantId,
                    ProductVariantId = variant.Id,
                    Name = row.Name,
                    Value = row.Value,
                    AttributeCode = row.AttributeCode,
                    OptionValueCode = row.OptionValueCode,
                    UnitCode = row.UnitCode,
                    SortOrder = row.SortOrder ?? index,
                })
                .ToList();
        }

        // A blank label derives from the effective (new or stored) options; with neither, keep the stored label.
        var effectiveOptions = options ?? variant.Options
            .Select(o => new NormalizedOption(o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.UnitCode, o.SortOrder))
            .ToList();
        variant.Label = ResolveLabel(request.Label, effectiveOptions, fallback: variant.Label)!;
        variant.Sku = sku;
        variant.Price = request.Price;
        variant.CompareAtPrice = compareAtPrice;
        variant.CostPrice = costPrice;

        // PR-1 corrective F1: capture the bracketing stock before the upsert overwrites it, so a changed
        // stock can be ledgered and run through the lifecycle machine (an unchanged stock owes neither).
        var previousStock = variant.Stock;
        variant.Stock = request.Stock;
        variant.IsActive = isActive;
        variant.SortOrder = request.SortOrder ?? variant.SortOrder;
        variant.ImageId = imageId;
        variant.UpdatedAt = Clock.UtcNow;

        await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);

        // PR-1 corrective F1: persist the upsert first inside one transaction (TrackChangeAsync
        // re-derives the aggregate from the database), then ledger + lifecycle the stock bracket and
        // commit them together. An identical stock write is a no-op for both (see the helper).
        var isInMemory = IsInMemory();
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await SaveChangesTranslatingRacesAsync(cancellationToken).ConfigureAwait(false);
            await TrackVariantStockChangeAsync(
                productId, variantId, previousStock, request.Stock, reason: null, cancellationToken)
                .ConfigureAwait(false);
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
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

        return await ReloadForDtoAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Atomically adjusts one variant's stock by <paramref name="request"/>.Delta (PR-1 corrective F1,
    /// mirroring <see cref="ProductService.AdjustStockAsync"/>): the conditional set-based update only
    /// matches when the result stays non-negative, so a zero-row statement splits into
    /// <c>404 variant_not_found</c> (unknown, foreign or other-product variant) and
    /// <c>409 insufficient_stock</c>. The bracket recorded in the ledger is the write's own post-image
    /// (<c>UPDATE … RETURNING</c>, PR-1 residual L1), never a second read. A real move is ledgered and
    /// run through the lifecycle machine in the same transaction; the product-level stock row is never
    /// touched (<c>variant_stock_managed</c> products keep using this endpoint instead of the product one).
    /// </summary>
    public async Task<ProductVariantDto> AdjustStockAsync(
        Guid productId,
        Guid variantId,
        StockAdjustRequest request,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var delta = request.Delta;
        var now = Clock.UtcNow;
        var isInMemory = IsInMemory();

        // Axis 1: when SyncStockWithCodePool is true on the variant's digital config, stock-adjust is forbidden.
        var config = await Db.ProductDigitalConfigs
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.VariantId == variantId && c.TenantId == tenantId, cancellationToken)
            .ConfigureAwait(false);
        if (config is not null && config.SyncStockWithCodePool)
        {
            throw new DomainException(
                "stock_managed_by_code_pool",
                $"Variant '{variantId}' stock is managed by its code pool; direct stock adjust is forbidden.");
        }

        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            // PR-1 residual L1: one statement does the write *and* reports its own post-image. The
            // UPDATE takes the row lock, and RETURNING hands back the stock this very statement
            // produced, so `before = returned - delta` can never be paired with a value a concurrent
            // committed adjust already moved (the old ExecuteUpdate + second SELECT could).
            var newStock = await TryAdjustVariantStockAsync(
                tenantId, productId, variantId, delta, now, cancellationToken)
                .ConfigureAwait(false);

            if (newStock is null)
            {
                var exists = await Db.ProductVariants
                    .AsNoTracking()
                    .AnyAsync(v => v.Id == variantId && v.ProductId == productId && v.TenantId == tenantId, cancellationToken)
                    .ConfigureAwait(false);

                if (!exists)
                {
                    throw new NotFoundException("variant_not_found", $"Variant '{variantId}' was not found.");
                }

                throw new DomainException(
                    "insufficient_stock",
                    $"Adjusting the variant stock by {delta} would make it negative.");
            }

            // Channel-visible like every variant mutation; tracked product load (the bracket above came
            // back from the statement itself, so nothing here re-reads the variant's stock).
            var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);
            await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);

            await TrackVariantStockChangeAsync(
                productId, variantId, newStock.Value - delta, newStock.Value, request.Reason, cancellationToken)
                .ConfigureAwait(false);

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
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

        return await ReloadForDtoAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Hard-deletes a never-used variant. An ordered/moved-subscribed variant is refused
    /// (<c>409 variant_in_use</c> — merge or deactivate instead, §1.6); deleting the last active variant
    /// of an active product is refused (<c>422 last_active_variant</c>).
    /// </summary>
    public async Task DeleteAsync(Guid productId, Guid variantId, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);
        var variant = await FindVariantAsync(productId, variantId, cancellationToken).ConfigureAwait(false);

        var inUse = await Db.OrderItems.AnyAsync(i => i.VariantId == variantId, cancellationToken).ConfigureAwait(false)
            || await Db.StockMovements.AnyAsync(m => m.VariantId == variantId, cancellationToken).ConfigureAwait(false)
            || await Db.BackInStockSubscriptions.AnyAsync(s => s.VariantId == variantId, cancellationToken).ConfigureAwait(false)
            || await Db.ProductDigitalConfigs.AnyAsync(c => c.VariantId == variantId, cancellationToken).ConfigureAwait(false)
            || await Db.ProductDigitalCodes.AnyAsync(c => c.VariantId == variantId, cancellationToken).ConfigureAwait(false)
            || await Db.OrderDigitalDeliveries.AnyAsync(d => d.VariantId == variantId, cancellationToken).ConfigureAwait(false);
        if (inUse)
        {
            throw new DomainException(
                "variant_in_use",
                "This variant has orders, stock history or waiting customers and cannot be deleted. Deactivate it instead.");
        }

        await EnsureDeactivationIsAllowedAsync(product, variant, isActive: false, cancellationToken).ConfigureAwait(false);

        Db.ProductVariants.Remove(variant);
        await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);
        await SaveChangesTranslatingRacesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Assigns <c>SortOrder</c> 0..n-1 in the sent sequence; unlisted variants keep their relative order after them.
    /// PR-1 corrective F1: reorder changes no stock, so it deliberately owes no ledger row and no
    /// lifecycle call — there is no stock bracket to hand to <see cref="IStockLifecycleService"/>.</summary>
    public async Task<IReadOnlyList<ProductVariantDto>> ReorderAsync(Guid productId, ReorderProductVariantsRequest request, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);

        if (request.VariantIds.Distinct().Count() != request.VariantIds.Count)
        {
            throw new DomainException(
                "variant_reorder_invalid",
                "VariantIds must not contain duplicates.");
        }

        var variants = await Db.ProductVariants
            .Where(v => v.ProductId == productId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var byId = variants.ToDictionary(v => v.Id);

        if (request.VariantIds.Any(id => !byId.ContainsKey(id)))
        {
            throw new DomainException(
                "variant_reorder_invalid",
                "Every variant id must belong to this product.");
        }

        var now = Clock.UtcNow;
        var next = 0;
        foreach (var id in request.VariantIds)
        {
            byId[id].SortOrder = next++;
            byId[id].UpdatedAt = now;
        }

        foreach (var variant in variants
            .Where(v => !request.VariantIds.Contains(v.Id))
            .OrderBy(v => v.SortOrder)
            .ThenBy(v => v.CreatedAt))
        {
            variant.SortOrder = next++;
            variant.UpdatedAt = now;
        }

        await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);
        await SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return await ListAsync(productId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Activates or deactivates one variant. Deactivation obeys the last-active guard.</summary>
    public async Task<ProductVariantDto> SetActiveAsync(Guid productId, Guid variantId, bool isActive, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: true, cancellationToken).ConfigureAwait(false);
        var variant = await FindVariantAsync(productId, variantId, cancellationToken).ConfigureAwait(false);

        if (variant.IsActive == isActive)
        {
            return await ReloadForDtoAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
        }

        if (!isActive)
        {
            await EnsureDeactivationIsAllowedAsync(product, variant, isActive: false, cancellationToken).ConfigureAwait(false);
        }

        variant.IsActive = isActive;
        variant.UpdatedAt = Clock.UtcNow;

        await BumpChannelRevisionAsync(product, cancellationToken).ConfigureAwait(false);
        await SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return await ReloadForDtoAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
    }

    // -- Guards ---------------------------------------------------------------

    private async Task EnsureSkuIsFreeAsync(string sku, Guid? excludeVariantId, CancellationToken cancellationToken)
    {
        // Both directions of §1.3 in one check: a variant SKU must collide with no Product.Sku and no
        // other variant SKU in the tenant (the partial unique indexes cover each side separately).
        var takenByProduct = await Db.Products
            .AnyAsync(p => p.Sku == sku, cancellationToken)
            .ConfigureAwait(false);
        var takenByVariant = await Db.ProductVariants
            .AnyAsync(
                v => v.Sku == sku && (excludeVariantId == null || v.Id != excludeVariantId.Value),
                cancellationToken)
            .ConfigureAwait(false);

        if (takenByProduct || takenByVariant)
        {
            throw new DomainException(
                "sku_taken",
                $"The SKU '{sku}' is already used in this shop.");
        }
    }

    private async Task EnsureCombinationIsFreeAsync(Guid productId, IReadOnlyList<NormalizedOption> options, Guid? excludeVariantId, CancellationToken cancellationToken)
    {
        // Label-only variants (no options) have no combination identity — their labels distinguish them,
        // so an empty combination must never collide with a sibling's empty combination.
        if (options.Count == 0)
        {
            return;
        }

        var key = CombinationKey(options);
        var siblings = await Db.ProductVariants
            .AsNoTracking()
            .Where(v => v.ProductId == productId && (excludeVariantId == null || v.Id != excludeVariantId.Value))
            .Select(v => new
            {
                v.Id,
                Options = v.Options.Select(o => new { o.Name, o.Value }).ToList(),
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        foreach (var sibling in siblings)
        {
            var siblingKey = CombinationKey(
                sibling.Options.Select(o => new NormalizedOption(o.Name, o.Value, null, null, null, null)));
            if (string.Equals(key, siblingKey, StringComparison.Ordinal))
            {
                throw new DomainException(
                    "duplicate_option_combination",
                    "Another variant of this product already has the same option combination.");
            }
        }
    }

    private async Task EnsureDeactivationIsAllowedAsync(Product product, ProductVariant variant, bool isActive, CancellationToken cancellationToken)
    {
        if (isActive || !variant.IsActive || !product.IsActive)
        {
            return;
        }

        var activeCount = await Db.ProductVariants
            .CountAsync(v => v.ProductId == product.Id && v.IsActive, cancellationToken)
            .ConfigureAwait(false);
        if (activeCount <= 1)
        {
            throw LastActiveVariant();
        }
    }

    /// <summary>
    /// Resolves a requested image without an existence oracle: an unknown id (in this tenant) is a 404,
    /// an image of another product is <c>422 variant_image_not_owned</c> (§1.4).
    /// </summary>
    private async Task<Guid?> ResolveOwnedImageIdAsync(Guid productId, Guid? imageId, CancellationToken cancellationToken)
    {
        if (imageId is null)
        {
            return null;
        }

        var image = await Db.ProductImages
            .AsNoTracking()
            .Where(i => i.Id == imageId.Value)
            .Select(i => new { i.ProductId })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException(
                "product_image_not_found",
                $"Product image '{imageId.Value}' was not found.");

        if (image.ProductId != productId)
        {
            throw new DomainException(
                "variant_image_not_owned",
                "The image belongs to a different product.");
        }

        return imageId;
    }

    private static void EnsureCompareAtPriceIsValid(decimal price, decimal? compareAtPrice)
    {
        if (compareAtPrice is not null && compareAtPrice.Value <= price)
        {
            throw new DomainException(
                "invalid_compare_at_price",
                "CompareAtPrice must be greater than Price.");
        }
    }

    private static DomainException LastActiveVariant() =>
        new(
            "last_active_variant",
            "The last active variant of an active product cannot be deactivated or deleted. Deactivate the product first.");

    // -- Normalisation --------------------------------------------------------

    private sealed record NormalizedOption(string Name, string Value, string? AttributeCode, string? OptionValueCode, string? UnitCode, int? SortOrder);

    /// <summary>Shape-neutral input used by the strict <c>presetAxes</c> resolver for single and bulk creates.</summary>
    private sealed record PresetOptionInput(
        string? Name,
        string? Value,
        string? AttributeCode,
        string? OptionValueCode,
        string? OptionCode,
        int? SortOrder);

    /// <summary>
    /// Read path of <c>GET /merchant/products/{id}/variants/preset-axes</c> (§3.3): the
    /// <c>IsVariant</c> attributes of the product's linked leaf, or an empty list when the product
    /// has no leaf link. Unknown/cross-tenant product ids surface 404 <c>product_not_found</c>.
    /// </summary>
    public async Task<PresetAxesDto> GetPresetAxesAsync(Guid productId, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, tracking: false, cancellationToken).ConfigureAwait(false);
        if (product.GlobalCategoryId is not { } leafId)
        {
            return new PresetAxesDto([]);
        }

        return await TaxonomyAxisReader.LoadPresetAxesAsync(Db, leafId, cancellationToken).ConfigureAwait(false);
    }

    private static List<PresetOptionInput>? ToPresetInputs(IReadOnlyList<ProductVariantOptionRequest>? options) =>
        options?
            .Select(o => new PresetOptionInput(
                o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.OptionCode, o.SortOrder))
            .ToList();

    /// <summary>
    /// Strict <c>presetAxes = true</c> resolution (v0.10.0 §3.3): every submitted option must carry
    /// an <c>attributeCode</c> + <c>optionCode</c> that resolves to an <c>IsVariant</c> attribute of
    /// the product's linked leaf. The server stamps the canonical attribute/option codes and the
    /// axis <c>UnitCode</c>, and falls back to <c>TitleFa</c>/<c>LabelFa</c> for a missing
    /// <c>name</c>/<c>value</c>. Errors: 422 <c>taxonomy_cross_leaf_attribute</c> (no link, unknown
    /// or non-variant attribute, missing codes), 422 <c>taxonomy_invalid_option_code</c>, 422
    /// <c>variant_axis_duplicate</c> (same axis twice in one variant).
    /// </summary>
    private async Task<List<NormalizedOption>> ResolvePresetOptionsAsync(
        Product product,
        IReadOnlyList<PresetOptionInput>? options,
        CancellationToken cancellationToken)
    {
        if (options is null)
        {
            return [];
        }

        if (options.Count > MaxOptionsPerVariant)
        {
            throw new DomainException(
                "variant_option_limit_exceeded",
                $"A variant may have at most {MaxOptionsPerVariant} options.");
        }

        if (product.GlobalCategoryId is not { } presetLeafId)
        {
            throw PresetCrossLeaf(
                options.Count > 0 ? TaxonomyAxisReader.NormalizeCode(options[0].AttributeCode) : null,
                "A presetAxes variant requires the product to be linked to a global taxonomy leaf.");
        }

        var axes = await TaxonomyAxisReader.LoadPresetAxesAsync(Db, presetLeafId, cancellationToken)
            .ConfigureAwait(false);
        var axisByCode = axes.Axes.ToDictionary(a => a.AttributeCode, StringComparer.Ordinal);

        var seenAttributeCodes = new HashSet<string>(StringComparer.Ordinal);
        var normalized = new List<NormalizedOption>(options.Count);
        for (var index = 0; index < options.Count; index++)
        {
            var row = options[index];
            var attributeCode = TaxonomyAxisReader.NormalizeCode(row.AttributeCode);
            if (attributeCode is null || !axisByCode.TryGetValue(attributeCode, out var axis))
            {
                throw PresetCrossLeaf(
                    attributeCode,
                    $"Attribute '{attributeCode}' is not a variant axis of the product's linked global taxonomy leaf.");
            }

            if (!seenAttributeCodes.Add(attributeCode))
            {
                throw new DomainException(
                    "variant_axis_duplicate",
                    $"Axis '{attributeCode}' appears more than once in one variant.",
                    new Dictionary<string, object?> { ["attributeCode"] = attributeCode });
            }

            var optionCode = TaxonomyAxisReader.NormalizeCode(row.OptionCode)
                ?? TaxonomyAxisReader.NormalizeCode(row.OptionValueCode);
            if (optionCode is null)
            {
                throw PresetCrossLeaf(
                    attributeCode,
                    $"Option code is required for preset axis '{attributeCode}'.");
            }

            var option = axis.Options
                .FirstOrDefault(o => string.Equals(o.Code, optionCode, StringComparison.Ordinal));
            if (option is null)
            {
                throw new DomainException(
                    "taxonomy_invalid_option_code",
                    $"Option code '{optionCode}' is not valid for axis '{attributeCode}'.",
                    new Dictionary<string, object?>
                    {
                        ["attributeCode"] = attributeCode,
                        ["optionCode"] = optionCode,
                    });
            }

            var name = string.IsNullOrWhiteSpace(row.Name) ? axis.TitleFa : row.Name.Trim();
            var value = string.IsNullOrWhiteSpace(row.Value) ? option.LabelFa : row.Value.Trim();
            normalized.Add(new NormalizedOption(
                name,
                value,
                axis.AttributeCode,
                option.Code,
                axis.UnitCode,
                row.SortOrder ?? index));
        }

        var names = normalized.Select(o => o.Name).ToList();
        if (names.Distinct(StringComparer.OrdinalIgnoreCase).Count() != names.Count)
        {
            throw new DomainException(
                "variant_axis_duplicate",
                "Two preset axes resolved to the same option name inside one variant.");
        }

        return normalized;
    }

    private static DomainException PresetCrossLeaf(string? attributeCode, string message) =>
        new(
            "taxonomy_cross_leaf_attribute",
            message,
            new Dictionary<string, object?> { ["attributeCode"] = attributeCode ?? string.Empty });

    private static List<NormalizedOption> NormalizeOptions(IReadOnlyList<ProductVariantOptionRequest>? options)
    {
        if (options is null)
        {
            return [];
        }

        if (options.Count > MaxOptionsPerVariant)
        {
            throw new DomainException(
                "variant_option_limit_exceeded",
                $"A variant may have at most {MaxOptionsPerVariant} options.");
        }

        var normalized = options
            .Select(row => new NormalizedOption(
                row.Name.Trim(),
                row.Value.Trim(),
                NormalizeCode(row.AttributeCode),
                NormalizeCode(row.OptionValueCode),
                NormalizeCode(row.UnitCode),
                row.SortOrder))
            .ToList();

        var names = normalized.Select(o => o.Name).ToList();
        if (names.Distinct(StringComparer.OrdinalIgnoreCase).Count() != names.Count)
        {
            throw new DomainException(
                "duplicate_option_name",
                "Option names must be unique inside one variant.");
        }

        var codes = normalized
            .Where(o => o.AttributeCode is not null)
            .Select(o => o.AttributeCode!)
            .ToList();
        if (codes.Distinct(StringComparer.OrdinalIgnoreCase).Count() != codes.Count)
        {
            throw new DomainException(
                "attribute_code_taken",
                "An attribute code may appear at most once inside one variant.");
        }

        return normalized;
    }

    private static string? NormalizeCode(string? code) =>
        string.IsNullOrWhiteSpace(code) ? null : code.Trim();

    private static string CombinationKey(IEnumerable<NormalizedOption> options) =>
        string.Join(
            "\\u001f",
            options
                .Select(o => $"{o.Name.Trim().ToLowerInvariant()}={o.Value.Trim().ToLowerInvariant()}")
                .OrderBy(part => part, StringComparer.Ordinal));

    private static string? ResolveLabel(string? label, IReadOnlyList<NormalizedOption> options, string? fallback)
    {
        if (!string.IsNullOrWhiteSpace(label))
        {
            return label.Trim();
        }

        if (options.Count > 0)
        {
            var derived = string.Join(" · ", options.Select(o => $"{o.Name}: {o.Value}"));
            // The column is 120 wide; a derived label never wraps to a second line of defence, it truncates.
            return derived.Length <= 120 ? derived : derived[..120];
        }

        return fallback;
    }

    private static string? NormalizeSku(string? sku) =>
        string.IsNullOrWhiteSpace(sku) ? null : sku.Trim().ToUpperInvariant();

    // -- Loading / projection ---------------------------------------------------

    private async Task<Product> FindProductAsync(Guid productId, bool tracking, CancellationToken cancellationToken)
    {
        // v0.8.1: the caption-sync queue re-composes the variant-aware caption from this product, so the variant
        // rows (the active-variant stock sum decides the stock line and the hash) must ride along.
        var query = tracking
            ? Db.Products.Include(p => p.Images).Include(p => p.Variants)
            : Db.Products.AsNoTracking().Include(p => p.Images).Include(p => p.Variants);
        return await query
            .FirstOrDefaultAsync(p => p.Id == productId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("product_not_found", $"Product '{productId}' was not found.");
    }

    private async Task<ProductVariant> FindVariantAsync(Guid productId, Guid variantId, CancellationToken cancellationToken)
    {
        return await Db.ProductVariants
            .Include(v => v.Options)
            .Include(v => v.Image)
            .FirstOrDefaultAsync(v => v.Id == variantId && v.ProductId == productId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("variant_not_found", $"Variant '{variantId}' was not found.");
    }

    private async Task<ProductVariantDto> ReloadForDtoAsync(Guid productId, Guid variantId, CancellationToken cancellationToken)
    {
        var dto = (await ListAsync(productId, cancellationToken).ConfigureAwait(false))
            .FirstOrDefault(d => d.Id == variantId);
        return dto ?? throw new InvalidOperationException(
            $"Variant '{variantId}' vanished during its own write.");
    }

    private async Task<Dictionary<Guid, int>> GetWaiterCountsAsync(List<Guid> variantIds, CancellationToken cancellationToken)
    {
        if (variantIds.Count == 0)
        {
            return [];
        }

        var rows = await Db.BackInStockSubscriptions
            .AsNoTracking()
            .Where(s => s.VariantId != null && variantIds.Contains(s.VariantId.Value) && s.NotifiedAtUtc == null)
            .GroupBy(s => s.VariantId!.Value)
            .Select(g => new { VariantId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return rows.ToDictionary(r => r.VariantId, r => r.Count);
    }

    private async Task<string?> GetDefaultImageUrlAsync(CancellationToken cancellationToken)
    {
        var tenantId = TenantId;
        var shop = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.DefaultProductImageStoragePath)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        return string.IsNullOrWhiteSpace(shop) ? null : _storage.GetPublicUrl(shop);
    }

    private ProductVariantDto ToDto(ProductVariant v, Product product, string? defaultImageUrl, int waiterCount, bool digitalDeliveryEnabled, bool syncStockWithCodePool)
    {
        var primary = product.Images
            .OrderByDescending(i => i.IsPrimary)
            .ThenBy(i => i.SortOrder)
            .FirstOrDefault();

        var imageUrl = v.Image is not null
            ? _storage.GetPublicUrl(v.Image.StoragePath)
            : primary is not null
                ? _storage.GetPublicUrl(primary.StoragePath)
                : defaultImageUrl;

        return new ProductVariantDto(
            v.Id,
            v.ProductId,
            v.Label,
            v.Sku,
            v.Price,
            v.CompareAtPrice,
            v.DiscountBasePrice,
            v.CostPrice,
            v.Stock,
            v.IsActive,
            v.SortOrder,
            v.ImageId,
            imageUrl,
            v.Options
                .OrderBy(o => o.SortOrder)
                .ThenBy(o => o.CreatedAt)
                .Select(o => new ProductVariantOptionDto(
                    o.Id, o.Name, o.Value, o.AttributeCode, o.OptionValueCode, o.UnitCode, o.SortOrder))
                .ToList(),
            waiterCount,
            v.LowStockAlertState,
            VariantPricing.EffectivePrice(v.Price, product.Price),
            v.Price is null,
            digitalDeliveryEnabled,
            syncStockWithCodePool);
    }

    // -- Persistence ------------------------------------------------------------

    /// <summary>
    /// PR-1 residual L1: the atomic variant stock bracket. One <c>UPDATE … RETURNING</c> applies the
    /// delta, takes the row lock for the rest of the caller's transaction and hands back that very
    /// statement's post-image — so <c>before = returned - delta</c> is exact even when another
    /// transaction committed an adjust to the same variant meanwhile (the old
    /// <c>ExecuteUpdate</c>-then-<c>SELECT</c> pair could read a later value and record a bracket that
    /// overlapped a sibling move). Returns <c>null</c> when no row matched: unknown/foreign/other-product
    /// variant, or a delta that would drive the stock negative.
    /// </summary>
    /// <remarks>
    /// Raw SQL on purpose: the tenant query filter does not apply here, so the statement carries
    /// <c>TenantId</c> (and <c>ProductId</c>) itself. The connection is opened/closed through
    /// <c>Database.OpenConnectionAsync</c> so the ambient transaction stays usable.
    /// </remarks>
    private async Task<int?> TryAdjustVariantStockAsync(
        Guid tenantId,
        Guid productId,
        Guid variantId,
        int delta,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await Db.Database.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var connection = Db.Database.GetDbConnection();
            await using var command = connection.CreateCommand();
            command.Transaction = Db.Database.CurrentTransaction?.GetDbTransaction();
            command.CommandText =
                """
                UPDATE "ProductVariants"
                SET "Stock" = "Stock" + @delta, "UpdatedAt" = @now
                WHERE "Id" = @variantId
                  AND "ProductId" = @productId
                  AND "TenantId" = @tenantId
                  AND "Stock" + @delta >= 0
                RETURNING "Stock"
                """;

            AddParameter(command, "delta", delta);
            AddParameter(command, "now", now);
            AddParameter(command, "variantId", variantId);
            AddParameter(command, "productId", productId);
            AddParameter(command, "tenantId", tenantId);

            var returned = await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
            return returned is null or DBNull ? null : Convert.ToInt32(returned, CultureInfo.InvariantCulture);
        }
        finally
        {
            await Db.Database.CloseConnectionAsync().ConfigureAwait(false);
        }
    }

    private static void AddParameter(DbCommand command, string name, object value)
    {
        var parameter = command.CreateParameter();
        parameter.ParameterName = name;
        parameter.Value = value;
        command.Parameters.Add(parameter);
    }

    /// <summary>
    /// PR-1 corrective F1: the one funnel for a merchant variant stock move. An unchanged stock writes
    /// neither a ledger row nor a lifecycle call (TrackChangeAsync would no-op anyway, and a duplicate
    /// row would falsely mark the variant in-use). A real move appends the <c>ManualAdjustment</c>
    /// ledger row and runs the lifecycle machine with the variant bracket; the caller saves/commits.
    /// Callers must persist the stock write first (same transaction) — the lifecycle service re-derives
    /// the product aggregate from the database.
    /// </summary>
    private async Task TrackVariantStockChangeAsync(
        Guid productId,
        Guid variantId,
        int previousStock,
        int newStock,
        string? reason,
        CancellationToken cancellationToken)
    {
        if (previousStock == newStock)
        {
            return;
        }

        StockLedger.Add(Db, StockLedger.Record(
            TenantId,
            productId,
            newStock - previousStock,
            newStock,
            StockMovementSource.ManualAdjustment,
            Clock.UtcNow,
            reason,
            variantId: variantId));

        await _stockLifecycle
            .TrackChangeAsync(
                productId,
                previousStock,
                newStock,
                StockMovementSource.ManualAdjustment,
                cancellationToken,
                variantId,
                // v0.8.3: every caller of this helper already bumped the revision and queued the caption
                // update via BumpChannelRevisionAsync in the same unit of work — exactly one bump per write.
                skipChannelSync: true)
            .ConfigureAwait(false);
    }

    private bool IsInMemory() =>
        string.Equals(Db.Database.ProviderName, "Microsoft.EntityFrameworkCore.InMemory", StringComparison.Ordinal);

    /// <summary>
    /// Advances the channel-visible revision (§1.5) and queues at most one caption update in the same
    /// unit of work — the caller saves. Mirrors <see cref="ProductService.UpdateAsync"/>.
    /// </summary>
    private async Task BumpChannelRevisionAsync(Product product, CancellationToken cancellationToken)
    {
        product.ChannelRevision++;
        product.UpdatedAt = Clock.UtcNow;
        if (_channelCaptionSync is not null)
        {
            await _channelCaptionSync.QueueUpdateAsync(product, cancellationToken).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Commits the write, mapping a lost race on <c>UX_ProductVariants_Sku</c> to <c>409 sku_taken</c>
    /// and on <c>UX_ProductVariantOptions_Variant_AttributeCode</c> to <c>409 attribute_code_taken</c> —
    /// the same relabelling discipline as <see cref="ProductService"/>.
    /// </summary>
    private async Task SaveChangesTranslatingRacesAsync(CancellationToken cancellationToken)
    {
        try
        {
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (exception.InnerException is DbException { SqlState: _uniqueViolationSqlState })
        {
            if (exception.Entries.Any(e => e.Entity is ProductVariantOption))
            {
                throw new DomainException(
                    "attribute_code_taken",
                    "An attribute code may appear at most once inside one variant.");
            }

            if (exception.Entries.Any(e => e.Entity is ProductVariant))
            {
                throw new DomainException(
                    "sku_taken",
                    "The SKU is already used in this shop.");
            }

            throw;
        }
    }

    private async Task SaveChangesAsync(CancellationToken cancellationToken) =>
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
}
