namespace TelegramCrm.Domain.Enums;

/// <summary>Why a product's stock changed (v0.3.0-b7 §1.4).</summary>
public enum StockMovementSource
{
    /// <summary>The merchant edited the stock by hand from the panel.</summary>
    ManualAdjustment = 0,

    /// <summary>Stock was reserved when a storefront order was placed.</summary>
    OrderPlaced = 1,

    /// <summary>Stock was returned because the merchant cancelled the order.</summary>
    OrderCancelled = 2,

    /// <summary>Stock was returned because the unpaid order expired automatically.</summary>
    OrderExpired = 3,

    /// <summary>Stock was raised because the merchant added codes to a digital code pool (v0.6.0 §3.4).</summary>
    DigitalCodeAdded = 4,

    /// <summary>Stock was lowered because the merchant deleted an unclaimed code pool entry (v0.6.0 §3.4).</summary>
    DigitalCodeRemoved = 5,
}
