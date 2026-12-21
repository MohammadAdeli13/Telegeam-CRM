using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Per-product (or per-variant, v0.9.0) digital delivery configuration (v0.6.0 §2.6). Product-level rows keep
/// <c>VariantId = NULL</c>; variant-scoped rows point at exactly one variant. The unique index
/// <c>UX_ProductDigitalConfigs_Tenant_Product_Variant</c> guarantees at most one configuration per scope.
/// </summary>
/// <remarks>
/// The row is optional: a product without a row is "no digital delivery" (<see cref="DigitalDeliveryType.None"/>).
/// It is never encrypted — the secret material is the code pool and the uploaded file, both of which are protected by
/// DTO isolation and ownership checks, not by container-local DataProtection keys (§3.0 of the request document).
/// </remarks>
public class ProductDigitalConfig : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    /// <summary>Required FK to <see cref="Product"/> (no longer the primary key, v0.9.0).</summary>
    public Guid ProductId { get; set; }

    /// <summary>NULL = product-level configuration; non-NULL = variant-scoped configuration (v0.9.0).</summary>
    public Guid? VariantId { get; set; }

    /// <summary>Master switch; <c>false</c> hides every digital surface for the product.</summary>
    public bool Enabled { get; set; }

    public DigitalDeliveryType DeliveryType { get; set; } = DigitalDeliveryType.None;

    /// <summary>Static payload handed to every buyer; only meaningful for <see cref="DigitalDeliveryType.StaticContent"/>.</summary>
    public string? StaticContentText { get; set; }

    /// <summary>Free-text note shown next to the delivered items («توضیح همراه تحویل»).</summary>
    public string? DeliveryNote { get; set; }

    /// <summary>When on, adding/removing unclaimed codes moves <see cref="Product.Stock"/> by the same amount (§3.4).</summary>
    public bool SyncStockWithCodePool { get; set; } = true;

    /// <summary>Server-side storage path of the file asset. Never leaves the server: the buyer gets a download token.</summary>
    public string? FileStoragePath { get; set; }

    public string? FileName { get; set; }

    public string? FileContentType { get; set; }

    public long? FileSizeBytes { get; set; }

    public Product? Product { get; set; }

    /// <summary>Variant this configuration is scoped to; NULL for product-level rows (v0.9.0).</summary>
    public ProductVariant? Variant { get; set; }
}
