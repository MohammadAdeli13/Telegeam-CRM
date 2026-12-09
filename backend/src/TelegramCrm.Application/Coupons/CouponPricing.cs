using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Coupons;

/// <summary>Pure eligibility and discount policy shared by coupon preview and checkout.</summary>
public static class CouponPricing
{
    /// <summary>Checks coupon eligibility in the contract-defined precedence order.</summary>
    public static void EnsureEligible(Coupon? coupon, decimal subtotal, DateTimeOffset now)
    {
        if (coupon is null)
        {
            throw new DomainException("coupon_not_found", "Coupon was not found.");
        }

        if (!coupon.IsActive)
        {
            throw new DomainException("coupon_inactive", "Coupon is inactive.");
        }

        if (coupon.StartsAt.HasValue && now < coupon.StartsAt.Value)
        {
            throw new DomainException("coupon_not_started", "Coupon is not available yet.");
        }

        if (coupon.ExpiresAt.HasValue && now > coupon.ExpiresAt.Value)
        {
            throw new DomainException("coupon_expired", "Coupon has expired.");
        }

        if (coupon.UsageLimit.HasValue && coupon.UsedCount >= coupon.UsageLimit.Value)
        {
            throw new DomainException("coupon_usage_limit_reached", "Coupon usage limit has been reached.");
        }

        if (coupon.MinOrderAmount.HasValue && subtotal < coupon.MinOrderAmount.Value)
        {
            throw new DomainException("coupon_min_order_not_met", "Order does not meet the coupon minimum.");
        }
    }

    /// <summary>Calculates a non-negative discount, rounded down to currency precision.</summary>
    public static decimal CalculateDiscount(Coupon coupon, decimal subtotal)
    {
        if (subtotal <= 0m)
        {
            return 0m;
        }

        var rawDiscount = coupon.Type switch
        {
            CouponType.Percent => decimal.Floor(subtotal * coupon.Value / 100m),
            CouponType.Fixed => coupon.Value,
            _ => throw new ArgumentOutOfRangeException(nameof(coupon), "Unknown coupon type."),
        };

        if (coupon.Type == CouponType.Percent && coupon.MaxDiscountAmount.HasValue)
        {
            rawDiscount = Math.Min(rawDiscount, coupon.MaxDiscountAmount.Value);
        }

        return Math.Clamp(rawDiscount, 0m, subtotal);
    }

    /// <summary>Trims and uppercases a coupon code using invariant casing.</summary>
    public static string NormalizeCode(string code) => code.Trim().ToUpperInvariant();
}
