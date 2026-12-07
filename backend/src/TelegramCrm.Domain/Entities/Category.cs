using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Product category. UNIQUE (TenantId, Slug). Categories form a tenant-local tree of at most
/// three levels (root → child → grandchild); <see cref="ParentCategoryId"/> is <c>null</c> for a root.
/// </summary>
public class Category : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public string Name { get; set; } = string.Empty;

    public string? NameEn { get; set; }

    public string Slug { get; set; } = string.Empty;

    public int SortOrder { get; set; }

    public bool IsActive { get; set; } = true;

    /// <summary>Ordered, exact-category specification suggestions; never product values.</summary>
    public string SpecificationTemplateJson { get; set; } = "[]";

    /// <summary>
    /// Parent category of the same tenant, or <c>null</c> for a root category. The self-reference
    /// uses <c>ON DELETE RESTRICT</c>: a category with children must be emptied first
    /// (<c>category_has_children</c>), never silently cascade.
    /// </summary>
    public Guid? ParentCategoryId { get; set; }

    public Category? ParentCategory { get; set; }

    public ICollection<Category> Children { get; set; } = new List<Category>();

    public ICollection<Product> Products { get; set; } = new List<Product>();
}
