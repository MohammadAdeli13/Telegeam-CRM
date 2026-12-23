namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One node of the global three-level product category tree (v0.10.0 contract §1.1). Non-tenant
/// reference data: no <c>TenantId</c>, no query filter, written only by the taxonomy seeder.
/// </summary>
public class GlobalCategory
{
    public Guid Id { get; set; }

    /// <summary>Natural key and UUIDv5 key fragment, e.g. <c>women-coats</c>.</summary>
    public string Slug { get; set; } = string.Empty;

    /// <summary>Parent node; <c>null</c> for the 13 roots. Self-FK is <c>ON DELETE RESTRICT</c>.</summary>
    public Guid? ParentId { get; set; }

    public string TitleFa { get; set; } = string.Empty;

    public string PathFa { get; set; } = string.Empty;

    /// <summary>1 = root, 2 = mid-level, 3 = leaf (contracted by <c>CK_GlobalCategories_Depth</c>).</summary>
    public short Depth { get; set; }

    /// <summary>Verbatim position in the dataset's <c>categories[]</c> array (presentation order).</summary>
    public int SortOrder { get; set; }

    /// <summary>
    /// True when a product filed under this category may carry merchant-authored free-form
    /// specifications (<c>ProductCustomSpecifications</c>) instead of predefined attributes
    /// (v0.11.0 contract §1.2). Dataset ground truth: exactly one row (<c>other-products</c>).
    /// </summary>
    public bool AllowCustomAttributes { get; set; }
}
