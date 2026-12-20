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

    /// <summary>
    /// The effective "on sale" test for one variant row (v0.9.0 Axis 2 §2.7): the captured bulk base (or
    /// legacy compare-at) against <c>Price ?? productPrice</c>. Null-safe: a variant whose price is not set
    /// inherits the product price, so an inheriting variant is on sale exactly when its product is.
    /// </summary>
    public static bool IsDiscounted(Entities.ProductVariant variant, decimal productPrice) =>
        (variant.DiscountBasePrice ?? variant.CompareAtPrice) > EffectivePrice(variant.Price, productPrice);
}
