namespace TelegramCrm.Domain.Variants;

/// <summary>
/// Central price helpers for the v0.9.0 variant model. The single source of truth for the
/// "variant price or inherit the product base price" rule, so Application/B2 and storefront
/// paths never re-derive it inline.
/// </summary>
public static class VariantPricing
{
    /// <summary>
    /// The effective price of a product with an optional variant: <paramref name="variantPrice"/> when set,
    /// otherwise the product base price. NULL variant price means "inherit" (v0.9.0).
    /// </summary>
    public static decimal EffectivePrice(decimal? variantPrice, decimal productPrice) => variantPrice ?? productPrice;

    /// <summary>The effective price of a variant; requires <see cref="Entities.ProductVariant.Product"/> loaded.</summary>
    public static decimal EffectivePrice(this Entities.ProductVariant variant)
    {
        ArgumentNullException.ThrowIfNull(variant);
        ArgumentNullException.ThrowIfNull(variant.Product);

        return EffectivePrice(variant.Price, variant.Product.Price);
    }

    /// <summary>
    /// The storefront "From X" rule: when the cheapest and most expensive effective prices differ,
    /// the listing shows a range instead of a single price.
    /// </summary>
    public static bool HasPriceRange(decimal minEffectivePrice, decimal maxEffectivePrice) =>
        minEffectivePrice < maxEffectivePrice;
}
