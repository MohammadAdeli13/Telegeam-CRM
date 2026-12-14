namespace TelegramCrm.Domain.Enums;

/// <summary>
/// Lifecycle of one <c>OrderDigitalDeliveries</c> row (v0.6.0 §2.8, §3.3). A row is written once per order item and
/// then only ever moves forward; <see cref="Delivered"/> is terminal for the item and is never rolled back — not even
/// when the order is cancelled (§3.5), because the buyer already saw the secret.
/// </summary>
public enum DigitalDeliveryStatus
{
    /// <summary>Nothing claimed yet; the item still needs to be delivered.</summary>
    Pending = 0,

    /// <summary>The buyer's secret is claimable through the token path / visible on the order.</summary>
    Delivered = 1,

    /// <summary>The pool ran dry before the item's quantity could be claimed; all-or-nothing, nothing was reserved.</summary>
    OutOfStock = 2,

    /// <summary>Delivery was attempted and failed for an operational reason (storage, upload); retryable.</summary>
    Failed = 3,
}
