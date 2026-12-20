using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Previewable, atomic, history-preserving shop currency changes (ADR-0002).
/// </summary>
/// <remarks>
/// <para>
/// Preview and apply share <see cref="CurrencyConverter"/> and the same ordered input set, so the
/// confirmation the merchant sees is exactly the write that happens. Only <c>Products</c> and
/// <c>ShippingMethods</c> are rewritten — <c>Orders</c> keep their own currency snapshot.
/// </para>
/// <para>
/// Owner-only: the whole shop's price list is rewritten in one shot, so a <c>MerchantStaff</c>
/// token is refused with <c>403 forbidden_role</c>.
/// </para>
/// </remarks>
public sealed class CurrencyChangeService : MerchantServiceBase
{
    private const int _maxSamples = 5;

    private readonly ICurrentUser _currentUser;
    private readonly ChannelCaptionSyncService? _channelCaptionSync;

    public CurrencyChangeService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        ICurrentUser currentUser,
        ChannelCaptionSyncService? channelCaptionSync = null)
        : base(db, tenantContext, clock)
    {
        _currentUser = currentUser;
        _channelCaptionSync = channelCaptionSync;
    }

    /// <summary>Read-only projection of the change. Never calls <c>SaveChanges</c>.</summary>
    public async Task<CurrencyChangePreviewResponse> PreviewAsync(
        CurrencyChangePreviewRequest request,
        CancellationToken cancellationToken = default)
    {
        EnsureOwner();

        var tenant = await FindTenantAsync(asNoTracking: true, cancellationToken).ConfigureAwait(false);
        var plan = CurrencyConverter.CreatePlan(
            tenant.Currency,
            request.TargetCurrency,
            request.Mode,
            request.ExchangeRate,
            request.RoundingStep);

        var products = await LoadProductsAsync(asNoTracking: true, cancellationToken).ConfigureAwait(false);
        var shippingMethods = await LoadShippingMethodsAsync(asNoTracking: true, cancellationToken).ConfigureAwait(false);

        var outcome = Compute(plan, products, shippingMethods);

        return new CurrencyChangePreviewResponse(
            tenant.Id,
            plan.FromCurrency,
            plan.ToCurrency,
            plan.Mode.ToString(),
            plan.ExchangeRate,
            plan.RoundingStep,
            outcome.ProductCount,
            outcome.ShippingMethodCount,
            outcome.RoundedItems,
            outcome.Samples,
            outcome.ProductTotals,
            outcome.ShippingTotals,
            plan.Mode == CurrencyConversionMode.KeepRawNumbers && request.AcknowledgeNoConversion != true,
            // PR-1 residual L2: preview and apply share Compute(), so the preview's count is computed by
            // the same expression the apply result reports — never a separate estimate.
            outcome.AffectedVariantCount);
    }

    /// <summary>
    /// Applies the change inside one transaction: tenant currency, every product price, and every
    /// shipping price/free-above threshold. Any failure rolls the whole catalogue back.
    /// </summary>
    public async Task<CurrencyChangeResultDto> ChangeAsync(
        CurrencyChangeRequest request,
        CancellationToken cancellationToken = default)
    {
        EnsureOwner();

        var tenantId = TenantId;
        var now = Clock.UtcNow;
        var isInMemory = IsInMemory();
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            var tenant = await (isInMemory ? Db.Tenants : Db.Tenants.AsNoTracking())
                .FirstOrDefaultAsync(t => t.Id == tenantId, cancellationToken)
                .ConfigureAwait(false)
                ?? throw new NotFoundException("shop_not_found", $"Shop '{tenantId}' was not found.");

            // fromCurrency is required and is the double-submit guard (ADR-0002 §3.7).
            if (string.IsNullOrWhiteSpace(request.FromCurrency) ||
                !string.Equals(request.FromCurrency.Trim(), tenant.Currency, StringComparison.Ordinal))
            {
                throw new DomainException(
                    "currency_change_stale_preview",
                    "The shop currency changed since the preview; run the preview again.",
                    new Dictionary<string, object?> { ["currentCurrency"] = tenant.Currency });
            }

            var plan = CurrencyConverter.CreatePlan(
                tenant.Currency,
                request.TargetCurrency,
                request.Mode,
                request.ExchangeRate,
                request.RoundingStep);

            if (plan.Mode == CurrencyConversionMode.KeepRawNumbers && request.AcknowledgeNoConversion != true)
            {
                throw new DomainException(
                    "acknowledge_no_conversion_required",
                    "KeepRawNumbers requires acknowledgeNoConversion: true.");
            }

            if (isInMemory)
            {
                tenant.Currency = plan.ToCurrency;
                tenant.UpdatedAt = now;
            }
            else
            {
                // Conditional update: 0 rows means the shop currency moved on (or a double submit).
                var affected = await Db.Tenants
                    .Where(t => t.Id == tenantId && t.Currency == plan.FromCurrency)
                    .ExecuteUpdateAsync(
                        setters => setters
                            .SetProperty(t => t.Currency, plan.ToCurrency)
                            .SetProperty(t => t.UpdatedAt, now),
                        cancellationToken)
                    .ConfigureAwait(false);

                if (affected == 0)
                {
                    var current = await Db.Tenants
                        .AsNoTracking()
                        .Where(t => t.Id == tenantId)
                        .Select(t => t.Currency)
                        .FirstOrDefaultAsync(cancellationToken)
                        .ConfigureAwait(false);

                    throw new DomainException(
                        "currency_change_stale_preview",
                        "The shop currency changed since the preview; run the preview again.",
                        new Dictionary<string, object?> { ["currentCurrency"] = current });
                }
            }

            var products = await LoadProductsAsync(asNoTracking: false, cancellationToken).ConfigureAwait(false);
            var shippingMethods = await LoadShippingMethodsAsync(asNoTracking: false, cancellationToken).ConfigureAwait(false);

            var outcome = Compute(plan, products, shippingMethods);

            if (!plan.IsIdentity)
            {
                // v0.8.3: which products actually change money (product row or any variant row). Computed before
                // the mutations below so «unchanged after rounding» rows are not bumped, and each product is
                // bumped exactly once even when both its own price and its variants move.
                var changedProducts = ChangedProducts(outcome);

                foreach (var (product, newPrice, newCostPrice, newCompareAtPrice, newDiscountBasePrice) in outcome.ProductUpdates)
                {
                    product.Price = newPrice;
                    product.CompareAtPrice = newCompareAtPrice;
                    product.DiscountBasePrice = newDiscountBasePrice;
                    if (newCostPrice.HasValue)
                    {
                        // Same plan and rounding as Price, in the same transaction; a null cost
                        // stays null (the merchant simply has not recorded one).
                        product.CostPrice = newCostPrice.Value;
                    }

                    product.UpdatedAt = now;
                }

                foreach (var (variant, newPrice, newCostPrice, newCompareAtPrice, newDiscountBasePrice) in outcome.VariantUpdates)
                {
                    // v0.7.0 §2.3: variant money converts in this same transaction, same plan/rounding/guard
                    // as the product row above; a null cost stays null, a compare-at/base that rounding pushes
                    // to/below the new price is dropped exactly like the product-level rule.
                    variant.Price = newPrice;
                    variant.CompareAtPrice = newCompareAtPrice;
                    variant.DiscountBasePrice = newDiscountBasePrice;
                    if (newCostPrice.HasValue)
                    {
                        variant.CostPrice = newCostPrice.Value;
                    }

                    variant.UpdatedAt = now;
                }

                foreach (var (method, newPrice, newFreeAboveAmount) in outcome.ShippingUpdates)
                {
                    method.Price = newPrice;
                    method.FreeAboveAmount = newFreeAboveAmount;
                    method.UpdatedAt = now;
                }

                // v0.8.3: a price change is channel-visible, so every product whose money moved advances its
                // revision and queues at most one caption update — before SaveChanges so the revision and the
                // outbox row commit with the price write in this same transaction. The product was loaded with
                // its Variants, so the composed caption hash reflects the new prices.
                foreach (var product in changedProducts)
                {
                    if (_channelCaptionSync is not null)
                    {
                        await _channelCaptionSync.BumpAsync(product, cancellationToken).ConfigureAwait(false);
                    }
                    else
                    {
                        product.ChannelRevision++;
                    }
                }
            }

            try
            {
                await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

                if (transaction is not null)
                {
                    await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            catch (DbUpdateException)
            {
                // ADR-0009 §2.8: a rejected write is a client-actionable 422, never an unhandled 500 —
                // and never the raw SQL/constraint text.
                throw new DomainException(
                    "currency_change_failed",
                    "The currency change could not be saved.");
            }

            return new CurrencyChangeResultDto(
                tenant.Id,
                plan.FromCurrency,
                plan.ToCurrency,
                plan.Mode.ToString(),
                plan.ExchangeRate,
                plan.RoundingStep,
                outcome.ProductCount,
                outcome.ShippingMethodCount,
                outcome.RoundedItems,
                outcome.Samples,
                outcome.ProductTotals,
                outcome.ShippingTotals,
                now,
                outcome.AffectedVariantCount);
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
    }

    /// <summary>
    /// v0.8.3: products whose product-level or variant-level money (price / compare-at / discount base) actually
    /// changes under <paramref name="outcome"/>. Callers invoke this before applying the mutations so the old
    /// values are compared against the plan's results; product order is the deterministic load order. Cost price
    /// is not channel-visible (the card never shows it) and is intentionally excluded.
    /// </summary>
    private static List<Product> ChangedProducts(ConversionOutcome outcome)
    {
        var variantUpdates = outcome.VariantUpdates.ToDictionary(update => update.Variant.Id);
        var changed = new List<Product>();

        foreach (var (product, newPrice, _, newCompareAtPrice, newDiscountBasePrice) in outcome.ProductUpdates)
        {
            var productChanged =
                product.Price != newPrice ||
                product.CompareAtPrice != newCompareAtPrice ||
                product.DiscountBasePrice != newDiscountBasePrice;

            var variantChanged = product.Variants.Any(variant =>
                variantUpdates.TryGetValue(variant.Id, out var update) &&
                (variant.Price != update.NewPrice ||
                 variant.CompareAtPrice != update.NewCompareAtPrice ||
                 variant.DiscountBasePrice != update.NewDiscountBasePrice));

            if (productChanged || variantChanged)
            {
                changed.Add(product);
            }
        }

        return changed;
    }

    private static ConversionOutcome Compute(
        CurrencyConversionPlan plan,
        List<Product> products,
        List<ShippingMethod> shippingMethods)
    {
        var samples = new List<CurrencyChangeSampleDto>();
        var productUpdates = new List<(Product Product, decimal NewPrice, decimal? NewCostPrice, decimal? NewCompareAtPrice, decimal? NewDiscountBasePrice)>(products.Count);
        var variantUpdates = new List<(ProductVariant Variant, decimal NewPrice, decimal? NewCostPrice, decimal? NewCompareAtPrice, decimal? NewDiscountBasePrice)>();
        var shippingUpdates = new List<(ShippingMethod Method, decimal NewPrice, decimal? NewFreeAboveAmount)>(shippingMethods.Count);

        decimal productBefore = 0m;
        decimal productAfter = 0m;

        // Products are loaded in Id order, so this list is deterministic before the final sort.
        foreach (var product in products)
        {
            var newPrice = ConvertAmount(plan, product.Price);
            GuardRange(newPrice, "productId", product.Id);

            // The purchase cost moves with the price list, same ratio and rounding; null stays null.
            decimal? newCostPrice = null;
            if (product.CostPrice.HasValue)
            {
                newCostPrice = ConvertAmount(plan, product.CostPrice.Value);
                GuardRange(newCostPrice.Value, "productId", product.Id);
            }

            decimal? newCompareAtPrice = null;
            if (product.CompareAtPrice.HasValue)
            {
                newCompareAtPrice = ConvertAmount(plan, product.CompareAtPrice.Value);
                GuardRange(newCompareAtPrice.Value, "productId", product.Id);
                if (newCompareAtPrice.Value <= newPrice)
                {
                    newCompareAtPrice = null;
                }

                if (newCompareAtPrice != product.CompareAtPrice.Value * plan.ExchangeRate)
                {
                    samples.Add(new CurrencyChangeSampleDto("Product", product.Id, product.Name, "CompareAtPrice", product.CompareAtPrice.Value, newCompareAtPrice ?? 0m));
                }
            }

            decimal? newDiscountBasePrice = null;
            if (product.DiscountBasePrice.HasValue)
            {
                newDiscountBasePrice = ConvertAmount(plan, product.DiscountBasePrice.Value);
                GuardRange(newDiscountBasePrice.Value, "productId", product.Id);
                if (newDiscountBasePrice.Value <= newPrice)
                {
                    newDiscountBasePrice = null;
                }

                if (newDiscountBasePrice != product.DiscountBasePrice.Value * plan.ExchangeRate)
                {
                    samples.Add(new CurrencyChangeSampleDto("Product", product.Id, product.Name, "DiscountBasePrice", product.DiscountBasePrice.Value, newDiscountBasePrice ?? 0m));
                }
            }

            productBefore += product.Price;
            productAfter += newPrice;
            productUpdates.Add((product, newPrice, newCostPrice, newCompareAtPrice, newDiscountBasePrice));

            if (!plan.IsIdentity && newPrice != product.Price * plan.ExchangeRate)
            {
                samples.Add(new CurrencyChangeSampleDto(
                    "Product",
                    product.Id,
                    product.Name,
                    "Price",
                    product.Price,
                    newPrice));
            }

            // v0.7.0 §2.3: every variant row of the product converts with the same plan, rounding step and
            // overflow guard as the product row. Totals keep their product-price semantics (the DTO contract
            // is unchanged); a rounded variant amount still appears in the samples like any other row.
            foreach (var variant in product.Variants)
            {
                if (variant.Price is not { } variantPrice)
                {
                    continue;
                }
                var newVariantPrice = ConvertAmount(plan, variantPrice);
                GuardRange(newVariantPrice, "variantId", variant.Id);

                decimal? newVariantCostPrice = null;
                if (variant.CostPrice.HasValue)
                {
                    newVariantCostPrice = ConvertAmount(plan, variant.CostPrice.Value);
                    GuardRange(newVariantCostPrice.Value, "variantId", variant.Id);
                }

                var variantDisplayName = $"{product.Name} / {variant.Label}";

                decimal? newVariantCompareAtPrice = null;
                if (variant.CompareAtPrice.HasValue)
                {
                    newVariantCompareAtPrice = ConvertAmount(plan, variant.CompareAtPrice.Value);
                    GuardRange(newVariantCompareAtPrice.Value, "variantId", variant.Id);
                    if (newVariantCompareAtPrice.Value <= newVariantPrice)
                    {
                        newVariantCompareAtPrice = null;
                    }

                    if (newVariantCompareAtPrice != variant.CompareAtPrice.Value * plan.ExchangeRate)
                    {
                        samples.Add(new CurrencyChangeSampleDto("ProductVariant", variant.Id, variantDisplayName, "CompareAtPrice", variant.CompareAtPrice.Value, newVariantCompareAtPrice ?? 0m));
                    }
                }

                decimal? newVariantDiscountBasePrice = null;
                if (variant.DiscountBasePrice.HasValue)
                {
                    newVariantDiscountBasePrice = ConvertAmount(plan, variant.DiscountBasePrice.Value);
                    GuardRange(newVariantDiscountBasePrice.Value, "variantId", variant.Id);
                    if (newVariantDiscountBasePrice.Value <= newVariantPrice)
                    {
                        newVariantDiscountBasePrice = null;
                    }

                    if (newVariantDiscountBasePrice != variant.DiscountBasePrice.Value * plan.ExchangeRate)
                    {
                        samples.Add(new CurrencyChangeSampleDto("ProductVariant", variant.Id, variantDisplayName, "DiscountBasePrice", variant.DiscountBasePrice.Value, newVariantDiscountBasePrice ?? 0m));
                    }
                }

                variantUpdates.Add((variant, newVariantPrice, newVariantCostPrice, newVariantCompareAtPrice, newVariantDiscountBasePrice));

                if (!plan.IsIdentity && newVariantPrice != variantPrice * plan.ExchangeRate)
                {
                    samples.Add(new CurrencyChangeSampleDto(
                        "ProductVariant",
                        variant.Id,
                        variantDisplayName,
                        "Price",
                        variantPrice,
                        newVariantPrice));
                }
            }
        }

        decimal shippingBefore = 0m;
        decimal shippingAfter = 0m;

        foreach (var method in shippingMethods)
        {
            var newPrice = ConvertAmount(plan, method.Price);
            GuardRange(newPrice, "shippingMethodId", method.Id);

            decimal? newFreeAboveAmount = null;
            if (method.FreeAboveAmount.HasValue)
            {
                newFreeAboveAmount = ConvertAmount(plan, method.FreeAboveAmount.Value);
                GuardRange(newFreeAboveAmount.Value, "shippingMethodId", method.Id);
            }

            shippingBefore += method.Price + (method.FreeAboveAmount ?? 0m);
            shippingAfter += newPrice + (newFreeAboveAmount ?? 0m);
            shippingUpdates.Add((method, newPrice, newFreeAboveAmount));

            if (!plan.IsIdentity && newPrice != method.Price * plan.ExchangeRate)
            {
                samples.Add(new CurrencyChangeSampleDto(
                    "ShippingMethod",
                    method.Id,
                    method.Name,
                    "Price",
                    method.Price,
                    newPrice));
            }

            if (!plan.IsIdentity &&
                method.FreeAboveAmount.HasValue &&
                newFreeAboveAmount!.Value != method.FreeAboveAmount.Value * plan.ExchangeRate)
            {
                samples.Add(new CurrencyChangeSampleDto(
                    "ShippingMethod",
                    method.Id,
                    method.Name,
                    "FreeAboveAmount",
                    method.FreeAboveAmount.Value,
                    newFreeAboveAmount.Value));
            }
        }

        var orderedSamples = samples
            .OrderBy(s => s.ItemType == "Product" ? 0 : s.ItemType == "ProductVariant" ? 1 : 2)
            .ThenBy(s => s.ItemId)
            .ThenBy(s => s.AmountKind == "Price" ? 0 : 1)
            .Take(_maxSamples)
            .ToList();

        return new ConversionOutcome(
            products.Count,
            shippingMethods.Count,
            samples.Count,
            orderedSamples,
            new CurrencyAmountTotalsDto(products.Count, Round2(productBefore), Round2(productAfter)),
            new CurrencyAmountTotalsDto(shippingMethods.Count, Round2(shippingBefore), Round2(shippingAfter)),
            productUpdates,
            variantUpdates,
            shippingUpdates,
            // PR-1 corrective F2: variant rows a real conversion rewrites; an identity plan writes none.
            plan.IsIdentity ? 0 : variantUpdates.Count);
    }

    private static decimal ConvertAmount(CurrencyConversionPlan plan, decimal amount) =>
        plan.IsIdentity ? amount : CurrencyConverter.Convert(amount, plan.ExchangeRate, plan.RoundingStep);

    private static void GuardRange(decimal amount, string idKey, Guid entityId)
    {
        if (CurrencyConverter.IsOutOfRange(amount))
        {
            throw new DomainException(
                "conversion_overflow",
                $"The converted amount {amount} does not fit the money column.",
                new Dictionary<string, object?> { [idKey] = entityId });
        }
    }

    private static decimal Round2(decimal value) =>
        decimal.Round(value, 2, MidpointRounding.AwayFromZero);

    private void EnsureOwner()
    {
        if (!string.Equals(_currentUser.Role, MemberRole.MerchantOwner.ToString(), StringComparison.Ordinal))
        {
            throw new DomainException(
                "forbidden_role",
                "Changing the shop currency requires the MerchantOwner role.",
                new Dictionary<string, object?> { ["requiredRole"] = MemberRole.MerchantOwner.ToString() });
        }
    }

    private async Task<Tenant> FindTenantAsync(bool asNoTracking, CancellationToken cancellationToken)
    {
        var tenantId = TenantId;
        var query = asNoTracking ? Db.Tenants.AsNoTracking() : Db.Tenants;

        return await query
            .FirstOrDefaultAsync(t => t.Id == tenantId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("shop_not_found", $"Shop '{tenantId}' was not found.");
    }

    private async Task<List<Product>> LoadProductsAsync(bool asNoTracking, CancellationToken cancellationToken)
    {
        var query = asNoTracking ? Db.Products.AsNoTracking() : Db.Products;

        // Include the variant rows (v0.7.0 §2.3): preview and apply must convert exactly the same money set,
        // and a caller that forgets the Include would silently convert only the base product prices.
        return await query
            .Include(p => p.Variants)
            .OrderBy(p => p.Id)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task<List<ShippingMethod>> LoadShippingMethodsAsync(bool asNoTracking, CancellationToken cancellationToken)
    {
        var query = asNoTracking ? Db.ShippingMethods.AsNoTracking() : Db.ShippingMethods;

        return await query
            .OrderBy(m => m.Id)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private bool IsInMemory() =>
        string.Equals(Db.Database.ProviderName, "Microsoft.EntityFrameworkCore.InMemory", StringComparison.Ordinal);

    private sealed record ConversionOutcome(
        int ProductCount,
        int ShippingMethodCount,
        int RoundedItems,
        IReadOnlyList<CurrencyChangeSampleDto> Samples,
        CurrencyAmountTotalsDto ProductTotals,
        CurrencyAmountTotalsDto ShippingTotals,
        IReadOnlyList<(Product Product, decimal NewPrice, decimal? NewCostPrice, decimal? NewCompareAtPrice, decimal? NewDiscountBasePrice)> ProductUpdates,
        IReadOnlyList<(ProductVariant Variant, decimal NewPrice, decimal? NewCostPrice, decimal? NewCompareAtPrice, decimal? NewDiscountBasePrice)> VariantUpdates,
        IReadOnlyList<(ShippingMethod Method, decimal NewPrice, decimal? NewFreeAboveAmount)> ShippingUpdates,
        int AffectedVariantCount);
}
