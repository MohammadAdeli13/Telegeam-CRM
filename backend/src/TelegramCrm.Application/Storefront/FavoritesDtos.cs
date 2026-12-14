namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Wishlist page of one shop (v0.6.0-contract §8.1 route 1): the same card contract as the catalogue plus the
/// flat <c>productIds</c> array the Mini App uses to hydrate every heart in one pass.
/// </summary>
public sealed record StorefrontFavoriteProductsDto(
    IReadOnlyList<StorefrontProductSummaryDto> Items,
    int Total,
    int Page,
    int PageSize,
    IReadOnlyList<Guid> ProductIds);

/// <summary>
/// Light header hydration (v0.6.0-contract §8.1 route 7). Deliberately two scalars: the anonymous shop payload
/// stays cacheable and the shell learns only «is this shop saved» and «how many hearts do I have here».
/// </summary>
public sealed record StorefrontFavoritesSummaryDto(bool IsFavoriteShop, int FavoriteProductCount);

/// <summary>One saved shop in the customer's «my shops» list, newest first.</summary>
public sealed record FavoriteShopDto(
    Guid Id,
    string Slug,
    string Name,
    string? LogoUrl,
    DateTimeOffset SavedAtUtc);

/// <summary>Envelope of <c>GET /customer/favorite-shops</c> (contract §8.1 route 8).</summary>
public sealed record FavoriteShopListDto(IReadOnlyList<FavoriteShopDto> Items);

/// <summary>Body of the two idempotent «save» mutations (routes 2 and 5).</summary>
public sealed record FavoriteStateDto(bool IsFavorite);

/// <summary>«خبرم کن موجود شد» state of the signed-in customer for one product.</summary>
public sealed record BackInStockStatusDto(bool Subscribed);
