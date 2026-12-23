using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Validates and persists the merchant-authored free-form specification rows of a product
/// (v0.11.0 contract §3.3). A product may carry them only when its linked leaf sets
/// <c>AllowCustomAttributes</c> (dataset ground truth: <c>other-products</c> only); every rule is
/// all-or-nothing and fails with the deterministic §6.3 code.
/// </summary>
/// <remarks>
/// Update semantics are delete-and-reinsert: the submitted list is the COMPLETE desired set, and
/// positions are always server-assigned as the array index (0-based, dense) — a client-supplied position
/// is never trusted. Rows are tenant-owned and stay behind the global query filter.
/// </remarks>
public sealed class ProductCustomSpecificationService
{
    /// <summary>Maximum number of custom specification rows per product (§3.3).</summary>
    public const int MaxRows = 20;

    /// <summary>Maximum stored title length (§3.3).</summary>
    public const int MaxTitleLength = 80;

    /// <summary>Maximum stored value length (§3.3).</summary>
    public const int MaxValueLength = 500;

    private readonly IAppDbContext _db;

    public ProductCustomSpecificationService(IAppDbContext db)
    {
        _db = db;
    }
    /// <summary>Stored rows of one product, ordered by <c>Position</c> ascending.</summary>
    public async Task<List<ProductCustomSpecification>> LoadForProductAsync(
        Guid productId,
        CancellationToken cancellationToken = default)
    {
        return await _db.ProductCustomSpecifications
            .Where(s => s.ProductId == productId)
            .OrderBy(s => s.Position)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Validates the complete desired set against the product's linked leaf and returns the rows to
    /// insert (not attached to the context). <c>null</c> means "no set submitted" → empty list.
    /// </summary>
    public static IReadOnlyList<ProductCustomSpecification> BuildValidatedRows(
        Guid tenantId,
        Guid productId,
        ProductAttributeValueService.LeafInfo? leaf,
        IReadOnlyList<ProductCustomSpecificationDto>? inputs)
    {
        if (inputs is null || inputs.Count == 0)
        {
            return [];
        }

        if (leaf is null || !leaf.AllowCustomAttributes)
        {
            throw new DomainException(
                "custom_specs_not_allowed",
                "Custom specifications are only allowed when the product's global taxonomy leaf accepts them.",
                new Dictionary<string, object?>
                {
                    ["globalCategoryId"] = leaf?.Id,
                    ["globalCategorySlug"] = leaf?.Slug,
                });
        }

        if (inputs.Count > MaxRows)
        {
            throw new DomainException(
                "custom_specs_too_many",
                $"A product may carry at most {MaxRows} custom specifications; {inputs.Count} were submitted.",
                new Dictionary<string, object?> { ["count"] = inputs.Count, ["max"] = MaxRows });
        }

        var rows = new List<ProductCustomSpecification>(inputs.Count);
        var seenTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int index = 0; index < inputs.Count; index++)
        {
            var input = inputs[index];
            var title = input?.Title?.Trim();
            if (string.IsNullOrEmpty(title) || title.Length > MaxTitleLength)
            {
                throw new DomainException(
                    "custom_spec_title_invalid",
                    $"Custom specification title at position {index} must be 1..{MaxTitleLength} characters.",
                    new Dictionary<string, object?> { ["position"] = index });
            }

            if (!seenTitles.Add(title))
            {
                throw new DomainException(
                    "duplicate_custom_spec_title",
                    $"Custom specification title '{title}' was submitted more than once.",
                    new Dictionary<string, object?> { ["title"] = title, ["position"] = index });
            }

            // §5.3 acceptance 16 refines §3.3: a blank value is a 422, never a stored empty string.
            var value = PersianTextNormalizer.Normalize(input!.Value);
            if (value is null || value.Length > MaxValueLength)
            {
                throw new DomainException(
                    "custom_spec_value_invalid",
                    $"Custom specification value at position {index} must be 1..{MaxValueLength} characters.",
                    new Dictionary<string, object?> { ["position"] = index, ["title"] = title });
            }

            rows.Add(new ProductCustomSpecification
            {
                TenantId = tenantId,
                ProductId = productId,
                Title = title,
                Value = value,
                Position = index,
            });
        }

        return rows;
    }

    /// <summary>
    /// Replaces the stored set of one product (delete-and-reinsert, §3.3). <paramref name="desired"/> is
    /// already validated; tracked existing rows come from <see cref="LoadForProductAsync"/>.
    /// </summary>
    public void Replace(List<ProductCustomSpecification> existing, IReadOnlyList<ProductCustomSpecification> desired)
    {
        foreach (var row in existing)
        {
            _db.ProductCustomSpecifications.Remove(row);
        }

        foreach (var row in desired)
        {
            _db.ProductCustomSpecifications.Add(row);
        }
    }
}
