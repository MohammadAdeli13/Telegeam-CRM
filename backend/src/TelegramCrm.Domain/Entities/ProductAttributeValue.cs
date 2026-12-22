using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One typed structured attribute value for a product linked to a global taxonomy leaf (v0.10.0
/// contract §3.2). Parallel store to <see cref="Product.SpecificationsJson"/>.
/// </summary>
/// <remarks>
/// Tenant-owned on purpose: <c>ITenantOwned</c> is what attaches the global query filter and the
/// <c>TenantGuardInterceptor</c> check to these rows. <see cref="DataType"/> is a write-time snapshot of
/// the live <c>GlobalCategoryAttributes.DataType</c>, because a CHECK constraint cannot read another
/// table; the per-type <c>CK_ProductAttributeValues_Shape_*</c> constraints enforce one populated
/// column per row. The table deliberately carries no audit timestamps beyond the contract DDL.
/// </remarks>
public class ProductAttributeValue : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    public Guid AttributeId { get; set; }

    /// <summary>Snapshot of the attribute's data type: <c>select</c>, <c>number</c>, <c>boolean</c> or <c>text</c>.</summary>
    public string DataType { get; set; } = string.Empty;

    public string? TextValue { get; set; }

    public decimal? NumberValue { get; set; }

    public bool? BooleanValue { get; set; }

    public string? OptionCode { get; set; }
}
