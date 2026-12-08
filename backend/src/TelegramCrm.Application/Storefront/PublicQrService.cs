using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.Application.Storefront;

/// <summary>Public QR resolution: active shops and visible products only, with identical null outcomes for all misses.</summary>
public sealed class PublicQrService(IAppDbContext db, MiniAppLinkBuilder links, ILogger<PublicQrService> logger)
{
    public async Task<PublicQrPayload?> ResolveAsync(string slug, string? shortId = null, CancellationToken cancellationToken = default)
    {
        // A public read deliberately bypasses the caller's tenant filter, then explicitly constrains every set
        // to the active shop resolved by slug. Never allow a merchant token to select another shop's product.
        var normalized = slug.Trim().ToLowerInvariant();
        var shop = await db.Tenants.AsNoTracking().Where(t => t.Slug == normalized && t.IsActive)
            .Select(t => new { t.Id, t.Slug }).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (shop is null)
        {
            return null;
        }
        string? link;
        if (shortId is null)
        {
            link = links.BuildShopLink(shop.Slug);
        }
        else
        {
            if (!ProductShortId.TryDecode(shortId, out var productId))
            {
                return null;
            }
            var product = await db.Products.IgnoreQueryFilters().AsNoTracking()
                .Where(p => p.TenantId == shop.Id && p.Id == productId && p.IsActive)
                .Select(p => new { p.Id, p.CategoryId }).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
            if (product is null)
            {
                return null;
            }
            var visibility = await StorefrontCategoryVisibility.LoadAsync(db.Categories.IgnoreQueryFilters(), shop.Id,
                logger, cancellationToken).ConfigureAwait(false);
            if (!visibility.IsStorefrontVisible(product.CategoryId))
            {
                return null;
            }
            link = links.BuildProductLink(shop.Slug, product.Id);
        }
        return link is null ? null : new PublicQrPayload(link, $"{(shortId is null ? "shop" : "product")}-{shop.Slug}-qr");
    }
}

/// <summary>Deep-link payload and filename stem; the HTTP surface chooses the file extension.</summary>
public sealed record PublicQrPayload(string Payload, string FileName);
