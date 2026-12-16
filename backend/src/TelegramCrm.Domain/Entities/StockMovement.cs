using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Append-only ledger of every stock change for one product (v0.3.0-b7 §1.4).
/// </summary>
/// <remarks>
/// Written in the same transaction as the stock update it describes, so the ledger cannot drift from
/// <see cref="Product.Stock"/>. <see cref="StockBefore"/>/<see cref="StockAfter"/> are the bracketing values
/// after the update, i.e. <c>StockAfter - StockBefore == Delta</c> always holds.
/// </remarks>
public class StockMovement : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>
    /// The variant whose stock moved, when the product has variants (v0.7.0 §2.2). When set,
    /// <see cref="StockBefore"/>/<see cref="StockAfter"/> are <em>variant</em> stock bracketing values;
    /// when <c>null</c> they are the product stock values, exactly as before. FK <c>RESTRICT</c>: the
    /// append-only ledger blocks hard-deleting a variant that has ever moved stock.
    /// </summary>
    public Guid? VariantId { get; set; }

    /// <summary>Signed change: positive restock, negative sale/adjustment.</summary>
    public int Delta { get; set; }

    public int StockBefore { get; set; }

    public int StockAfter { get; set; }

    public StockMovementSource Source { get; set; }

    /// <summary>Merchant-entered reason, only meaningful for <see cref="StockMovementSource.ManualAdjustment"/>.</summary>
    public string? Reason { get; set; }

    public Guid? OrderId { get; set; }

    /// <summary>Human-facing order number, denormalised so the history survives order deletion rules.</summary>
    public int? OrderNumber { get; set; }

    /// <summary>Event time; the ordering key of the history page.</summary>
    public DateTimeOffset CreatedAtUtc { get; set; }

    public ProductVariant? Variant { get; set; }
}
