using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// A customer order. The status may only change through <see cref="TransitionTo"/>,
/// which enforces the state machine of contract v1.2 §3.
/// </summary>
public class Order : Entity, ITenantOwned
{
    private static readonly Dictionary<OrderStatus, OrderStatus[]> _allowedEdges = new()
    {
        [OrderStatus.Pending] = [OrderStatus.Confirmed, OrderStatus.Cancelled],
        [OrderStatus.Confirmed] = [OrderStatus.Preparing, OrderStatus.Cancelled],
        [OrderStatus.Preparing] = [OrderStatus.Shipped, OrderStatus.Cancelled],
        [OrderStatus.Shipped] = [OrderStatus.Delivered, OrderStatus.Cancelled],
        [OrderStatus.Delivered] = [],
        [OrderStatus.Cancelled] = [],
    };

    public Guid TenantId { get; set; }

    public Guid CustomerId { get; set; }

    /// <summary>Human-friendly sequential order number unique within the tenant (e.g. 1001).</summary>
    public int OrderNumber { get; set; }

    public OrderStatus Status { get; private set; } = OrderStatus.Pending;

    public decimal SubtotalAmount { get; set; }

    public decimal ShippingAmount { get; set; }

    public decimal TotalAmount { get; set; }

    /// <summary>Coupon identifier captured at placement; intentionally has no foreign key.</summary>
    public Guid? CouponId { get; set; }

    /// <summary>Normalized coupon code captured at placement, independent of coupon lifetime.</summary>
    public string? CouponCode { get; set; }

    /// <summary>Coupon discount captured at placement.</summary>
    public decimal CouponDiscountAmount { get; set; }

    /// <summary>
    /// Currency snapshot of the owning shop taken at order creation (ADR-0002 §3.1). It is
    /// written exactly once, on insert, and never rewritten — so a later shop currency change
    /// cannot silently re-label historical amounts.
    /// </summary>
    public string Currency { get; set; } = "IRT";

    public Guid? ShippingMethodId { get; set; }

    public string? ShippingMethodNameSnapshot { get; set; }

    public bool IsShippingPayAtDestination { get; set; }

    public string? RecipientName { get; set; }

    public string? RecipientPhone { get; set; }

    public string? ShippingProvince { get; set; }

    public string? ShippingCity { get; set; }

    public string? ShippingAddressSnapshot { get; set; }

    public string? ShippingPostalCode { get; set; }

    public PaymentMethod PaymentMethod { get; set; } = PaymentMethod.None;

    public PaymentStatus PaymentStatus { get; set; } = PaymentStatus.NotRequired;

    public string? ReceiptStoragePath { get; set; }

    public DateTimeOffset? ReceiptSubmittedAt { get; set; }

    public DateTimeOffset? PaymentVerifiedAt { get; set; }

    public Guid? PaymentVerifiedByUserId { get; set; }

    public string? PaymentRejectionReason { get; set; }

    public DateTimeOffset? PaymentExpiresAt { get; set; }

    /// <summary>
    /// When the pre-deadline payment reminder was claimed (W1): the value doubles as the once-only claim
    /// token — a conditional update writes it only while it is still <c>null</c>, so a second tick or a
    /// second worker cannot queue a second reminder. It never affects expiry: the auto-cancel path keys
    /// off <see cref="PaymentExpiresAt"/> alone (ADR-0008 §1).
    /// </summary>
    public DateTimeOffset? PaymentReminderSentAt { get; set; }

    public string? CarrierName { get; set; }

    public string? TrackingCode { get; set; }

    public DateTimeOffset? ShippedAt { get; set; }

    public string? Note { get; set; }

    public DateTimeOffset PlacedAt { get; set; }

    public uint RowVersion { get; set; }

    public Customer? Customer { get; set; }

    public ICollection<OrderItem> Items { get; set; } = new List<OrderItem>();

    public ICollection<OrderStatusHistory> StatusHistory { get; set; } = new List<OrderStatusHistory>();

    /// <summary>True when the target state is one of the legal edges from <paramref name="from"/>.</summary>
    public static bool CanTransition(OrderStatus from, OrderStatus to) =>
        _allowedEdges.TryGetValue(from, out var targets) && Array.IndexOf(targets, to) >= 0;

    /// <summary>True when entering <paramref name="status"/> must restore stock (contract v1.2 §3.4).</summary>
    public static bool RestoresStock(OrderStatus status) => status == OrderStatus.Cancelled;

    /// <summary>
    /// Moves the order to <paramref name="target"/>. Throws
    /// <see cref="InvalidOrderStatusTransitionException"/> for any edge that is not legal,
    /// including any transition out of a terminal state.
    /// </summary>
    public void TransitionTo(OrderStatus target)
    {
        if (!CanTransition(Status, target))
        {
            throw new InvalidOrderStatusTransitionException(Status, target);
        }

        Status = target;
    }
}
