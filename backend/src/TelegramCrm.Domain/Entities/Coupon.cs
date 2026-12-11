using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>A tenant-scoped discount code with bounded lifetime and optional usage limit.</summary>
public sealed class Coupon : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public string Code { get; set; } = string.Empty;

    public CouponType Type { get; set; }

    public decimal Value { get; set; }

    public decimal? MinOrderAmount { get; set; }

    public decimal? MaxDiscountAmount { get; set; }

    public int? UsageLimit { get; set; }

    public int UsedCount { get; set; }

    public DateTimeOffset? StartsAt { get; set; }

    public DateTimeOffset? ExpiresAt { get; set; }

    public bool IsActive { get; set; } = true;

    /// <summary>
    /// Optional customer-tag restriction: the coupon is usable only by a customer holding this tag in
    /// the same tenant. <c>null</c> means "every customer", which is every pre-v0.3.0-c row.
    /// </summary>
    public Guid? ApplicableTagId { get; set; }

    /// <summary>
    /// When <c>false</c>, a cart/order line carrying a struck-through product
    /// (<c>(DiscountBasePrice ?? CompareAtPrice) &gt; Price</c>) rejects the coupon. Defaults to
    /// <c>true</c> so legacy rows and existing coupons keep their exact behaviour.
    /// </summary>
    public bool AllowOnDiscountedProducts { get; set; } = true;
}
