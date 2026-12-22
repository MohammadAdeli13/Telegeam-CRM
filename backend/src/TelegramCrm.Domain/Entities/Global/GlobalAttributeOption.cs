namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One selectable option of a <c>select</c> global attribute (v0.10.0 contract §1.1).
/// Non-tenant reference data: no <c>TenantId</c>, no query filter, written only by the taxonomy seeder.
/// </summary>
public class GlobalAttributeOption
{
    public Guid Id { get; set; }

    /// <summary>Owning attribute (CASCADE on attribute deletion).</summary>
    public Guid AttributeId { get; set; }

    /// <summary>Option code, unique inside its attribute, e.g. <c>black</c>.</summary>
    public string Code { get; set; } = string.Empty;

    public string LabelFa { get; set; } = string.Empty;

    /// <summary>Verbatim <c>sort_order</c> from the dataset (ordering inside the attribute).</summary>
    public int SortOrder { get; set; }
}
