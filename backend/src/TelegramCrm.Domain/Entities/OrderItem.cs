using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One line of an order. Product name and unit price are snapshotted at order time so a
/// later catalogue edit never rewrites history.
/// </summary>
public class OrderItem : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid OrderId { get; set; }

    public Guid ProductId { get; set; }

    public string ProductNameSnapshot { get; set; } = string.Empty;

    public decimal UnitPrice { get; set; }

    public int Quantity { get; set; }

    /// <summary>
    /// The variant bought on this line, when the product has variants (v0.7.0 §2.1). <c>NULL</c> for a
    /// simple-product line. FK <c>RESTRICT</c>: an ordered variant can never be hard-deleted.
    /// </summary>
    public Guid? VariantId { get; set; }

    /// <summary>Variant label frozen at placement; later variant edits never rewrite order history.</summary>
    public string? VariantLabelSnapshot { get; set; }

    /// <summary>Variant SKU frozen at placement; merchant-only, never on a storefront projection (§3.4).</summary>
    public string? VariantSkuSnapshot { get; set; }

    /// <summary>
    /// Variant options frozen at placement as a <c>jsonb</c> array of
    /// <c>{name,value,attributeCode,optionValueCode,unitCode}</c>; <c>null</c> for variant-less lines.
    /// </summary>
    public string? VariantOptionsSnapshotJson { get; set; }

    public Order? Order { get; set; }

    public ProductVariant? Variant { get; set; }
}
