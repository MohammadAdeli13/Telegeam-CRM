using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// One token contract for «a product of the current shop» (v0.6.0 §1/§4). The Mini App addresses products either
/// by the legacy GUID or by the 22-character <see cref="ProductShortId"/> deep-link token, and a malformed token
/// must be a 404 — never a 400 — so a wrong id shape stays indistinguishable from a missing product. Extracted so
/// the wishlist and the back-in-stock subscription cannot drift apart on that rule.
/// </summary>
internal static class StorefrontProductLookup
{
    internal static async Task<Product> ResolveAsync(
        IAppDbContext db,
        string productId,
        bool requireActive,
        CancellationToken cancellationToken)
    {
        var resolved = Guid.TryParse(productId, out var parsed)
            ? parsed
            : ProductShortId.TryDecode(productId, out var decoded) ? decoded : (Guid?)null;

        if (resolved is not { } id)
        {
            throw new NotFoundException("product_not_found", "Product was not found.");
        }

        var query = db.Products.AsNoTracking().Where(p => p.Id == id);
        if (requireActive)
        {
            query = query.Where(p => p.IsActive);
        }

        return await query.FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false)
            ?? throw new NotFoundException("product_not_found", "Product was not found.");
    }
}
