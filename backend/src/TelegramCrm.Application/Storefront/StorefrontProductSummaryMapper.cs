using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// The single card projection of the Mini App catalog (v0.6.0 §1). Extracted from
/// <see cref="StorefrontService.ListProductsAsync"/> so the wishlist can return the *same* card shape without
/// duplicating the price/image/short-id rules — a favourite card and a catalog card must stay byte-identical.
/// </summary>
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
            product.CategoryId,
            product.Name,
            product.NameEn,
            product.Price,
            EffectiveCompareAtPrice(product),
            product.Stock,
            primary is null ? defaultImageUrl : storage.GetPublicUrl(primary.StoragePath),
            ProductShortId.Encode(product.Id),
            isFavorite);
    }

    /// <summary>
    /// The captured bulk-discount base takes precedence over the legacy compare-at value, and a strike price that
    /// is not actually higher than the live price is not a discount at all.
    /// </summary>
    internal static decimal? EffectiveCompareAtPrice(Product product)
    {
        var compareAtPrice = product.DiscountBasePrice ?? product.CompareAtPrice;
        return compareAtPrice > product.Price ? compareAtPrice : null;
    }

    /// <summary>Shop-wide placeholder image, resolved once per request rather than once per card.</summary>
    internal static string? ResolveDefaultImageUrl(string? defaultImageStoragePath, IFileStorageService storage) =>
        string.IsNullOrWhiteSpace(defaultImageStoragePath) ? null : storage.GetPublicUrl(defaultImageStoragePath);
}
