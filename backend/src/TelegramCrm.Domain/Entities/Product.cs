using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// A sellable product. <see cref="RowVersion"/> is the concurrency token used by the
/// atomic stock decrement (contract v1.2 §3.3). Images live in <see cref="ProductImage"/>.
/// </summary>
public class Product : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    /// <summary>
    /// Optional legacy tenant-category link (PR-1b, v0.11.0 §6.2). Nullable since the merchant product
    /// form dropped the tenant-category selector: a product may now be filed only under its global
    /// taxonomy leaf. Deleting a referenced category is still blocked by <c>FK_Products_Category</c>
    /// (<c>ON DELETE RESTRICT</c>).
    /// </summary>
    public Guid? CategoryId { get; set; }

    /// <summary>
    /// Optional link to a global taxonomy leaf (v0.10.0 contract §3.1). Nullable, no default; the
    /// service layer enforces that the target is a depth-3 leaf. Deleting a referenced leaf is blocked
    /// by <c>FK_Products_GlobalCategory</c> (<c>ON DELETE RESTRICT</c>).
    /// </summary>
    public Guid? GlobalCategoryId { get; set; }

    public string Name { get; set; } = string.Empty;

    public string? NameEn { get; set; }

    public string? Description { get; set; }

    public decimal Price { get; set; }

    /// <summary>
    /// Merchant-only purchase cost. Never projected to any storefront response; converted with the
    /// same ratio/rounding as <see cref="Price"/> when the shop currency changes.
    /// </summary>
    public decimal? CostPrice { get; set; }

    /// <summary>
    /// Merchant-only stock-keeping unit, unique per tenant when present (partial unique index
    /// <c>UX_Products_Sku</c>). Never projected to any storefront response.
    /// </summary>
    public string? Sku { get; set; }

    /// <summary>
    /// Canonical specification sheet as a <c>jsonb</c> array of <c>{"key","value"}</c> rows
    /// (order preserved). Always at least <c>[]</c> — never <c>null</c>.
    /// </summary>
    public string SpecificationsJson { get; set; } = "[]";

    /// <summary>
    /// The pre-discount price shown struck through beside <see cref="Price"/>. Optional; when set it
    /// must be strictly greater than <see cref="Price"/> (mirrored by <c>CK_Products_CompareAtPrice</c>).
    /// </summary>
    public decimal? CompareAtPrice { get; set; }

    /// <summary>
    /// The price captured immediately before a bulk discount was applied (W4, ADR-0008 §4). It is the
    /// base every subsequent bulk apply computes from — <c>base = DiscountBasePrice ?? Price</c> — which is
    /// what makes re-applying a group discount idempotent instead of compounding, and what makes
    /// <c>clear</c> restore an exact number. Kept strictly apart from <see cref="CompareAtPrice"/>, whose
    /// merchandising meaning this feature never writes. Always written together with <see cref="Price"/>
    /// by the bulk-discount path only; <c>NULL</c> means "no bulk discount active".
    /// </summary>
    public decimal? DiscountBasePrice { get; set; }

    public int Stock { get; set; }

    /// <summary>
    /// Last low-stock alert already sent to the shop for this stock cycle (v0.6.0 §4). Persisting the state on
    /// the product — instead of in a separate alert table — is what keeps the seller machine spam-free with a
    /// single UPDATE and no read-modify-write race. Default <see cref="ProductLowStockAlertState.None"/>, so the
    /// migration needs no backfill.
    /// </summary>
    public ProductLowStockAlertState LowStockAlertState { get; set; } = ProductLowStockAlertState.None;

    public bool IsActive { get; set; } = true;

    /// <summary>
    /// Monotonic revision of the channel-visible content (v0.4.0-contract §5.1). Bumped only by a title, price,
    /// stock or description change — never by a category, SKU, image or visibility edit — and never decreased, so
    /// the caption-sync worker can drop a delayed event that is older than the post it would overwrite.
    /// </summary>
    public long ChannelRevision { get; set; }

    public uint RowVersion { get; set; }

    public Category? Category { get; set; }

    public GlobalCategory? GlobalCategory { get; set; }

    public ICollection<ProductImage> Images { get; set; } = new List<ProductImage>();

    /// <summary>
    /// Variants owned by this product (v0.7.0 §1.1). Empty for a simple product — the zero-change rule:
    /// with zero rows every existing path is byte-identical and <see cref="Price"/>/<see cref="Stock"/>
    /// stay authoritative. Product hard-delete cascades to variants through the service-guarded path only.
    /// </summary>
    public ICollection<ProductVariant> Variants { get; set; } = new List<ProductVariant>();
}
