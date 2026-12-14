namespace TelegramCrm.Domain.Enums;

/// <summary>
/// Anti-spam state of the low-stock / out-of-stock seller alert of one product (v0.6.0 §4).
/// </summary>
/// <remarks>
/// The value is the last alert the shop has already received for the current downward cycle, so a
/// 5 → 4 → 3 → 2 slide sends at most one low-stock message and one out-of-stock message, and a top-up
/// above the tenant threshold resets the machine to <see cref="None"/>.
/// </remarks>
public enum ProductLowStockAlertState
{
    /// <summary>No alert sent for this cycle; the next threshold crossing is allowed to notify.</summary>
    None = 0,

    /// <summary>A low-stock alert was sent; another one is only sent after a top-up above the threshold.</summary>
    LowNotified = 1,

    /// <summary>An out-of-stock alert was sent; only a top-up above the threshold re-arms the machine.</summary>
    OutOfStockNotified = 2,
}
