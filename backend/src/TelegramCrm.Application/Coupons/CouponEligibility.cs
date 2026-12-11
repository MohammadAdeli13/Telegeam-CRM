using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Coupons;

/// <summary>
/// Buyer-side coupon conditions that the priced cart cannot answer on its own (tag ownership and
/// struck-through products). Preview and checkout both call these helpers, so the two routes accept and
/// reject exactly the same coupons for exactly the same reasons.
/// </summary>
public static class CouponEligibility
{
    /// <summary>Structured code for a tag-restricted coupon used by a customer who does not hold the tag (HTTP 422).</summary>
    public const string CustomerTagRequiredCode = "coupon_customer_tag_required";

    /// <summary>Structured code for a coupon that refuses struck-through products in the cart (HTTP 422).</summary>
    public const string NotAllowedOnDiscountedCode = "coupon_not_allowed_on_discounted";

    /// <summary>
    /// The storefront's single definition of a discounted line:
    /// <c>(DiscountBasePrice ?? CompareAtPrice) &gt; Price</c> — the same expression that renders the
    /// struck-through price and feeds the <c>onSaleOnly</c> filter. <c>CompareAtPrice</c> alone would miss a
    /// bulk-discounted product, which carries <c>DiscountBasePrice</c> and a null <c>CompareAtPrice</c>.
    /// </summary>
    public static bool IsDiscounted(Product product) =>
        (product.DiscountBasePrice ?? product.CompareAtPrice) > product.Price;

    /// <summary>
    /// Enforces the coupon's tag restriction. A missing customer row is treated as "does not hold the tag"
    /// (422 <c>coupon_customer_tag_required</c>), never as a lookup miss, so the response is no existence
    /// oracle for coupons or customers.
    /// </summary>
    public static async Task EnsureCustomerHasTagAsync(
        IAppDbContext db,
        Coupon coupon,
        Guid? customerId,
        CancellationToken cancellationToken)
    {
        if (coupon.ApplicableTagId is not { } tagId)
        {
            return;
        }

        if (customerId is null)
        {
            throw CustomerTagRequired();
        }

        var holdsTag = await db.CustomerTags
            .AsNoTracking()
            .AnyAsync(row => row.CustomerId == customerId.Value && row.TagId == tagId, cancellationToken)
            .ConfigureAwait(false);

        if (!holdsTag)
        {
            throw CustomerTagRequired();
        }
    }

    /// <summary>Rejects the coupon when any line of the server-priced cart is struck through.</summary>
    public static void EnsureDiscountedProductsAllowed(Coupon coupon, bool cartHasDiscountedProduct)
    {
        if (!coupon.AllowOnDiscountedProducts && cartHasDiscountedProduct)
        {
            throw new DomainException(
                NotAllowedOnDiscountedCode,
                "This coupon cannot be used on discounted products.");
        }
    }

    private static DomainException CustomerTagRequired() =>
        new(CustomerTagRequiredCode, "This coupon is restricted to customers with a specific tag.");
}
