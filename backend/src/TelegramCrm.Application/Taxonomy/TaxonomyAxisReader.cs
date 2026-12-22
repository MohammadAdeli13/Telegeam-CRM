using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Taxonomy;

/// <summary>
/// Shared reader for the taxonomy → variant bridge (v0.10.0 contract §3.3): loads the
/// <c>IsVariant</c> attributes of a depth-3 leaf with their sorted options and unit metadata.
/// Read-only <c>AsNoTracking</c>; used by the merchant preset-axes endpoint and by the strict
/// <c>presetAxes</c> variant write path so both resolve codes through exactly the same rules.
/// </summary>
public static class TaxonomyAxisReader
{
    /// <summary>Projection of one variant-capable attribute with its options.</summary>
    internal sealed record AxisRow(
        Guid AttributeId,
        string Code,
        string TitleFa,
        string? UnitCode,
        int SortOrder);

    /// <summary>Projection of one option of a variant-capable attribute.</summary>
    internal sealed record OptionRow(Guid AttributeId, string Code, string LabelFa, int SortOrder);

    /// <summary>
    /// Loads the <c>IsVariant = true</c> attributes of <paramref name="leafCategoryId"/> ordered by
    /// <c>SortOrder</c> (tie-break: <c>Code</c>), their options ordered by <c>SortOrder</c>
    /// (tie-break: <c>Code</c>) and the unit symbols those attributes reference.
    /// </summary>
    public static async Task<PresetAxesDto> LoadPresetAxesAsync(
        IAppDbContext db,
        Guid leafCategoryId,
        CancellationToken cancellationToken)
    {
        var attributes = await db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leafCategoryId && a.IsVariant)
            .OrderBy(a => a.SortOrder)
            .ThenBy(a => a.Code)
            .Select(a => new AxisRow(a.Id, a.Code, a.TitleFa, a.UnitCode, a.SortOrder))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (attributes.Count == 0)
        {
            return new PresetAxesDto([]);
        }

        var attributeIds = attributes.Select(a => a.AttributeId).ToList();
        var options = await db.GlobalAttributeOptions
            .AsNoTracking()
            .Where(o => attributeIds.Contains(o.AttributeId))
            .OrderBy(o => o.SortOrder)
            .ThenBy(o => o.Code)
            .Select(o => new OptionRow(o.AttributeId, o.Code, o.LabelFa, o.SortOrder))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var optionsByAttribute = options
            .GroupBy(o => o.AttributeId)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<OptionRow>)group.ToList());

        var unitCodes = attributes
            .Where(a => !string.IsNullOrWhiteSpace(a.UnitCode))
            .Select(a => a.UnitCode!)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var units = await LoadUnitsAsync(db, unitCodes, cancellationToken).ConfigureAwait(false);

        var axes = attributes
            .Select(attribute =>
            {
                var axisOptions = optionsByAttribute.TryGetValue(attribute.AttributeId, out var rows)
                    ? rows.Select(o => new PresetAxisOptionDto(o.Code, o.LabelFa, o.SortOrder)).ToList()
                    : [];
                var unitCode = NormalizeCode(attribute.UnitCode);
                var unit = unitCode is not null && units.TryGetValue(unitCode, out var leafUnit) ? leafUnit : null;
                return new PresetAxisDto(attribute.Code, attribute.TitleFa, unitCode, unit, axisOptions);
            })
            .ToList();

        return new PresetAxesDto(axes);
    }

    /// <summary>Resolves <c>GlobalUnits</c> rows by code for the supplied codes (one grouped query).</summary>
    public static async Task<Dictionary<string, LeafUnitDto>> LoadUnitsAsync(
        IAppDbContext db,
        List<string> unitCodes,
        CancellationToken cancellationToken)
    {
        if (unitCodes.Count == 0)
        {
            return [];
        }

        var units = await db.GlobalUnits
            .AsNoTracking()
            .Where(u => unitCodes.Contains(u.Code))
            .Select(u => new LeafUnitDto(u.Code, u.Symbol))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        return units.ToDictionary(u => u.Code, StringComparer.Ordinal);
    }

    public static string? NormalizeCode(string? code) =>
        string.IsNullOrWhiteSpace(code) ? null : code.Trim();
}
