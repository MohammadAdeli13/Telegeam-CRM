using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Resolves a shared shop link into a Mini App deep link without authentication (ADR-0003 §3.4).
/// </summary>
/// <remarks>
/// Fail closed: an unknown slug, an inactive shop, or an unconfigured bot all answer
/// <c>found: false</c> with nulls. Unknown and inactive are indistinguishable on purpose.
/// </remarks>
public sealed class TmaRedirectService
{
    private readonly IAppDbContext _db;
    private readonly MiniAppLinkBuilder _miniAppLinks;

    public TmaRedirectService(IAppDbContext db, MiniAppLinkBuilder miniAppLinks)
    {
        _db = db;
        _miniAppLinks = miniAppLinks;
    }

    public async Task<TmaRedirectDto> ResolveAsync(
        string? shopSlug,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(shopSlug))
        {
            throw new DomainException("invalid_shop_slug", "Query parameter 'shopSlug' is required.");
        }

        var slug = shopSlug.Trim().ToLowerInvariant();

        var shop = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Slug == slug && t.IsActive)
            .Select(t => new { t.Slug, t.Name })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (shop is null)
        {
            return new TmaRedirectDto(slug, null, null, Found: false);
        }

        var miniAppUrl = _miniAppLinks.BuildShopLink(shop.Slug);
        if (miniAppUrl is null)
        {
            // A found:true with a null URL would push the client into a broken redirect.
            return new TmaRedirectDto(slug, null, null, Found: false);
        }

        return new TmaRedirectDto(shop.Slug, shop.Name, miniAppUrl, Found: true);
    }
}
