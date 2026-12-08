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
/// Writes go through <c>ExecuteUpdateAsync</c> on <c>AsNoTracking()</c> reads. A tracked per-product save would
/// surface an ordinary concurrent merchant edit as <c>DbUpdateConcurrencyException</c> (<see cref="Product.RowVersion"/>
/// is the PostgreSQL <c>xmin</c> system column) and abort the whole transaction with a 409, which the per-row skip
/// policy explicitly forbids.
/// </para>
/// </remarks>
public sealed class BulkDiscountService : MerchantServiceBase
{
    public BulkDiscountService(IAppDbContext db, ITenantContext tenantContext, IClock clock)
        : base(db, tenantContext, clock)
    {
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
        var (categoryId, productIds) = ResolveTarget(request);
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

        var products = await LoadTargetsAsync(categoryId, productIds, cancellationToken).ConfigureAwait(false);
        var addressed = categoryId.HasValue ? products : products.Concat(Missing(productIds!, products)).ToList();

        var now = Clock.UtcNow;
        var items = new List<BulkDiscountItemDto>(addressed.Count);

        foreach (var product in addressed)
        {
            var outcome = Evaluate(product, mode, value, roundingStep);

            if (outcome.NewPrice is { } newPrice)
            {
                // Apply writes the captured base; clear writes NULL (both statements own "the discount state"), so
                // the column and the price can never disagree.
                var baseToWrite = outcome.BasePrice;

                var affected = await Db.Products
                    .Where(p => p.Id == product.Id && p.TenantId == tenantId)
                    .ExecuteUpdateAsync(
                        setters => setters
                            .SetProperty(p => p.DiscountBasePrice, baseToWrite)
                            .SetProperty(p => p.Price, newPrice)
                            .SetProperty(p => p.UpdatedAt, now),
                        cancellationToken)
                    .ConfigureAwait(false);

                // The read and the write are two statements, so a row deleted in between matches nothing. Reporting it
                // as updated would be a lie the panel then renders into a wrong price.
                if (affected == 0)
                {
                    items.Add(new BulkDiscountItemDto(
                        product.Id,
                        product.Name,
                        product.Price,
                        NewPrice: null,
                        BulkDiscountLimits.StatusSkipped,
                        BulkDiscountLimits.ReasonNotFound));
                    continue;
                }

                items.Add(new BulkDiscountItemDto(
                    product.Id,
                    product.Name,
                    product.Price,
                    newPrice,
                    BulkDiscountLimits.StatusUpdated,
                    Reason: null));
            }
            else
            {
                items.Add(new BulkDiscountItemDto(
                    product.Id,
                    product.Name,
                    product.Price,
                    NewPrice: null,
                    BulkDiscountLimits.StatusSkipped,
                    outcome.Reason));
            }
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
            ordered);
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

        var basePrice = product.DiscountBasePrice ?? product.Price;

        decimal newPrice;

        // What the write stores in DiscountBasePrice: the captured base on apply, NULL on clear.
        decimal? baseToWrite = basePrice;

        if (string.Equals(mode, BulkDiscountLimits.ModeClear, StringComparison.Ordinal))
        {
            if (product.DiscountBasePrice is not { } capturedBase)
            {
                return DiscountOutcome.Skip(BulkDiscountLimits.ReasonNoDiscount);
            }

            basePrice = capturedBase;
            newPrice = capturedBase;
            baseToWrite = null;

            // Restoring the base raises Price. If the merchandising compare-at price sits at or below the base,
            // the write would violate CK_Products_CompareAtPrice ("CompareAtPrice" IS NULL OR > "Price") — a
            // database exception would abort the whole batch, so it is reported as a skip instead.
            if (product.CompareAtPrice is { } compareAtPrice && compareAtPrice <= capturedBase)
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
            // write would break CK_Products_CompareAtPrice. Same report reason, no write (ADR-0008 §4).
            if (product.CompareAtPrice is { } compareAtPrice && compareAtPrice <= newPrice)
            {
                return DiscountOutcome.Skip(BulkDiscountLimits.ReasonPriceNotBelowBase);
            }
        }

        if (newPrice == product.Price)
        {
            return DiscountOutcome.Skip(BulkDiscountLimits.ReasonUnchanged);
        }

        return DiscountOutcome.Apply(baseToWrite, newPrice);
    }

    /// <summary><c>Round(amount / step, 0, AwayFromZero) * step</c>, the rule every money path already uses.</summary>
    private static decimal RoundToStep(decimal amount, decimal step) =>
        step <= 0m ? amount : decimal.Round(amount / step, 0, MidpointRounding.AwayFromZero) * step;

    private async Task<List<ProductRow>> LoadTargetsAsync(
        Guid? categoryId,
        IReadOnlyList<Guid>? productIds,
        CancellationToken cancellationToken)
    {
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

            return await Project(Db.Products.Where(p => subtreeIds.Contains(p.CategoryId)))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
        }

        var ids = productIds!;
        return await Project(Db.Products.Where(p => ids.Contains(p.Id)))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// <c>AsNoTracking()</c> rows the per-row policy needs. Reading only these five columns keeps the batch small
    /// (500 ids → one narrow round trip) and guarantees no tracked entity can turn a write into a concurrency error.
    /// </summary>
    private static IQueryable<ProductRow> Project(IQueryable<Product> products) =>
        products
            .AsNoTracking()
            .Select(p => new ProductRow(p.Id, p.Name, p.Price, p.CompareAtPrice, p.DiscountBasePrice, true));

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

    private static (Guid? CategoryId, IReadOnlyList<Guid>? ProductIds) ResolveTarget(BulkDiscountRequest request)
    {
        var ids = request.ProductIds?
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToList();

        var hasList = ids is { Count: > 0 };

        if (request.CategoryId.HasValue == hasList)
        {
            // Both targets, neither target, an empty list: all the same client mistake — the server must never
            // guess which one was meant.
            throw new DomainException(
                "discount_target_required",
                "Exactly one of categoryId or a non-empty productIds list is required.");
        }

        if (hasList)
        {
            if (ids!.Count > BulkDiscountLimits.MaxProductIds)
            {
                throw new DomainException(
                    "discount_target_required",
                    $"productIds may address at most {BulkDiscountLimits.MaxProductIds} products per request.");
            }

            return (null, ids);
        }

        return (request.CategoryId, null);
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

    /// <summary>One read-only product row, plus whether it actually exists in this shop.</summary>
    internal sealed record ProductRow(
        Guid Id,
        string Name,
        decimal Price,
        decimal? CompareAtPrice,
        decimal? DiscountBasePrice,
        bool Exists);

    /// <summary>
    /// A write (<see cref="BasePrice"/> + <see cref="NewPrice"/>) or a skip (<see cref="Reason"/>). <see cref="BasePrice"/>
    /// is <c>null</c> for a <c>clear</c>: the discount state is removed by writing NULL, not by re-writing the base.
    /// </summary>
    internal sealed record DiscountOutcome(decimal? BasePrice, decimal? NewPrice, string? Reason)
    {
        public static DiscountOutcome Apply(decimal? basePrice, decimal newPrice) => new(basePrice, newPrice, null);

        public static DiscountOutcome Skip(string reason) => new(null, null, reason);
    }
}
