using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Applies or removes one group discount over a category subtree or an explicit product selection (W4,
/// ADR-0008 §4).
/// </summary>
/// <remarks>
/// <para>
/// The feature owns a dedicated pre-discount base (<see cref="Product.DiscountBasePrice"/>), never
/// <see cref="Product.CompareAtPrice"/>: <c>base = DiscountBasePrice ?? Price</c> is what makes a second apply
/// idempotent (it re-derives from the same base instead of compounding) and what makes <c>clear</c> restore an
/// exact number. <c>CompareAtPrice</c> keeps its merchandising meaning and is never written here.
/// </para>
/// <para>
/// Every rejection a merchant can cause per row (<c>not_found</c>, <c>price_not_below_base</c>, <c>no_discount</c>,
/// <c>unchanged</c>, <c>compare_at_conflict</c>) is a <em>report row</em>, not an exception: one bad product must not
/// abort the 499 good ones. Only request-level defects (target, mode, value, unknown category) throw, and those
/// happen before the transaction opens, so a rejected request writes nothing.
/// </para>
/// <para>
/// v0.7.0 §2.4: a product with variant rows prices the discount off each <em>variant's</em> base
/// (<c>DiscountBasePrice ?? Price</c> per variant, the product rule unchanged), writes only variant rows, and never
/// writes <c>CompareAtPrice</c> at either level. Apply/re-apply/clear stay idempotent per variant because the
/// captured variant base is re-derived, never compounded. The report row keeps its one-price-per-product
/// shape: <c>OldPrice</c>/<c>NewPrice</c> are the effective (minimum active variant) prices before/after.
/// </para>
/// <para>
/// Writes go through <c>ExecuteUpdateAsync</c> on <c>AsNoTracking()</c> reads. A tracked per-product save would
/// surface an ordinary concurrent merchant edit as <c>DbUpdateConcurrencyException</c> (<see cref="Product.RowVersion"/>
/// is the PostgreSQL <c>xmin</c> system column) and abort the whole transaction with a 409, which the per-row skip
/// policy explicitly forbids.
/// </para>
/// </remarks>
public sealed class BulkDiscountService : MerchantServiceBase
{
    private readonly ChannelCaptionSyncService? _channelCaptionSync;

    public BulkDiscountService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        ChannelCaptionSyncService? channelCaptionSync = null)
        : base(db, tenantContext, clock)
    {
        _channelCaptionSync = channelCaptionSync;
    }

    /// <summary>
    /// Applies <paramref name="request"/> and returns one report row per addressed product, ordered by (name, id).
    /// </summary>
    /// <exception cref="DomainException">
    /// <c>400 discount_target_required</c> (both/neither target, empty list, more than
    /// <see cref="BulkDiscountLimits.MaxProductIds"/> ids), <c>400 discount_mode_invalid</c>,
    /// <c>400 discount_value_invalid</c>.
    /// </exception>
    /// <exception cref="NotFoundException">
    /// <c>404 category_not_found</c> for a missing or cross-tenant category — masked identically, with no writes.
    /// </exception>
    public async Task<BulkDiscountResultDto> ApplyAsync(
        BulkDiscountRequest request,
        CancellationToken cancellationToken = default)
    {
        var mode = ParseMode(request.Mode);
        var (globalCategoryId, categoryId, productIds) = ResolveTarget(request);
        var value = ResolveValue(mode, request.Value);
        var tenantId = TenantId;

        var shop = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Currency })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var currency = shop?.Currency ?? "IRT";

        // Whole units for IRT/IRR, cents for USD/EUR — the same step every other money path in the system uses,
        // so a discounted price is never rendered with a fraction the shop currency cannot express.
        var roundingStep = CurrencyConverter.ResolveRoundingStep(currency, null);

        // One transaction for the whole batch: the report describes a single logical operation, and a partially
        // applied group discount is a state no merchant asked for.
        await using var transaction = await Db.Database
            .BeginTransactionAsync(cancellationToken)
            .ConfigureAwait(false);

        var products = await LoadTargetsAsync(globalCategoryId, categoryId, productIds, cancellationToken).ConfigureAwait(false);
        var addressed = categoryId.HasValue || globalCategoryId.HasValue
            ? products
            : products.Concat(Missing(productIds!, products)).ToList();

        var now = Clock.UtcNow;
        var items = new List<BulkDiscountItemDto>(addressed.Count);

        // PR-1 corrective F2: variant rows this batch actually rewrote (one per successful ExecuteUpdate).
        var affectedVariantCount = 0;

        // v0.8.3: every product row this batch actually rewrote, bumped once after the writes (deduped) so each
        // published channel post self-heals. Skipped/unchanged rows are never bumped.
        var changedProductIds = new List<Guid>();
        var changedProductIdsSeen = new HashSet<Guid>();

        foreach (var product in addressed)
        {
            var outcome = Evaluate(product, mode, value, roundingStep);
            var reportOldPrice = EffectivePrice(product);

            if (outcome.NewPrice is { } productNewPrice)
            {
                var affected = await Db.Products
                    .Where(p => p.Id == product.Id && p.TenantId == tenantId)
                    .ExecuteUpdateAsync(
                        setters => setters
                            .SetProperty(p => p.DiscountBasePrice, outcome.BasePrice)
                            .SetProperty(p => p.Price, productNewPrice)
                            .SetProperty(p => p.UpdatedAt, now),
                        cancellationToken)
                    .ConfigureAwait(false);
                if (affected > 0)
                {
                    changedProductIdsSeen.Add(product.Id);
                    if (!changedProductIds.Contains(product.Id))
                    {
                        changedProductIds.Add(product.Id);
                    }
                }
            }

            if (outcome.VariantWrites is { Count: > 0 } variantWrites)
            {
                var updatedAny = false;
                foreach (var write in variantWrites)
                {
                    var affected = await Db.ProductVariants
                        .Where(v => v.Id == write.VariantId && v.TenantId == tenantId && v.Price != null)
                        .ExecuteUpdateAsync(
                            setters => setters
                                .SetProperty(v => v.DiscountBasePrice, write.BasePrice)
                                .SetProperty(v => v.Price, write.NewPrice)
                                .SetProperty(v => v.UpdatedAt, now),
                            cancellationToken)
                        .ConfigureAwait(false);
                    updatedAny |= affected > 0;
                    affectedVariantCount += affected;
                }

                if (updatedAny && changedProductIdsSeen.Add(product.Id))
                {
                    changedProductIds.Add(product.Id);
                }
            }

            if (outcome.NewPrice is not null || outcome.VariantWrites is { Count: > 0 })
            {
                items.Add(new BulkDiscountItemDto(
                    product.Id,
                    product.Name,
                    reportOldPrice,
                    EffectivePriceAfter(product, outcome),
                    BulkDiscountLimits.StatusUpdated,
                    Reason: null));
                continue;
            }

            items.Add(new BulkDiscountItemDto(
                product.Id,
                product.Name,
                reportOldPrice,
                NewPrice: null,
                BulkDiscountLimits.StatusSkipped,
                outcome.Reason));
        }

        // v0.8.3: a price write is channel-visible, so every rewritten product advances its revision and queues
        // at most one caption update — inside the same transaction, before the commit. The bump re-reads the
        // product AsNoTracking, so the price just written is what the caption hash is computed from; SaveChanges
        // flushes the staged outbox rows (the product writes themselves went through ExecuteUpdate).
        if (changedProductIds.Count > 0)
        {
            if (_channelCaptionSync is not null)
            {
                foreach (var productId in changedProductIds)
                {
                    await _channelCaptionSync.BumpAsync(productId, cancellationToken).ConfigureAwait(false);
                }
            }
            else
            {
                foreach (var productId in changedProductIds)
                {
                    await Db.Products
                        .Where(p => p.Id == productId && p.TenantId == tenantId)
                        .ExecuteUpdateAsync(
                            setters => setters.SetProperty(
                                p => p.ChannelRevision,
                                p => p.ChannelRevision + 1),
                            cancellationToken)
                        .ConfigureAwait(false);
                }
            }

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);

        var ordered = items
            .OrderBy(i => i.Name, StringComparer.Ordinal)
            .ThenBy(i => i.ProductId)
            .ToList();

        return new BulkDiscountResultDto(
            currency,
            ordered.Count(i => string.Equals(i.Status, BulkDiscountLimits.StatusUpdated, StringComparison.Ordinal)),
            ordered.Count(i => string.Equals(i.Status, BulkDiscountLimits.StatusSkipped, StringComparison.Ordinal)),
            ordered,
            affectedVariantCount,
            globalCategoryId);
    }

    /// <summary>
    /// Pure per-row decision: either a write (<see cref="DiscountOutcome.NewPrice"/> set) or a skip reason.
    /// </summary>
    internal static DiscountOutcome Evaluate(
        ProductRow product,
        string mode,
        decimal value,
        decimal roundingStep)
    {
        // A masked row: the id was addressed but the tenant-filtered query did not return it. Nothing is known
        // about it — not even its name — so the report carries no cross-tenant information.
        if (!product.Exists)
        {
            return DiscountOutcome.Skip(BulkDiscountLimits.ReasonNotFound);
        }

        var variants = product.Variants ?? [];
        var productOutcome = EvaluateCore(product.Price, product.CompareAtPrice, product.DiscountBasePrice, mode, value, roundingStep);
        if (variants.Count == 0)
        {
            return productOutcome;
        }

        // Inheriting variants follow the product price and are never assigned a variant-level price/base.
        var writes = new List<VariantWrite>(variants.Count);
        string? firstReason = productOutcome.Reason;
        foreach (var variant in variants.Where(v => v.Price is not null).OrderBy(v => v.Id))
        {
            var outcome = EvaluateCore(variant.Price!.Value, variant.CompareAtPrice, variant.DiscountBasePrice, mode, value, roundingStep);
            if (outcome.NewPrice is { } variantNewPrice)
            {
                writes.Add(new VariantWrite(variant.Id, outcome.BasePrice, variantNewPrice));
            }
            else
            {
                firstReason ??= outcome.Reason;
            }
        }

        return new DiscountOutcome(
            productOutcome.BasePrice,
            productOutcome.NewPrice,
            productOutcome.NewPrice is null && writes.Count == 0 ? firstReason : null,
            writes.Count == 0 ? null : writes);
    }

    /// <summary>
    /// The pure per-row decision for one money row (a product, or one variant of a product): either a write
    /// (<see cref="DiscountOutcome.NewPrice"/> set) or a skip reason. The row's own
    /// <c>DiscountBasePrice ?? Price</c> is its base — exactly the product rule, so a variant's apply captures
    /// its current price as the base and <c>clear</c> restores that exact number.
    /// </summary>
    private static DiscountOutcome EvaluateCore(
        decimal price,
        decimal? compareAtPrice,
        decimal? discountBasePrice,
        string mode,
        decimal value,
        decimal roundingStep)
    {
        var basePrice = discountBasePrice ?? price;

        decimal newPrice;

        // What the write stores in DiscountBasePrice: the captured base on apply, NULL on clear.
        decimal? baseToWrite = basePrice;

        if (string.Equals(mode, BulkDiscountLimits.ModeClear, StringComparison.Ordinal))
        {
            if (discountBasePrice is not { } capturedBase)
            {
                return DiscountOutcome.Skip(BulkDiscountLimits.ReasonNoDiscount);
            }

            basePrice = capturedBase;
            newPrice = capturedBase;
            baseToWrite = null;

            // Restoring the base raises Price. If the merchandising compare-at price sits at or below the base,
            // the write would violate the row's compare-at check constraint ("CompareAtPrice" IS NULL OR >
            // "Price") — a database exception would abort the whole batch, so it is reported as a skip instead.
            if (compareAtPrice is { } existingCompareAt && existingCompareAt <= capturedBase)
            {
                return DiscountOutcome.Skip(BulkDiscountLimits.ReasonCompareAtConflict);
            }
        }
        else
        {
            var raw = string.Equals(mode, BulkDiscountLimits.ModePercent, StringComparison.Ordinal)
                ? basePrice * (100m - value) / 100m
                : basePrice - value;

            newPrice = RoundToStep(raw, roundingStep);

            if (newPrice <= 0m)
            {
                return DiscountOutcome.Skip(string.Equals(mode, BulkDiscountLimits.ModeFixed, StringComparison.Ordinal)
                    ? BulkDiscountLimits.ReasonFixedExceedsPrice
                    : BulkDiscountLimits.ReasonPriceNotBelowBase);
            }

            if (newPrice >= basePrice)
            {
                return DiscountOutcome.Skip(BulkDiscountLimits.ReasonPriceNotBelowBase);
            }

            // A smaller discount on top of an existing one raises Price; if that crosses the compare-at price the
            // write would break the row's compare-at check constraint. Same report reason, no write (ADR-0008 §4).
            if (compareAtPrice is { } existingCompareAt && existingCompareAt <= newPrice)
            {
                return DiscountOutcome.Skip(BulkDiscountLimits.ReasonPriceNotBelowBase);
            }
        }

        if (newPrice == price)
        {
            return DiscountOutcome.Skip(BulkDiscountLimits.ReasonUnchanged);
        }

        return DiscountOutcome.Apply(baseToWrite, newPrice);
    }

    /// <summary><c>Round(amount / step, 0, AwayFromZero) * step</c>, the rule every money path already uses.</summary>
    private static decimal RoundToStep(decimal amount, decimal step) =>
        step <= 0m ? amount : decimal.Round(amount / step, 0, MidpointRounding.AwayFromZero) * step;

    private async Task<List<ProductRow>> LoadTargetsAsync(
        Guid? globalCategoryId,
        Guid? categoryId,
        IReadOnlyList<Guid>? productIds,
        CancellationToken cancellationToken)
    {
        if (globalCategoryId.HasValue)
        {
            // v0.11.0 §4.3: the shared taxonomy subtree (GlobalCategories.ParentId walk), then every
            // product linked to a node in that subtree. Unknown id -> 404 global_category_not_found.
            var exists = await Db.GlobalCategories
                .AsNoTracking()
                .AnyAsync(c => c.Id == globalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false);

            if (!exists)
            {
                throw new NotFoundException(
                    "global_category_not_found",
                    $"Global category '{globalCategoryId.Value}' was not found in the taxonomy.");
            }

            var globalSubtreeIds = await GlobalCategoryHierarchy
                .SubtreeIdsAsync(Db.GlobalCategories, globalCategoryId.Value, cancellationToken)
                .ConfigureAwait(false);

            return await Project(Db.Products.Where(p =>
                    p.GlobalCategoryId != null && globalSubtreeIds.Contains(p.GlobalCategoryId.Value)))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
        }

        if (categoryId.HasValue)
        {
            // The category must exist in this shop; a foreign one is absent from the tenant-filtered set, so
            // "missing" and "someone else's" collapse into the same masked 404 with zero writes.
            var exists = await Db.Categories
                .AnyAsync(c => c.Id == categoryId.Value, cancellationToken)
                .ConfigureAwait(false);

            if (!exists)
            {
                // NotFoundException, not a bare DomainException: the released code/status table answers a missing
                // resource with 404 (`ResourceNotFound_Stays404`), and W4 requires the masked 404 for a foreign
                // category. Nothing was read past this point, so a rejected request writes nothing.
                throw new NotFoundException(
                    "category_not_found",
                    $"Category '{categoryId.Value}' was not found in this shop.");
            }

            var subtreeIds = await CategoryHierarchy
                .CollectSubtreeIdsAsync(Db.Categories, categoryId.Value, cancellationToken)
                .ConfigureAwait(false);

            // PR-1b: a product may have no legacy tenant category at all — it never matches a tenant subtree.
            return await Project(Db.Products.Where(p => p.CategoryId != null && subtreeIds.Contains(p.CategoryId!.Value)))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
        }

        var ids = productIds!;
        return await Project(Db.Products.Where(p => ids.Contains(p.Id)))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// <c>AsNoTracking()</c> rows the per-row policy needs. Reading only these columns keeps the batch small
    /// (500 ids → one narrow round trip) and guarantees no tracked entity can turn a write into a concurrency error.
    /// v0.7.0: the variant money columns ride along in the same projection so a variant product is priced off
    /// its variants without a second round trip; a variant-less product projects an empty list and keeps the
    /// exact pre-variant behaviour.
    /// </summary>
    private static IQueryable<ProductRow> Project(IQueryable<Product> products) =>
        products
            .AsNoTracking()
            .Select(p => new ProductRow(
                p.Id,
                p.Name,
                p.Price,
                p.CompareAtPrice,
                p.DiscountBasePrice,
                true,
                p.Variants
                    .Select(v => new VariantRow(v.Id, v.Price, v.CompareAtPrice, v.DiscountBasePrice, v.IsActive, v.Price ?? p.Price))
                    .ToList()));

    /// <summary>The report's OldPrice for one row: the effective price the storefront cards show — the minimum
    /// active variant price for a variant product (minimum over all variants when none is active), else Price.</summary>
    private static decimal EffectivePrice(ProductRow product)
    {
        var variants = product.Variants ?? [];
        if (variants.Count == 0)
        {
            return product.Price;
        }

        var active = variants.Where(v => v.IsActive).ToList();
        return (active.Count > 0 ? active : variants.ToList()).Min(v => v.EffectivePrice);
    }

    /// <summary>The report's NewPrice after the variant writes of this batch: the same effective minimum,
    /// with each written variant at its new price and every other variant unchanged.</summary>
    private static decimal EffectivePriceAfter(ProductRow product, DiscountOutcome outcome)
    {
        var newPriceByVariant = (outcome.VariantWrites ?? []).ToDictionary(w => w.VariantId, w => w.NewPrice);
        decimal PriceAfter(VariantRow variant) =>
            newPriceByVariant.TryGetValue(variant.Id, out var newPrice) ? newPrice : variant.Price ?? outcome.NewPrice ?? product.Price;

        var variants = (product.Variants ?? []).ToList();
        if (variants.Count == 0)
        {
            return outcome.NewPrice ?? product.Price;
        }

        var active = variants.Where(v => v.IsActive).ToList();
        return (active.Count > 0 ? active : variants).Min(PriceAfter);
    }

    /// <summary>
    /// One masked row per addressed id the tenant-filtered query did not return, so the report has exactly one row
    /// per addressed product and the client can explain every id it sent.
    /// </summary>
    private static IEnumerable<ProductRow> Missing(IReadOnlyList<Guid> ids, IReadOnlyCollection<ProductRow> found)
    {
        var foundIds = found.Select(p => p.Id).ToHashSet();
        return ids
            .Where(id => !foundIds.Contains(id))
            .Select(id => new ProductRow(id, string.Empty, 0m, null, null, Exists: false));
    }

    private static string ParseMode(string? rawMode)
    {
        var mode = rawMode?.Trim().ToLowerInvariant();

        return mode switch
        {
            BulkDiscountLimits.ModePercent => BulkDiscountLimits.ModePercent,
            BulkDiscountLimits.ModeFixed => BulkDiscountLimits.ModeFixed,
            BulkDiscountLimits.ModeClear => BulkDiscountLimits.ModeClear,
            _ => throw new DomainException(
                "discount_mode_invalid",
                "mode must be one of: percent, fixed, clear."),
        };
    }

    private static (Guid? GlobalCategoryId, Guid? CategoryId, IReadOnlyList<Guid>? ProductIds) ResolveTarget(
        BulkDiscountRequest request)
    {
        // v0.11.0 §4.3: both category keys at once is a conflict, never a guess.
        if (request.GlobalCategoryId.HasValue && request.CategoryId.HasValue)
        {
            throw new DomainException(
                "discount_target_conflict",
                "globalCategoryId and categoryId cannot both be supplied.");
        }

        var ids = request.ProductIds?
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToList();

        var hasList = ids is { Count: > 0 };
        var targetCount = (request.GlobalCategoryId.HasValue ? 1 : 0)
            + (request.CategoryId.HasValue ? 1 : 0)
            + (hasList ? 1 : 0);

        if (targetCount != 1)
        {
            // Both targets, neither target, an empty list: all the same client mistake — the server must never
            // guess which one was meant.
            throw new DomainException(
                "discount_target_required",
                "Exactly one of globalCategoryId, categoryId or a non-empty productIds list is required.");
        }

        if (hasList)
        {
            if (ids!.Count > BulkDiscountLimits.MaxProductIds)
            {
                throw new DomainException(
                    "discount_target_required",
                    $"productIds may address at most {BulkDiscountLimits.MaxProductIds} products per request.");
            }

            return (null, null, ids);
        }

        return (request.GlobalCategoryId, request.CategoryId, null);
    }

    internal static decimal ResolveValue(string mode, decimal? rawValue)
    {
        if (string.Equals(mode, BulkDiscountLimits.ModeClear, StringComparison.Ordinal))
        {
            // clear takes no number; a supplied one is ignored (the row report is the answer, not a validation
            // failure for a harmless extra field).
            return 0m;
        }

        if (rawValue is not { } value)
        {
            throw new DomainException(
                "discount_value_invalid",
                "value is required for the percent and fixed modes.");
        }

        var valid = mode switch
        {
            BulkDiscountLimits.ModePercent =>
                value >= BulkDiscountLimits.MinPercent && value <= BulkDiscountLimits.MaxPercent,
            BulkDiscountLimits.ModeFixed =>
                value > 0m && value <= BulkDiscountLimits.MaxFixedValue,
            _ => false,
        };

        if (!valid)
        {
            throw new DomainException(
                "discount_value_invalid",
                string.Equals(mode, BulkDiscountLimits.ModePercent, StringComparison.Ordinal)
                    ? "percent must be between 1 and 100."
                    : "fixed must be greater than 0 and at most 1000000000.");
        }

        return value;
    }

    /// <summary>One read-only product row, plus whether it actually exists in this shop. <paramref name="Variants"/>
    /// is the variant money snapshot (v0.7.0) — empty for a variant-less product; the trailing optional keeps
    /// every existing construction source-compatible.</summary>
    internal sealed record ProductRow(
        Guid Id,
        string Name,
        decimal Price,
        decimal? CompareAtPrice,
        decimal? DiscountBasePrice,
        bool Exists,
        IReadOnlyList<VariantRow>? Variants = null);

    /// <summary>One read-only variant money row of a bulk-discount target (v0.7.0 §2.4).</summary>
    internal sealed record VariantRow(
        Guid Id,
        decimal? Price,
        decimal? CompareAtPrice,
        decimal? DiscountBasePrice,
        bool IsActive,
        decimal EffectivePrice);

    /// <summary>One variant write of a bulk-discount batch: the base to store (NULL on clear) and the new price.</summary>
    internal sealed record VariantWrite(Guid VariantId, decimal? BasePrice, decimal NewPrice);

    /// <summary>
    /// A write (<see cref="BasePrice"/> + <see cref="NewPrice"/>, or the per-variant <see cref="VariantWrites"/>
    /// for a variant product) or a skip (<see cref="Reason"/>). <see cref="BasePrice"/>
    /// is <c>null</c> for a <c>clear</c>: the discount state is removed by writing NULL, not by re-writing the base.
    /// </summary>
    internal sealed record DiscountOutcome(
        decimal? BasePrice,
        decimal? NewPrice,
        string? Reason,
        IReadOnlyList<VariantWrite>? VariantWrites = null)
    {
        public static DiscountOutcome Apply(decimal? basePrice, decimal newPrice) => new(basePrice, newPrice, null);

        public static DiscountOutcome Skip(string reason) => new(null, null, reason);
    }
}
