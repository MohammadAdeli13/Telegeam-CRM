using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// A shop. Root of tenancy; <see cref="Slug"/> is the globally unique storefront key.
/// There is no per-tenant bot token in the MVP (contract v1.2 §2).
/// </summary>
public class Tenant : Entity
{
    public string Slug { get; set; } = string.Empty;

    public string Name { get; set; } = string.Empty;

    public string DefaultLanguage { get; set; } = "fa";

    public string Currency { get; set; } = "IRT";

    public bool IsActive { get; set; } = true;

    public string? LogoStoragePath { get; set; }

    public string? DefaultProductImageStoragePath { get; set; }

    /// <summary>
    /// When <c>false</c> (default), non-card-to-card orders auto-confirm on placement and
    /// card-to-card orders auto-confirm upon receipt verification.
    /// </summary>
    public bool RequireOrderApproval { get; set; }

    /// <summary>
    /// When <c>false</c> (the default) the storefront shows only available / out-of-stock; when
    /// <c>true</c> it also shows the exact quantity in stock.
    /// </summary>
    public bool ShowStockCount { get; set; }

    /// <summary>
    /// Stock level at or below which the merchant panel flags a product as low stock.
    /// <c>0</c> disables the badge entirely.
    /// </summary>
    public int LowStockThreshold { get; set; } = 5;

    /// <summary>Next sequential human-friendly order number issued for this shop (starts at 1001).</summary>
    public int NextOrderNumber { get; set; } = 1001;

    /// <summary>
    /// Legacy shop-level payment deadline in minutes. Unused as of v0.5.0: card-to-card orders never expire, so
    /// nothing reads or writes this any more. The column is kept (no destructive migration) and ignored.
    /// </summary>
    public int PaymentExpiryMinutes { get; set; } = 60;

    public bool EnableCardToCard { get; set; }

    public bool EnablePayOnDelivery { get; set; } = true;

    public string? CardNumber { get; set; }

    public string? CardHolderName { get; set; }

    public string? BankName { get; set; }

    /// <summary>Public Telegram channel handle or invite link the shop posts products to (nullable).</summary>
    public string? TelegramChannel { get; set; }

    /// <summary>
    /// Tenant-level feature flags as a JSON object of flag key to boolean (v0.4.0 §2.1). Missing or malformed
    /// content is read as «everything off»; the column is never the client's to write except through the
    /// owner-only features endpoint.
    /// </summary>
    /// <remarks>
    /// v0.5.0: shops are created with every flag on. That seed lives in <c>TenantFeatureFlags.Default</c> (the
    /// creation path writes it and the column default is the same JSON); this CLR initializer stays "{}" because
    /// the domain layer must not depend on the application layer, and because a value that never reaches the
    /// database is not a shop default.
    /// </remarks>
    public string FeatureFlags { get; set; } = "{}";

    /// <summary>
    /// Opt-in public web catalog (ADR-0015 §3.1). When <c>false</c> (the default) the four public
    /// storefront GETs stay behind the Mini App gate, i.e. today's behaviour.
    /// </summary>
    public bool AllowPublicWebCatalog { get; set; }

    public ICollection<TenantMember> Members { get; set; } = new List<TenantMember>();

    public ICollection<TenantInvitation> Invitations { get; set; } = new List<TenantInvitation>();
}
