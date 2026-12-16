using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Inventory;

/// <summary>
/// Appends one row to the stock ledger (v0.3.0-b7 §1.4).
/// </summary>
/// <remarks>
/// Callers pass the post-update stock and the signed delta; the bracketing "before" value is derived
/// (<c>StockAfter - Delta</c>) so <c>StockAfter - StockBefore == Delta</c> cannot drift. The row is only
/// added to the change tracker — the caller's <c>SaveChanges</c>, inside the same transaction as the update,
/// makes it durable.
/// </remarks>
public static class StockLedger
{
    public const int MaxReasonLength = 512;

    public static StockMovement Record(
        Guid tenantId,
        Guid productId,
        int delta,
        int stockAfter,
        StockMovementSource source,
        DateTimeOffset occurredAt,
        string? reason = null,
        Guid? orderId = null,
        int? orderNumber = null,
        Guid? variantId = null)
    {
        return new StockMovement
        {
            TenantId = tenantId,
            ProductId = productId,
            VariantId = variantId,
            Delta = delta,
            StockBefore = stockAfter - delta,
            StockAfter = stockAfter,
            Source = source,
            Reason = Trim(reason, MaxReasonLength),
            OrderId = orderId,
            OrderNumber = orderNumber,
            CreatedAtUtc = occurredAt,
            CreatedAt = occurredAt,
            UpdatedAt = occurredAt,
        };
    }

    /// <summary>Adds the row to the context without saving it.</summary>
    public static void Add(IAppDbContext db, StockMovement movement) => db.StockMovements.Add(movement);

    private static string? Trim(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var trimmed = value.Trim();
        return trimmed.Length <= max ? trimmed : trimmed[..max];
    }
}
