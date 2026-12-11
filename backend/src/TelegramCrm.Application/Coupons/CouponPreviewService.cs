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
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly StorefrontService _storefront;

    public CouponPreviewService(
        IAppDbContext db,
        ITenantContext tenantContext,
        ICurrentUser currentUser,
        IClock clock,
        StorefrontService storefront)
    {
        _db = db;
        _tenantContext = tenantContext;
        _currentUser = currentUser;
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
        // Buyer conditions are part of eligibility, so a preview never shows a total the checkout
        // would then refuse. Both helpers are shared with StorefrontService.PlaceOrderAsync.
        var customerId = await ResolveCustomerIdAsync(cancellationToken).ConfigureAwait(false);
        await CouponEligibility.EnsureCustomerHasTagAsync(_db, coupon!, customerId, cancellationToken).ConfigureAwait(false);
        var cartHasDiscountedProduct = await _storefront
            .CartContainsDiscountedProductAsync(request.Items, cancellationToken)
            .ConfigureAwait(false);
        CouponEligibility.EnsureDiscountedProductsAllowed(coupon!, cartHasDiscountedProduct);
        var discount = CouponPricing.CalculateDiscount(coupon!, cart.SubtotalAmount);
        return new CouponPreviewDto(code, coupon!.Type == CouponType.Percent ? "percent" : "fixed", coupon.Value,
            discount, cart.SubtotalAmount, cart.ShippingAmount,
            Math.Max(0m, cart.SubtotalAmount - discount + cart.ShippingAmount), cart.Currency);
    }

    /// <summary>
    /// The current tenant's customer row for the authenticated Telegram user, or <c>null</c>. No row means
    /// "no tags in this shop", which the tag gate reports as 422 — never 404, so neither coupons nor
    /// customers leak existence information.
    /// </summary>
    private async Task<Guid?> ResolveCustomerIdAsync(CancellationToken cancellationToken)
    {
        if (_currentUser.TelegramUserId is not { } telegramUserId)
        {
            return null;
        }

        return await _db.Customers
            .AsNoTracking()
            .Where(c => c.TelegramUserId == telegramUserId)
            .Select(c => (Guid?)c.Id)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);
    }
}
