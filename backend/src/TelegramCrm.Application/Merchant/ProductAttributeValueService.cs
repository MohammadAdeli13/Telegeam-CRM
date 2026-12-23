using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Validates and persists the structured specification values of a product linked to a global
/// taxonomy leaf (v0.10.0 contract §3.1-3.2, §4.4). Every rule is all-or-nothing: a write either
/// validates the complete desired set or throws the deterministic domain code the middleware maps.
/// </summary>
/// <remarks>
/// The global taxonomy tables are non-tenant read-only reference data; the product rows in
/// <c>ProductAttributeValues</c> are tenant-owned and stay behind the global query filter.
/// </remarks>
public sealed class ProductAttributeValueService
{
    /// <summary>Maximum absolute value that fits <c>numeric(18,4)</c> (14 integer digits).</summary>
    private const decimal _maxNumeric18Scale4 = 99_999_999_999_999.9999m;

    private readonly IAppDbContext _db;

    public ProductAttributeValueService(IAppDbContext db)
    {
        _db = db;
    }

    /// <summary>The locked catch-all leaf slug (v0.11.0 §1.3): depth 1, childless, 0 attributes, allow-custom.</summary>
    public const string OtherProductsSlug = "other-products";

    /// <summary>
    /// Resolves the locked <c>other-products</c> catch-all leaf by slug. Used as the PR-1 create default
    /// when <c>globalCategoryId</c> is omitted (contract §0). A missing row means the v5.0.4 seed has not
    /// been applied — a 500 <c>taxonomy_seed_missing</c>, never a client error.
    /// </summary>
    public async Task<LeafInfo> ResolveOtherProductsLeafAsync(CancellationToken cancellationToken = default)
    {
        var node = await _db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Slug == OtherProductsSlug)
            .Select(c => new { c.Id, c.Slug, c.PathFa, c.AllowCustomAttributes })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (node is null)
        {
            throw new TaxonomySeedMissingException("5.0.4");
        }

        return new LeafInfo(node.Id, node.Slug, node.PathFa, node.AllowCustomAttributes);
    }

    /// <summary>Resolved selectable leaf identity.</summary>
    public sealed record LeafInfo(Guid Id, string Slug, string PathFa, bool AllowCustomAttributes);

    /// <summary>
    /// Resolves a global category id to a selectable leaf (v0.11.0 §1.3 selectability): the node must be
    /// CHILDLESS, and must carry at least one ordered attribute unless it is an allow-custom leaf
    /// (<c>other-products</c>, zero predefined attributes by construction). Unknown id throws 404
    /// <c>global_category_not_found</c>; a non-leaf or empty structured leaf throws 422
    /// <c>global_category_not_selectable</c> (§6.3).
    /// </summary>
    public async Task<LeafInfo> ResolveLeafAsync(
        Guid globalCategoryId,
        CancellationToken cancellationToken = default)
    {
        if (globalCategoryId == Guid.Empty)
        {
            throw new DomainException(
                "invalid_global_category_id",
                "globalCategoryId must be a non-empty global taxonomy identifier.",
                new Dictionary<string, object?> { ["globalCategoryId"] = globalCategoryId });
        }

        var node = await _db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Id == globalCategoryId)
            .Select(c => new
            {
                c.Id,
                c.Slug,
                c.PathFa,
                c.AllowCustomAttributes,
                IsLeaf = !_db.GlobalCategories.Any(child => child.ParentId == c.Id),
                AttributeCount = _db.GlobalCategoryAttributes.Count(a => a.CategoryId == c.Id),
            })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (node is null)
        {
            throw new NotFoundException(
                "global_category_not_found",
                $"Global taxonomy category '{globalCategoryId}' was not found.");
        }

        if (!node.IsLeaf)
        {
            throw new DomainException(
                "global_category_not_selectable",
                "A product may only be linked to a childless global taxonomy leaf.",
                new Dictionary<string, object?>
                {
                    ["globalCategoryId"] = globalCategoryId,
                    ["slug"] = node.Slug,
                });
        }

        if (node.AttributeCount == 0 && !node.AllowCustomAttributes)
        {
            throw new DomainException(
                "global_category_not_selectable",
                $"Global taxonomy leaf '{node.Slug}' has no attributes and does not accept custom specifications.",
                new Dictionary<string, object?>
                {
                    ["globalCategoryId"] = globalCategoryId,
                    ["slug"] = node.Slug,
                });
        }

        return new LeafInfo(node.Id, node.Slug, node.PathFa, node.AllowCustomAttributes);
    }

    /// <summary>
    /// Validates a submitted complete structured value set against the product's linked leaf and
    /// returns the desired <see cref="ProductAttributeValue"/> rows (not yet attached to the
    /// context; <see cref="Replace"/> applies them). <paramref name="inputs"/> <c>null</c> means
    /// "no set submitted" → returns an empty list and performs no required-attribute check.
    /// </summary>
    public async Task<IReadOnlyList<ProductAttributeValue>> BuildValidatedValuesAsync(
        Guid tenantId,
        Guid productId,
        Guid? leafCategoryId,
        IReadOnlyList<StructuredAttributeValueInputDto>? inputs,
        CancellationToken cancellationToken = default)
    {
        if (inputs is null)
        {
            return [];
        }

        if (!leafCategoryId.HasValue)
        {
            if (inputs.Count == 0)
            {
                return [];
            }

            throw new DomainException(
                "taxonomy_cross_leaf_attribute",
                "Structured specification values require the product to be linked to a global taxonomy leaf.",
                new Dictionary<string, object?>
                {
                    ["attributeCode"] = inputs[0]?.AttributeCode?.Trim() ?? string.Empty,
                });
        }

        var leafId = leafCategoryId.Value;
        var attributes = await _db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leafId)
            .OrderBy(a => a.SortOrder)
            .ThenBy(a => a.Code)
            .Select(a => new
            {
                a.Id,
                a.Code,
                a.DataType,
                a.UnitCode,
                a.IsRequired,
                a.AllowCustom,
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var attributeByCode = attributes.ToDictionary(a => a.Code, StringComparer.Ordinal);
        var selectAttributeIds = attributes
            .Where(a => string.Equals(a.DataType, "select", StringComparison.Ordinal))
            .Select(a => a.Id)
            .ToList();
        var options = await _db.GlobalAttributeOptions
            .AsNoTracking()
            .Where(o => selectAttributeIds.Contains(o.AttributeId))
            .Select(o => new { o.AttributeId, o.Code })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var optionsByAttribute = options
            .GroupBy(o => o.AttributeId)
            .ToDictionary(
                group => group.Key,
                group => group.Select(o => o.Code).ToHashSet(StringComparer.Ordinal));

        var unitCodes = attributes
            .Where(a => !string.IsNullOrWhiteSpace(a.UnitCode))
            .Select(a => a.UnitCode!)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var knownUnits = unitCodes.Count == 0
            ? new HashSet<string>(StringComparer.Ordinal)
            : (await _db.GlobalUnits
                .AsNoTracking()
                .Where(u => unitCodes.Contains(u.Code))
                .Select(u => u.Code)
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false))
                .ToHashSet(StringComparer.Ordinal);

        var rows = new List<ProductAttributeValue>(inputs.Count);
        var seenAttributeIds = new HashSet<Guid>();
        foreach (var input in inputs)
        {
            var code = input?.AttributeCode?.Trim();
            if (string.IsNullOrEmpty(code) || !attributeByCode.TryGetValue(code, out var attribute))
            {
                throw new DomainException(
                    "taxonomy_cross_leaf_attribute",
                    $"Attribute '{code}' does not belong to the product's linked global taxonomy leaf.",
                    new Dictionary<string, object?> { ["attributeCode"] = code ?? string.Empty });
            }

            if (!seenAttributeIds.Add(attribute.Id))
            {
                throw new DomainException(
                    "product_attribute_value_conflict",
                    $"Attribute '{attribute.Code}' was submitted more than once for this product.",
                    new Dictionary<string, object?> { ["attributeCode"] = attribute.Code });
            }

            var optionCode = string.IsNullOrWhiteSpace(input!.OptionCode) ? null : input.OptionCode.Trim();
            var textValue = string.IsNullOrWhiteSpace(input.TextValue) ? null : input.TextValue.Trim();
            var customText = PersianTextNormalizer.Normalize(input.CustomText);

            if (customText is not null && !string.Equals(attribute.DataType, "select", StringComparison.Ordinal))
            {
                throw new DomainException(
                    "custom_value_on_non_select",
                    $"Attribute '{attribute.Code}' is not a select attribute; customText is only allowed on allow-custom select attributes.",
                    new Dictionary<string, object?>
                    {
                        ["attributeCode"] = attribute.Code,
                        ["dataType"] = attribute.DataType,
                    });
            }

            // §1.4: a supplied customText that normalises to nothing is an empty custom value (422
            // custom_value_empty), never a silent fall-through to the option-code path.
            if (input.CustomText is not null && customText is null)
            {
                throw new DomainException(
                    "custom_value_empty",
                    $"Custom value of attribute '{attribute.Code}' is empty after normalisation.",
                    new Dictionary<string, object?> { ["attributeCode"] = attribute.Code });
            }

            var row = new ProductAttributeValue
            {
                TenantId = tenantId,
                ProductId = productId,
                AttributeId = attribute.Id,
                // Snapshot from the live attribute definition (contract §3.2): the per-type CHECK
                // constraints cannot read GlobalCategoryAttributes, so the type is frozen on the row.
                DataType = attribute.DataType,
            };

            switch (attribute.DataType)
            {
                case "select":
                    if (optionCode is not null && customText is not null)
                    {
                        // §6.2 mutual exclusivity: exactly one of optionCode | customText.
                        throw new DomainException(
                            "structured_value_ambiguous",
                            $"Attribute '{attribute.Code}' carries both an option code and custom text.",
                            new Dictionary<string, object?> { ["attributeCode"] = attribute.Code });
                    }

                    if (input.NumberValue.HasValue
                        || input.BooleanValue.HasValue
                        || textValue is not null)
                    {
                        throw WrongDataType(attribute.Code, attribute.DataType);
                    }

                    if (optionCode is null && customText is null)
                    {
                        throw new DomainException(
                            "structured_value_missing",
                            $"Attribute '{attribute.Code}' needs either an option code or custom text.",
                            new Dictionary<string, object?> { ["attributeCode"] = attribute.Code });
                    }

                    if (customText is not null)
                    {
                        // §1.4: the custom value is legal only on an allow_custom attribute, ≤ 200 chars.
                        if (!attribute.AllowCustom)
                        {
                            throw new DomainException(
                                "custom_value_not_allowed",
                                $"Attribute '{attribute.Code}' does not accept custom values.",
                                new Dictionary<string, object?> { ["attributeCode"] = attribute.Code });
                        }

                        if (customText.Length > PersianTextNormalizer.CustomValueMaxLength)
                        {
                            throw new DomainException(
                                "custom_value_too_long",
                                $"Custom value of attribute '{attribute.Code}' exceeds {PersianTextNormalizer.CustomValueMaxLength} characters.",
                                new Dictionary<string, object?> { ["attributeCode"] = attribute.Code });
                        }

                        row.TextValue = customText;
                        break;
                    }

                    var leafOptions = optionsByAttribute.GetValueOrDefault(attribute.Id);
                    if (leafOptions is null || !leafOptions.Contains(optionCode!))
                    {
                        throw new DomainException(
                            "taxonomy_invalid_option_code",
                            $"Option code '{optionCode}' is not valid for attribute '{attribute.Code}'.",
                            new Dictionary<string, object?>
                            {
                                ["attributeCode"] = attribute.Code,
                                ["optionCode"] = optionCode,
                            });
                    }

                    row.OptionCode = optionCode;
                    break;

                case "number":
                    if (!input.NumberValue.HasValue
                        || optionCode is not null
                        || input.BooleanValue.HasValue
                        || textValue is not null)
                    {
                        throw WrongDataType(attribute.Code, attribute.DataType);
                    }

                    var number = input.NumberValue.Value;
                    if (decimal.Round(number, 4) != number || Math.Abs(number) > _maxNumeric18Scale4)
                    {
                        throw new DomainException(
                            "taxonomy_wrong_data_type",
                            $"Attribute '{attribute.Code}' must be a number with at most four decimal places within numeric(18,4).",
                            new Dictionary<string, object?>
                            {
                                ["attributeCode"] = attribute.Code,
                                ["dataType"] = attribute.DataType,
                            });
                    }

                    var unitCode = string.IsNullOrWhiteSpace(attribute.UnitCode) ? null : attribute.UnitCode.Trim();
                    if (unitCode is null || !knownUnits.Contains(unitCode))
                    {
                        throw new DomainException(
                            "taxonomy_unit_missing",
                            $"Attribute '{attribute.Code}' is numeric but its unit is not defined in the global unit catalogue.",
                            new Dictionary<string, object?>
                            {
                                ["attributeCode"] = attribute.Code,
                                ["unitCode"] = unitCode ?? string.Empty,
                            });
                    }

                    row.NumberValue = number;
                    break;

                case "boolean":
                    if (!input.BooleanValue.HasValue
                        || optionCode is not null
                        || input.NumberValue.HasValue
                        || textValue is not null)
                    {
                        throw WrongDataType(attribute.Code, attribute.DataType);
                    }

                    row.BooleanValue = input.BooleanValue.Value;
                    break;

                case "text":
                    if (textValue is null
                        || optionCode is not null
                        || input.NumberValue.HasValue
                        || input.BooleanValue.HasValue)
                    {
                        throw WrongDataType(attribute.Code, attribute.DataType);
                    }

                    row.TextValue = textValue;
                    break;

                default:
                    throw WrongDataType(attribute.Code, attribute.DataType);
            }

            rows.Add(row);
        }

        var missingCodes = attributes
            .Where(a => a.IsRequired && !seenAttributeIds.Contains(a.Id))
            .Select(a => a.Code)
            .ToList();
        if (missingCodes.Count > 0)
        {
            throw new DomainException(
                "taxonomy_attribute_required",
                $"Required global specification attributes are missing: {string.Join(", ", missingCodes)}.",
                new Dictionary<string, object?> { ["missingAttributeCodes"] = missingCodes });
        }

        return rows;
    }

    /// <summary>Loads the tracked structured value rows of one product (tenant filtered).</summary>
    public async Task<List<ProductAttributeValue>> LoadForProductAsync(
        Guid productId,
        CancellationToken cancellationToken = default)
    {
        return await _db.ProductAttributeValues
            .Where(v => v.ProductId == productId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Applies complete replace-set semantics to tracked rows: rows whose attribute is absent from
    /// <paramref name="desired"/> are deleted, rows present in both are updated in place (keeping the
    /// unique <c>(ProductId, AttributeId)</c> row), and new attributes are added. The caller saves.
    /// </summary>
    public void Replace(
        IReadOnlyList<ProductAttributeValue> existing,
        IReadOnlyList<ProductAttributeValue> desired)
    {
        var desiredByAttribute = desired.ToDictionary(v => v.AttributeId);
        foreach (var row in existing)
        {
            if (desiredByAttribute.Remove(row.AttributeId, out var replacement))
            {
                row.DataType = replacement.DataType;
                row.TextValue = replacement.TextValue;
                row.NumberValue = replacement.NumberValue;
                row.BooleanValue = replacement.BooleanValue;
                row.OptionCode = replacement.OptionCode;
            }
            else
            {
                _db.ProductAttributeValues.Remove(row);
            }
        }

        foreach (var row in desiredByAttribute.Values)
        {
            _db.ProductAttributeValues.Add(row);
        }
    }

    /// <summary>
    /// Returns the subset of <paramref name="existing"/> whose attribute still belongs to
    /// <paramref name="leafCategoryId"/> — the atomic cleanup of "now-invalid rows" when the global
    /// leaf changes (or is cleared) without a new structured value set in the same PATCH (§3.2).
    /// </summary>
    public async Task<IReadOnlyList<ProductAttributeValue>> KeepLeafValidAsync(
        IReadOnlyList<ProductAttributeValue> existing,
        Guid? leafCategoryId,
        CancellationToken cancellationToken = default)
    {
        if (leafCategoryId is null || existing.Count == 0)
        {
            return [];
        }

        var attributeIds = existing.Select(v => v.AttributeId).Distinct().ToList();
        var validIds = await _db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leafCategoryId.Value && attributeIds.Contains(a.Id))
            .Select(a => a.Id)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var valid = validIds.ToHashSet();
        return existing.Where(v => valid.Contains(v.AttributeId)).ToList();
    }

    /// <summary>Deletes every structured value row of one product (used when the leaf link is cleared).</summary>
    public void Clear(IReadOnlyList<ProductAttributeValue> existing)
    {
        foreach (var row in existing)
        {
            _db.ProductAttributeValues.Remove(row);
        }
    }

    private static DomainException WrongDataType(string attributeCode, string dataType) =>
        new(
            "taxonomy_wrong_data_type",
            $"The supplied value for attribute '{attributeCode}' does not match its data type '{dataType}'.",
            new Dictionary<string, object?>
            {
                ["attributeCode"] = attributeCode,
                ["dataType"] = dataType,
            });
}
