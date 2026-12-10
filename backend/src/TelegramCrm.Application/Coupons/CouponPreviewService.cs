using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Coupons;

/// <summary>Validates buyer coupons using the storefront's authoritative cart pricing path.</summary>
public sealed class CouponPreviewService
{
    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly IClock _clock;
    private readonly StorefrontService _storefront;

    public CouponPreviewService(IAppDbContext db, ITenantContext tenantContext, IClock clock, StorefrontService storefront)
    {
        _db = db;
        _tenantContext = tenantContext;
        _clock = clock;
        _storefront = storefront;
    }

    public async Task<CouponPreviewDto> ValidateAsync(CouponPreviewRequest request, CancellationToken cancellationToken = default)
    {
        // Whitespace input is refused before any lookup so the buyer never sees coupon_not_found.
        CouponRequestRules.EnsureCodeHasNoWhitespace(request.Code);
        var cart = await _storefront.ValidateCartAsync(new ValidateCartRequest(request.Items, request.ShippingMethodId), cancellationToken)
            .ConfigureAwait(false);
        if (!cart.IsValid)
        {
            var error = cart.Items.FirstOrDefault(item => !item.IsAvailable)?.Issue;
            throw new DomainException(error is "insufficient_stock" ? "insufficient_stock" : "product_not_available", "Cart contains an unavailable item.");
        }

        var tenantId = _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id : throw new InvalidOperationException("CouponPreviewService ran without a resolved tenant.");
        // Codes are case-sensitive: exact, ordinal equality against the stored value.
        var code = request.Code;
        var coupon = await _db.Coupons.AsNoTracking()
            .FirstOrDefaultAsync(c => c.TenantId == tenantId && c.Code == code, cancellationToken)
            .ConfigureAwait(false);
        CouponPricing.EnsureEligible(coupon, cart.SubtotalAmount, _clock.UtcNow);
        var discount = CouponPricing.CalculateDiscount(coupon!, cart.SubtotalAmount);
        return new CouponPreviewDto(code, coupon!.Type == CouponType.Percent ? "percent" : "fixed", coupon.Value,
            discount, cart.SubtotalAmount, cart.ShippingAmount,
            Math.Max(0m, cart.SubtotalAmount - discount + cart.ShippingAmount), cart.Currency);
    }
}
