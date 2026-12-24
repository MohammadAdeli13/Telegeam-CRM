using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Taxonomy;

// ---------------------------------------------------------------------------
// Global product taxonomy read model (v0.10.0 contract §4.1)
// ---------------------------------------------------------------------------

/// <summary>
/// One node of the global taxonomy tree: depth 1 root, depth 2 mid-level category, depth 3 leaf.
/// <c>Id</c> is the authoritative <c>GlobalCategories.Id</c> — the value the client sends back as
/// <c>globalCategoryId</c>.
/// </summary>
public sealed record TaxonomyNodeDto(Guid Id, string Slug, string TitleFa, short Depth);

/// <summary>
/// One child of <c>GET /api/v1/taxonomy/categories/{key}/children</c> (v0.11.0 §6.1). <c>IsLeaf</c> is the
/// childless rule of §1.3 (a category with no children), never <c>Depth == 3</c>, so the UI can tell a
/// selectable leaf from a drill-down node in one request. <c>Id</c> is the authoritative
/// <c>GlobalCategories.Id</c> — the value the client sends back as <c>globalCategoryId</c>.
/// </summary>
public sealed record TaxonomyChildDto(
    Guid Id,
    string Slug,
    string TitleFa,
    short Depth,
    bool IsLeaf,
    bool AllowCustomAttributes);

/// <summary>
/// A depth-1 root of the global taxonomy tree with its depth-2 children nested (§4.1). <c>Id</c> is the
/// authoritative <c>GlobalCategories.Id</c> — the value the client sends back as <c>globalCategoryId</c>.
/// </summary>
public sealed record TaxonomyTreeNodeDto(
    Guid Id,
    string Slug,
    string TitleFa,
    short Depth,
    IReadOnlyList<TaxonomyNodeDto> Children);

/// <summary>
/// One row of <c>GET /api/v1/taxonomy/leaves?search=</c>. <c>Id</c> is the authoritative
/// <c>GlobalCategories.Id</c> — the value the client sends back as <c>globalCategoryId</c>.
/// </summary>
public sealed record LeafSearchItemDto(
    Guid Id,
    string Slug,
    string TitleFa,
    string PathFa,
    int AttributeCount);

/// <summary>One select option of a leaf attribute, sorted by <c>SortOrder</c>.</summary>
public sealed record LeafOptionDto(string Code, string LabelFa, int SortOrder);

/// <summary>Unit metadata resolved from <c>GlobalUnits</c> for an attribute's <c>UnitCode</c>.</summary>
public sealed record LeafUnitDto(string Code, string Symbol);

/// <summary>One attribute of a leaf as returned by <c>GET /api/v1/taxonomy/leaves/{slug}</c>.</summary>
public sealed record LeafAttributeDto(
    string Code,
    string TitleFa,
    string DataType,
    bool IsRequired,
    bool IsVariant,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? UnitCode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] LeafUnitDto? Unit,
    IReadOnlyList<LeafOptionDto> Options,
    bool AllowCustom);

/// <summary>One <c>GroupFa</c> bucket of a leaf detail, ordered by the first attribute's <c>SortOrder</c>.</summary>
public sealed record LeafGroupDto(string GroupFa, IReadOnlyList<LeafAttributeDto> Attributes);

/// <summary>
/// Response body of <c>GET /api/v1/taxonomy/leaves/{slug}</c> (childless leaves, §1.3).
/// <c>AllowCustomAttributes</c> true means the merchant may file free-form specifications on a product
/// under this leaf instead of predefined attributes (v0.11.0 §3.3). <c>Id</c> is the authoritative
/// <c>GlobalCategories.Id</c> — the value the client sends back as <c>globalCategoryId</c>.
/// </summary>
public sealed record LeafDetailDto(
    Guid Id,
    string Slug,
    string TitleFa,
    string PathFa,
    IReadOnlyList<LeafGroupDto> Groups,
    bool AllowCustomAttributes);

// ---------------------------------------------------------------------------
// Taxonomy -> variants bridge (v0.10.0 contract §3.3)
// ---------------------------------------------------------------------------

/// <summary>One select option of a preset axis, sorted by <c>SortOrder</c>.</summary>
public sealed record PresetAxisOptionDto(string Code, string LabelFa, int SortOrder);

/// <summary>
/// One <c>IsVariant</c> attribute of a product's linked leaf, as returned by
/// <c>GET /api/v1/merchant/products/{id}/variants/preset-axes</c>.
/// </summary>
public sealed record PresetAxisDto(
    string AttributeCode,
    string TitleFa,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? UnitCode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] LeafUnitDto? Unit,
    IReadOnlyList<PresetAxisOptionDto> Options);

/// <summary>Response body of the preset-axes read: empty <c>Axes</c> when the product has no linked leaf.</summary>
public sealed record PresetAxesDto(IReadOnlyList<PresetAxisDto> Axes);

// ---------------------------------------------------------------------------
// Dataset identity / active ETag (v0.10.0 contract §4.1)
// ---------------------------------------------------------------------------

/// <summary>The applied taxonomy dataset identity used to derive the strong ETag of the read routes.</summary>
public sealed record TaxonomyDatasetIdentity(string DatasetVersion, string ETag);

/// <summary>
/// Deterministic strong-ETag formula for the taxonomy read routes: <c>"&lt;DatasetVersion&gt;-&lt;sha256-prefix&gt;"</c>,
/// where the prefix is the first 16 lowercase hex characters of
/// <c>SHA-256("&lt;DatasetVersion&gt;\n&lt;TaxonomyChecksum&gt;\n&lt;UnitsChecksum&gt;")</c> (UTF-8).
/// </summary>
public static class TaxonomyDatasetIdentityCalculator
{
    /// <summary>Number of hex characters taken from the SHA-256 digest to keep the header short and readable.</summary>
    public const int ChecksumPrefixLength = 16;

    public static string ComputeETag(string datasetVersion, string taxonomyChecksum, string unitsChecksum)
    {
        ArgumentNullException.ThrowIfNull(datasetVersion);
        ArgumentNullException.ThrowIfNull(taxonomyChecksum);
        ArgumentNullException.ThrowIfNull(unitsChecksum);

        var canonical = $"{datasetVersion}\n{taxonomyChecksum}\n{unitsChecksum}";
        var digest = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(canonical));
        var prefix = System.Convert.ToHexStringLower(digest)[..ChecksumPrefixLength];
        return $"\"{datasetVersion}-{prefix}\"";
    }
}
