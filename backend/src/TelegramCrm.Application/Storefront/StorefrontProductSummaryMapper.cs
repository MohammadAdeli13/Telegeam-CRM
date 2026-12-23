using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Variants;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// The single card projection of the Mini App catalog (v0.6.0 §1). Extracted from
/// <see cref="StorefrontService.ListProductsAsync"/> so the wishlist can return the *same* card shape without
/// duplicating the price/image/short-id rules — a favourite card and a catalog card must stay byte-identical.
/// </summary>
/// <remarks>
/// v0.7.0 §1.5: a product with at least one variant row derives its display price/stock from the variants
/// (minimum active variant price, summed active variant stock; a product whose variants are all inactive
/// shows the minimum over all variants at stock 0, never the base <see cref="Product.Price"/>/<see cref="Product.Stock"/>).
/// A product with zero variant rows projects its base values unchanged — callers must
/// <c>Include(p =&gt; p.Variants)</c> so the distinction is real data, not an unloaded navigation.
/// </remarks>
internal static class StorefrontProductSummaryMapper
{
    internal static StorefrontProductSummaryDto Map(
        Product product,
        string? defaultImageUrl,
        IFileStorageService storage,
        bool isFavorite = false)
    {
        var primary = product.Images
            .OrderByDescending(i => i.IsPrimary)
            .ThenBy(i => i.SortOrder)
            .FirstOrDefault();

        return new StorefrontProductSummaryDto(
            product.Id,
            // PR-1b: legacy tenant-category response field kept non-nullable (`Guid.Empty` when NULL)
            // so the untouched frontend stays wire-compatible; deleted in PR-3.
            product.CategoryId ?? Guid.Empty,
            product.Name,
            product.NameEn,
            EffectivePrice(product),
            EffectiveCompareAtPrice(product),
            EffectiveStock(product),
            primary is null ? defaultImageUrl : storage.GetPublicUrl(primary.StoragePath),
            ProductShortId.Encode(product.Id),
            isFavorite,
            // Slice-3 carry-over: null (→ omitted from JSON) for a variant-less product so the pre-v0.7.0
            // card payload stays byte-identical; real values only once any variant row exists.
            product.Variants.Count > 0 ? HasVariants(product) : null,
            product.Variants.Count > 0 ? ActiveVariantCount(product) : null);
    }

    internal static bool HasVariants(Product product) => product.Variants.Count > 0;

    internal static int ActiveVariantCount(Product product) => product.Variants.Count(v => v.IsActive);

    /// <summary>Minimum active variant price; all-inactive products fall back to the minimum over all variants
    /// (§1.5) — never to the base product price.</summary>
    internal static decimal EffectivePrice(Product product)
    {
        if (product.Variants.Count == 0)
        {
            return product.Price;
        }

        var cheapestActive = product.Variants
            .Where(v => v.IsActive)
            .OrderBy(v => VariantPricing.EffectivePrice(v.Price, product.Price))
            .ThenBy(v => v.SortOrder)
            .FirstOrDefault();
        if (cheapestActive is not null)
        {
            return VariantPricing.EffectivePrice(cheapestActive.Price, product.Price);
        }

        return product.Variants
            .OrderBy(v => VariantPricing.EffectivePrice(v.Price, product.Price))
            .ThenBy(v => v.SortOrder)
            .First().Price ?? product.Price;
    }

    /// <summary>Summed active variant stock; 0 when every variant is inactive.</summary>
    internal static int EffectiveStock(Product product) =>
        product.Variants.Count == 0
            ? product.Stock
            : product.Variants.Where(v => v.IsActive).Sum(v => v.Stock);

    /// <summary>
    /// The captured bulk-discount base takes precedence over the legacy compare-at value, and a strike price that
    /// is not actually higher than the live price is not a discount at all. For a variant product the rule applies
    /// to the cheapest variant in the effective price set (active variants, or all variants when none is active).
    /// </summary>
    internal static decimal? EffectiveCompareAtPrice(Product product)
    {
        if (product.Variants.Count > 0)
        {
            var cheapest = product.Variants
                .Where(v => v.IsActive)
                .OrderBy(v => VariantPricing.EffectivePrice(v.Price, product.Price))
                .ThenBy(v => v.SortOrder)
                .FirstOrDefault()
                ?? product.Variants
                    .OrderBy(v => VariantPricing.EffectivePrice(v.Price, product.Price))
                    .ThenBy(v => v.SortOrder)
                    .First();
            return EffectiveCompareAtPrice(cheapest, product);
        }

        var compareAtPrice = product.DiscountBasePrice ?? product.CompareAtPrice;
        return compareAtPrice > product.Price ? compareAtPrice : null;
    }

    /// <summary>Effective strikethrough price of one variant (§3.2); compared against the variant's effective price.</summary>
    internal static decimal? EffectiveCompareAtPrice(ProductVariant variant, Product product)
    {
        var compareAtPrice = variant.DiscountBasePrice ?? variant.CompareAtPrice;
        return compareAtPrice > VariantPricing.EffectivePrice(variant.Price, product.Price) ? compareAtPrice : null;
    }

    /// <summary>Effective strikethrough price of one variant without its owning product (no inheritance context).</summary>
    internal static decimal? EffectiveCompareAtPrice(ProductVariant variant)
    {
        var compareAtPrice = variant.DiscountBasePrice ?? variant.CompareAtPrice;
        return compareAtPrice > variant.Price ? compareAtPrice : null;
    }

    /// <summary>Shop-wide placeholder image, resolved once per request rather than once per card.</summary>
    internal static string? ResolveDefaultImageUrl(string? defaultImageStoragePath, IFileStorageService storage) =>
        string.IsNullOrWhiteSpace(defaultImageStoragePath) ? null : storage.GetPublicUrl(defaultImageStoragePath);
}
