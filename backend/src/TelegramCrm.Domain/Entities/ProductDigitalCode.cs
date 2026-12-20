using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One entry of a product's digital code pool (v0.6.0 §2.7). A code is claimed exactly once, atomically, by one paid
/// order item; claiming never touches <see cref="Product.Stock"/> because the sale already decremented it.
/// </summary>
/// <remarks>
/// <see cref="CodeValue"/> is the only buyer-visible secret in the wave. It must never appear in a catalog, PDP or
/// merchant-product DTO, and never in a log line (§5.1 is a blocking rule). The unique index
/// <c>UX_ProductDigitalCodes_TenantProductCode</c> is case-<em>sensitive</em> on the trimmed value, so
/// <c>ABC-1</c> and <c>abc-1</c> can coexist — dedupe at import uses ordinal comparison to match the index.
/// </remarks>
public class ProductDigitalCode : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>Variant this code belongs to; NULL = product-level pool row (v0.9.0).</summary>
    public Guid? VariantId { get; set; }
    public ProductVariant? Variant { get; set; }

    /// <summary>The licence key / activation code, trimmed. Never logged, never serialised to a non-buyer DTO.</summary>
    public string CodeValue { get; set; } = string.Empty;

    /// <summary>True once a paid order item took the code. Cancelling the order never resets it (§3.5).</summary>
    public bool IsClaimed { get; set; }

    public Guid? ClaimedOrderId { get; set; }

    public Guid? ClaimedOrderItemId { get; set; }

    public DateTimeOffset? ClaimedAtUtc { get; set; }

    /// <summary>Pool insertion order — the claim query's <c>ORDER BY</c>, so the oldest code goes out first.</summary>
    public DateTimeOffset CreatedAtUtc { get; set; }

    public Product? Product { get; set; }
}
