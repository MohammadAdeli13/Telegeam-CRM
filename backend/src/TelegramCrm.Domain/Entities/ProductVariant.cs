using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One purchasable variant of a <see cref="Product"/> (v0.7.0 §1.1): a priced, stocked row the merchant
/// maintains under the product aggregate. A product with zero variant rows is a simple product and every
/// existing path stays byte-identical; with one or more rows the variant values win (effective price is the
/// minimum active variant price, effective stock the sum of active variant stock) and
/// <see cref="Product.Price"/>/<see cref="Product.Stock"/> are derived display only, never mutated by variant paths.
/// </summary>
/// <remarks>
/// <see cref="Sku"/> and <see cref="CostPrice"/> are merchant-only and never projected to any storefront
/// response (§3.4) — the same discipline as <see cref="Product.Sku"/>.
/// </remarks>
public class ProductVariant : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>
    /// Display title. When blank on create the service derives it from the options
    /// (<c>Name: Value</c> joined by <c> · </c>) and stores the result; it is never recomputed on read.
    /// </summary>
    public string Label { get; set; } = string.Empty;

    /// <summary>
    /// Merchant-only stock-keeping unit, unique per tenant when present (partial unique index
    /// <c>UX_ProductVariants_Sku</c>), and additionally collision-checked against <see cref="Product.Sku"/>
    /// in the service (<c>409 sku_taken</c> both directions, §1.3). Never projected to storefront responses.
    /// </summary>
    public string? Sku { get; set; }

    /// <summary>
    /// Variant price, or NULL to inherit the product base price (v0.9.0). The effective price is
    /// <c>Price ?? Product.Price</c> (see <c>VariantPricing.EffectivePrice</c>).
    /// </summary>
    public decimal? Price { get; set; }

    /// <summary>
    /// The pre-discount price shown struck through beside <see cref="Price"/>. When set it must be strictly
    /// greater than <see cref="Price"/> (mirrored by <c>CK_ProductVariants_CompareAtPrice</c>).
    /// </summary>
    public decimal? CompareAtPrice { get; set; }

    /// <summary>
    /// The price captured immediately before a bulk discount was applied to this variant (§2.4) — the
    /// per-variant mirror of <see cref="Product.DiscountBasePrice"/>. <c>NULL</c> means no bulk discount active.
    /// </summary>
    public decimal? DiscountBasePrice { get; set; }

    /// <summary>
    /// Merchant-only purchase cost; converted with the same ratio as <see cref="Price"/> on a currency change.
    /// Never projected to any storefront response.
    /// </summary>
    public decimal? CostPrice { get; set; }

    /// <summary>Authoritative stock whenever the owning product has variants (§1.5).</summary>
    public int Stock { get; set; }

    /// <summary>An inactive variant is not purchasable and is not counted in min-price/sum-stock.</summary>
    public bool IsActive { get; set; } = true;

    public int SortOrder { get; set; }

    /// <summary>
    /// Optional per-variant image (<c>SET NULL</c> on delete); the service validates it belongs to the same
    /// product, and <c>null</c> falls back to the product primary image.
    /// </summary>
    public Guid? ImageId { get; set; }

    /// <summary>
    /// Anti-spam state of this variant's own low-stock alert (§2.2 dual-level machine). Default
    /// <see cref="ProductLowStockAlertState.None"/>, so the migration needs no backfill.
    /// </summary>
    public ProductLowStockAlertState LowStockAlertState { get; set; } = ProductLowStockAlertState.None;

    /// <summary>Concurrency token for the atomic variant stock decrement (mirror of <see cref="Product.RowVersion"/>).</summary>
    public uint RowVersion { get; set; }

    public Product? Product { get; set; }

    public ProductImage? Image { get; set; }

    public ICollection<ProductVariantOption> Options { get; set; } = new List<ProductVariantOption>();
}
