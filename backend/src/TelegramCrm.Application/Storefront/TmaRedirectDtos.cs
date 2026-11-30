namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Answer of <c>GET /api/v1/public/tma-redirect?shopSlug=</c> (ADR-0003 §3.4). Deliberately tiny:
/// a slug, a display name, the Mini App link, and a boolean. Never any catalogue, price, order, or
/// count data.
/// </summary>
public sealed record TmaRedirectDto(
    string ShopSlug,
    string? ShopName,
    string? MiniAppUrl,
    bool Found);
