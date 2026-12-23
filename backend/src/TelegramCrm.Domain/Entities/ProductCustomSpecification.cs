using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One merchant-authored free-form specification row of a product filed under a category whose
/// <see cref="GlobalCategory.AllowCustomAttributes"/> is true (v0.11.0 contract §3.3). Replaces the
/// legacy <see cref="Product.SpecificationsJson"/> sheet for <c>other-products</c>.
/// </summary>
/// <remarks>
/// Tenant-owned on purpose: <c>ITenantOwned</c> attaches the global query filter and the
/// <c>TenantGuardInterceptor</c> check. <see cref="Position"/> is server-assigned, 0-based and dense
/// (the write payload's array order); <c>UX_ProductCustomSpecifications_ProductId_Title</c> keeps the
/// title unique per product, case-insensitively.
/// </remarks>
public class ProductCustomSpecification : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>Trimmed row label, 1..80 characters.</summary>
    public string Title { get; set; } = string.Empty;

    /// <summary>Trimmed row value, 1..500 characters.</summary>
    public string Value { get; set; } = string.Empty;

    /// <summary>Zero-based display order inside the product's spec sheet.</summary>
    public int Position { get; set; }
}
