using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Taxonomy;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Infrastructure.Taxonomy;

/// <summary>
/// Read-only service behind the global taxonomy endpoints (v0.10.0 contract §4.1). The taxonomy
/// tables are non-tenant and written only by the seeder (§1.5), so every query here is
/// <c>AsNoTracking</c> and carries no tenant scoping. Lives in Infrastructure because the leaf
/// search is PostgreSQL <c>ILIKE</c> (trigram GIN index), with an InMemory fallback for unit tests.
/// </summary>
public sealed class GlobalTaxonomyService
{
    private const string _npgsqlProviderMarker = "Npgsql";

    private readonly IAppDbContext _db;

    public GlobalTaxonomyService(IAppDbContext db)
    {
        _db = db;
    }

    /// <summary>
    /// Latest applied seed identity row, or <c>null</c> when the seed row is missing (the seeder runs
    /// before serving traffic, so this is a defensive fallback: the endpoints then answer with
    /// <c>Cache-Control: no-store</c> and no ETag).
    /// </summary>
    public async Task<TaxonomyDatasetIdentity?> GetDatasetIdentityAsync(CancellationToken cancellationToken = default)
    {
        var seed = await _db.GlobalTaxonomySeeds
            .AsNoTracking()
            .OrderByDescending(s => s.AppliedAtUtc)
            .ThenByDescending(s => s.DatasetVersion)
            .Select(s => new { s.DatasetVersion, s.TaxonomyChecksum, s.UnitsChecksum })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (seed is null)
        {
            return null;
        }

        var etag = TaxonomyDatasetIdentityCalculator.ComputeETag(
            seed.DatasetVersion,
            seed.TaxonomyChecksum,
            seed.UnitsChecksum);
        return new TaxonomyDatasetIdentity(seed.DatasetVersion, etag);
    }

    /// <summary>14 depth-1 roots, each with its depth-2 children nested; both levels ordered by <c>SortOrder</c>.</summary>
    public async Task<IReadOnlyList<TaxonomyTreeNodeDto>> GetTreeAsync(CancellationToken cancellationToken = default)
    {
        var nodes = await _db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Depth == 1 || c.Depth == 2)
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.TitleFa)
            .ThenBy(c => c.Slug)
            .Select(c => new { c.Id, c.Slug, c.TitleFa, c.Depth, c.ParentId })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var childrenByParent = nodes
            .Where(n => n.Depth == 2 && n.ParentId.HasValue)
            .GroupBy(n => n.ParentId!.Value)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<TaxonomyNodeDto>)group
                    .Select(n => new TaxonomyNodeDto(n.Id, n.Slug, n.TitleFa, n.Depth))
                    .ToList());

        return nodes
            .Where(n => n.Depth == 1)
            .Select(root => new TaxonomyTreeNodeDto(
                root.Id,
                root.Slug,
                root.TitleFa,
                root.Depth,
                childrenByParent.TryGetValue(root.Id, out var children) ? children : []))
            .ToList();
    }

    /// <summary>
    /// Children of one category addressed by slug or GUID id, ordered by <c>SortOrder</c>.
    /// Every child carries <c>IsLeaf</c> under the childless rule (§1.3) plus its
    /// <c>AllowCustomAttributes</c> flag (v0.11.0 §6.1).
    /// Unknown key throws 404 <c>taxonomy_not_found</c>.
    /// </summary>
    public async Task<IReadOnlyList<TaxonomyChildDto>> GetChildrenAsync(
        string key,
        CancellationToken cancellationToken = default)
    {
        var normalizedKey = key?.Trim() ?? string.Empty;
        if (normalizedKey.Length == 0)
        {
            throw TaxonomyNotFound(normalizedKey);
        }

        var byId = Guid.TryParse(normalizedKey, out var categoryId);
        var parent = byId
            ? await _db.GlobalCategories
                .AsNoTracking()
                .Where(c => c.Id == categoryId)
                .Select(c => new { c.Id })
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false)
            : await _db.GlobalCategories
                .AsNoTracking()
                .Where(c => c.Slug == normalizedKey)
                .Select(c => new { c.Id })
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);

        if (parent is null)
        {
            throw TaxonomyNotFound(normalizedKey);
        }

        var parentId = parent.Id;
        var children = await _db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.ParentId == parentId)
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.TitleFa)
            .ThenBy(c => c.Slug)
            .Select(c => new
            {
                c.Id,
                c.Slug,
                c.TitleFa,
                c.Depth,
                c.AllowCustomAttributes,
                IsLeaf = !_db.GlobalCategories.Any(child => child.ParentId == c.Id),
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return children
            .Select(c => new TaxonomyChildDto(c.Id, c.Slug, c.TitleFa, c.Depth, c.IsLeaf, c.AllowCustomAttributes))
            .ToList();
    }

    /// <summary>
    /// Leaf search (§1.3 childless rule, v0.11.0 §6.1). A leaf is a category with NO children — never
    /// <c>Depth == 3</c> — which is what makes <c>other-products</c> (depth 1, childless, 0 attributes)
    /// selectable and searchable. Blank/omitted <paramref name="search"/> returns every leaf.
    /// On PostgreSQL the filter is <c>TitleFa ILIKE '%term%'</c> (trigram GIN index); the InMemory
    /// test provider gets the equivalent lowered <c>LIKE</c>.
    /// </summary>
    public async Task<IReadOnlyList<LeafSearchItemDto>> SearchLeavesAsync(
        string? search,
        CancellationToken cancellationToken = default)
    {
        var query = _db.GlobalCategories
            .AsNoTracking()
            .Where(c => !_db.GlobalCategories.Any(child => child.ParentId == c.Id));

        var term = search?.Trim();
        if (!string.IsNullOrEmpty(term))
        {
            // SearchPattern.Contains lowercases and escapes LIKE wildcards (\, %, _); ILIKE is
            // case-insensitive, so a lowered escaped term matches every casing of the stored title.
            var pattern = SearchPattern.Contains(term);
            if (IsNpgsql())
            {
                query = query.Where(c => EF.Functions.ILike(c.TitleFa, pattern, SearchPattern.EscapeChar));
            }
            else
            {
#pragma warning disable CA1304, CA1311
                query = query.Where(c => EF.Functions.Like(c.TitleFa.ToLower(), pattern, SearchPattern.EscapeChar));
#pragma warning restore CA1304, CA1311
            }
        }

        var leaves = await query
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.TitleFa)
            .ThenBy(c => c.Slug)
            .Select(c => new { c.Id, c.Slug, c.TitleFa, c.PathFa })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (leaves.Count == 0)
        {
            return [];
        }

        var leafIds = leaves.Select(l => l.Id).ToList();
        var counts = await _db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => leafIds.Contains(a.CategoryId))
            .GroupBy(a => a.CategoryId)
            .Select(g => new { CategoryId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var countByLeaf = counts.ToDictionary(row => row.CategoryId, row => row.Count);

        return leaves
            .Select(l => new LeafSearchItemDto(l.Id, l.Slug, l.TitleFa, l.PathFa, countByLeaf.GetValueOrDefault(l.Id)))
            .ToList();
    }

    /// <summary>
    /// Leaf detail: any childless category is served (§1.3), including the zero-attribute
    /// <c>other-products</c> catch-all — its detail is a valid, empty-groups response rather than a 404.
    /// Unknown or non-childless slug throws 404 <c>taxonomy_not_found</c>.
    /// Groups are ordered by the first attribute's <c>SortOrder</c> (tie-break: <c>GroupFa</c>),
    /// attributes within a group by <c>SortOrder</c> (tie-break: <c>Code</c>), options by <c>SortOrder</c>.
    /// </summary>
    public async Task<LeafDetailDto> GetLeafAsync(
        string slug,
        CancellationToken cancellationToken = default)
    {
        var normalizedSlug = slug?.Trim() ?? string.Empty;
        var leaf = normalizedSlug.Length == 0
            ? null
            : await _db.GlobalCategories
                .AsNoTracking()
                .Where(c => c.Slug == normalizedSlug && !_db.GlobalCategories.Any(child => child.ParentId == c.Id))
                .Select(c => new { c.Id, c.Slug, c.TitleFa, c.PathFa, c.AllowCustomAttributes })
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);

        if (leaf is null)
        {
            throw TaxonomyNotFound(normalizedSlug);
        }

        var leafId = leaf.Id;
        var attributes = await _db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leafId)
            .OrderBy(a => a.SortOrder)
            .ThenBy(a => a.Code)
            .Select(a => new
            {
                a.Id,
                a.Code,
                a.TitleFa,
                a.GroupFa,
                a.DataType,
                a.UnitCode,
                a.IsRequired,
                a.IsVariant,
                a.AllowCustom,
                a.SortOrder,
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var attributeIds = attributes.Select(a => a.Id).ToList();
        var options = await _db.GlobalAttributeOptions
            .AsNoTracking()
            .Where(o => attributeIds.Contains(o.AttributeId))
            .OrderBy(o => o.SortOrder)
            .ThenBy(o => o.Code)
            .Select(o => new { o.AttributeId, o.Code, o.LabelFa, o.SortOrder })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        var optionsByAttribute = options
            .GroupBy(o => o.AttributeId)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<LeafOptionDto>)group
                    .Select(o => new LeafOptionDto(o.Code, o.LabelFa, o.SortOrder))
                    .ToList());

        var unitCodes = attributes
            .Where(a => !string.IsNullOrWhiteSpace(a.UnitCode))
            .Select(a => a.UnitCode!)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var units = await TaxonomyAxisReader.LoadUnitsAsync(_db, unitCodes, cancellationToken).ConfigureAwait(false);

        var groups = new List<LeafGroupDto>();
        foreach (var group in attributes.GroupBy(a => a.GroupFa))
        {
            var groupAttributes = group
                .Select(a =>
                {
                    var unitCode = TaxonomyAxisReader.NormalizeCode(a.UnitCode);
                    var unit = unitCode is not null && units.TryGetValue(unitCode, out var resolved) ? resolved : null;
                    var optionRows = optionsByAttribute.TryGetValue(a.Id, out var rows) ? rows : [];
                    return new LeafAttributeDto(
                        a.Code,
                        a.TitleFa,
                        a.DataType,
                        a.IsRequired,
                        a.IsVariant,
                        unitCode,
                        unit,
                        optionRows,
                        a.AllowCustom);
                })
                .ToList();
            groups.Add(new LeafGroupDto(group.Key, groupAttributes));
        }

        // The attributes sequence is already ordered by SortOrder then Code, so each group is
        // represented at its first attribute; OrderBy is stable and keeps that order for ties.
        var orderedGroups = groups
            .OrderBy(g => attributes.First(a => a.GroupFa == g.GroupFa).SortOrder)
            .ThenBy(g => g.GroupFa, StringComparer.Ordinal)
            .ToList();

        return new LeafDetailDto(
            leaf.Id,
            leaf.Slug,
            leaf.TitleFa,
            leaf.PathFa,
            orderedGroups,
            leaf.AllowCustomAttributes);
    }

    private bool IsNpgsql() =>
        _db.Database.ProviderName?.Contains(_npgsqlProviderMarker, StringComparison.Ordinal) == true;

    private static NotFoundException TaxonomyNotFound(string key) =>
        new("taxonomy_not_found", $"Global taxonomy category '{key}' was not found.");
}
