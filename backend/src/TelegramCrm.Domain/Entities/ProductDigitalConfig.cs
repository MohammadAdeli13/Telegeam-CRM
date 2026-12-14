using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Per-product digital delivery configuration (v0.6.0 §2.6). One row at most per product, keyed by the product itself
/// (shared primary key, 1:1) so a product can never end up with two competing configurations.
/// </summary>
/// <remarks>
/// The row is optional: a product without a row is "no digital delivery" (<see cref="DigitalDeliveryType.None"/>).
/// It is never encrypted — the secret material is the code pool and the uploaded file, both of which are protected by
/// DTO isolation and ownership checks, not by container-local DataProtection keys (§3.0 of the request document).
/// </remarks>
public class ProductDigitalConfig : ITenantOwned
{
    /// <summary>Shared primary key with <see cref="Product"/>.</summary>
    public Guid ProductId { get; set; }

    public Guid TenantId { get; set; }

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

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset UpdatedAt { get; set; }

    public Product? Product { get; set; }
}
