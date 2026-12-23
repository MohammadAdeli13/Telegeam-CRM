using System.Diagnostics.CodeAnalysis;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One global specification attribute attached to a <see cref="GlobalCategory"/> (v0.10.0 contract §1.1).
/// Non-tenant reference data: no <c>TenantId</c>, no query filter, written only by the taxonomy seeder.
/// </summary>
[SuppressMessage(
    "Naming",
    "CA1711:Identifiers should not have incorrect suffix",
    Justification = "Contracted entity name from the v0.10.0 global taxonomy contract §1.1.")]
public class GlobalCategoryAttribute
{
    public Guid Id { get; set; }

    /// <summary>Owning category (CASCADE on category deletion).</summary>
    public Guid CategoryId { get; set; }

    /// <summary>Attribute code, unique inside its category, e.g. <c>color</c>, <c>brand</c>.</summary>
    public string Code { get; set; } = string.Empty;

    public string TitleFa { get; set; } = string.Empty;

    public string GroupFa { get; set; } = string.Empty;

    /// <summary>One of <c>select</c>, <c>number</c>, <c>boolean</c>, <c>text</c>.</summary>
    public string DataType { get; set; } = string.Empty;

    /// <summary>Unit code referenced against <see cref="GlobalUnit.Code"/>; <c>null</c> when unitless.</summary>
    public string? UnitCode { get; set; }

    public bool IsRequired { get; set; }

    public bool IsFilterable { get; set; }

    public bool IsComparable { get; set; }

    public bool IsVariant { get; set; }

    public bool IsSpecVeto { get; set; }

    /// <summary>Verbatim <c>sort_order</c> from the dataset (ordering inside <see cref="GroupFa"/>).</summary>
    public int SortOrder { get; set; }

    /// <summary>
    /// True for a <c>select</c> attribute that also accepts a merchant-authored custom text value
    /// instead of a predefined option (v0.11.0 contract §1.4). Dataset ground truth: 248 rows, all
    /// <c>select</c> — enforced by <c>CK_GlobalCategoryAttributes_AllowCustom_SelectOnly</c>.
    /// </summary>
    public bool AllowCustom { get; set; }
}
