using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One axis value of a <see cref="ProductVariant"/> (v0.7.0 §1.2): a free-form name/value pair today
/// (e.g. «رنگ» / «قرمز»), with nullable taxonomy codes reserved so the future Global Taxonomy wave is
/// additive only — it adds nullable FK columns beside the codes and backfills them, without rewriting
/// variant, cart, order, stock or caption code. No v0.7.0 code path branches on the codes.
/// </summary>
public class ProductVariantOption : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    /// <summary>Owning variant; <c>CASCADE</c> so deleting a never-ordered variant deletes its options atomically.</summary>
    public Guid ProductVariantId { get; set; }

    /// <summary>Free-form seller axis name, e.g. «رنگ», «سایز».</summary>
    public string Name { get; set; } = string.Empty;

    /// <summary>Free-form seller value, e.g. «قرمز», «XL».</summary>
    public string Value { get; set; } = string.Empty;

    /// <summary>Taxonomy-ready attribute code, e.g. <c>color</c>; <c>null</c> until the taxonomy wave.</summary>
    public string? AttributeCode { get; set; }

    /// <summary>Taxonomy-ready option-value code, e.g. <c>color.red</c>; stored verbatim from v1.</summary>
    public string? OptionValueCode { get; set; }

    /// <summary>Taxonomy-ready unit code, e.g. <c>cm</c>, <c>ml</c>; stored verbatim from v1.</summary>
    public string? UnitCode { get; set; }

    public int SortOrder { get; set; }

    public ProductVariant? ProductVariant { get; set; }
}
