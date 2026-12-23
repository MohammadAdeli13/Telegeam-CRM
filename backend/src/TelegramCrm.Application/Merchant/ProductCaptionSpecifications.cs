using System.Globalization;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// One rendered specification row of a channel caption / share post (v0.11.0 contract §4.6): the
/// global group heading, the attribute (or custom row) label, and the already-formatted value.
/// </summary>
public sealed record CaptionSpecificationRow(string GroupFa, string LabelFa, string DisplayValue);

/// <summary>
/// Loads the channel-caption specification rows for a product from the v0.11.0 taxonomy tables —
/// never from the legacy <c>SpecificationsJson</c> column (contract §4.6).
/// </summary>
public static class ProductCaptionSpecifications
{
    private const string _yesLabel = "بله";
    private const string _noLabel = "خیر";

    /// <summary>
    /// Builds the caption rows of <paramref name="product"/>: structured rows from
    /// <c>ProductAttributeValues</c> joined with the linked leaf's <c>GlobalCategoryAttributes</c>
    /// (ordered by <c>SortOrder</c> then <c>Code</c>, grouped by <c>GroupFa</c>), followed by the
    /// product's <c>ProductCustomSpecifications</c> rows as <c>Title</c>/<c>Value</c> pairs in
    /// <c>Position</c> order. An <c>other-products</c> product has no structured rows, so it
    /// renders its custom rows only.
    /// </summary>
    public static async Task<IReadOnlyList<CaptionSpecificationRow>> LoadAsync(
        IAppDbContext db,
        Product product,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(product);

        var rows = new List<CaptionSpecificationRow>();
        await AppendStructuredRowsAsync(db, product, rows, cancellationToken).ConfigureAwait(false);
        await AppendCustomRowsAsync(db, product, rows, cancellationToken).ConfigureAwait(false);
        return rows;
    }

    private static async Task AppendStructuredRowsAsync(
        IAppDbContext db,
        Product product,
        List<CaptionSpecificationRow> rows,
        CancellationToken cancellationToken)
    {
        if (product.GlobalCategoryId is not { } leafId)
        {
            return;
        }

        var values = await LoadEffectiveAttributeValuesAsync(db, product.Id, cancellationToken).ConfigureAwait(false);
        if (values.Count == 0)
        {
            return;
        }

        List<Guid> attributeIds = values.Select(v => v.AttributeId).Distinct().ToList();
        var attributes = await db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leafId && attributeIds.Contains(a.Id))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (attributes.Count == 0)
        {
            return;
        }

        List<Guid> selectIds = attributes
            .Where(a => string.Equals(a.DataType, "select", StringComparison.Ordinal))
            .Select(a => a.Id)
            .ToList();
        var optionLabels = new Dictionary<(Guid AttributeId, string Code), string>();
        if (selectIds.Count > 0)
        {
            var options = await db.GlobalAttributeOptions
                .AsNoTracking()
                .Where(o => selectIds.Contains(o.AttributeId))
                .Select(o => new { o.AttributeId, o.Code, o.LabelFa })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            foreach (var option in options)
            {
                optionLabels[(option.AttributeId, option.Code)] = option.LabelFa;
            }
        }

        List<string> unitCodes = attributes
            .Where(a => a.UnitCode is not null)
            .Select(a => a.UnitCode!)
            .Distinct()
            .ToList();
        var unitSymbols = new Dictionary<string, string>(StringComparer.Ordinal);
        if (unitCodes.Count > 0)
        {
            var units = await db.GlobalUnits
                .AsNoTracking()
                .Where(u => unitCodes.Contains(u.Code))
                .Select(u => new { u.Code, u.Symbol })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);
            foreach (var unit in units)
            {
                unitSymbols[unit.Code] = unit.Symbol;
            }
        }

        var valueByAttribute = values
            .GroupBy(v => v.AttributeId)
            .ToDictionary(group => group.Key, group => group.First());

        var ordered = attributes
            .Where(a => valueByAttribute.ContainsKey(a.Id))
            .OrderBy(a => a.SortOrder)
            .ThenBy(a => a.Code, StringComparer.Ordinal)
            .ToList();

        var grouped = ordered
            .Select(attribute =>
            {
                var value = valueByAttribute[attribute.Id];
                string? displayValue;
                switch (attribute.DataType)
                {
                    case "select":
                        displayValue = value.OptionCode is not null
                            ? optionLabels.GetValueOrDefault((attribute.Id, value.OptionCode)) ?? value.OptionCode
                            : value.TextValue;
                        break;
                    case "number":
                        displayValue = value.NumberValue is { } number
                            ? FormatNumber(number, attribute.UnitCode is null ? null : unitSymbols.GetValueOrDefault(attribute.UnitCode))
                            : value.TextValue;
                        break;
                    case "boolean":
                        displayValue = value.BooleanValue is { } flag ? (flag ? _yesLabel : _noLabel) : value.TextValue;
                        break;
                    default:
                        displayValue = value.TextValue;
                        break;
                }

                return (
                    GroupFa: attribute.GroupFa ?? string.Empty,
                    label: attribute.TitleFa,
                    SortOrder: attribute.SortOrder,
                    Code: attribute.Code,
                    DisplayValue: displayValue);
            })
            .Where(row => !string.IsNullOrWhiteSpace(row.DisplayValue))
            .ToList();

        foreach (var entry in grouped
            .GroupBy(row => row.GroupFa)
            .OrderBy(group => group.Min(row => row.SortOrder))
            .ThenBy(group => group.Key, StringComparer.Ordinal)
            .SelectMany(group => group
                .OrderBy(row => row.SortOrder)
                .ThenBy(row => row.Code, StringComparer.Ordinal)))
        {
            rows.Add(new CaptionSpecificationRow(
                entry.GroupFa,
                entry.label?.Trim() ?? string.Empty,
                entry.DisplayValue!.Trim()));
        }
    }

    private static async Task AppendCustomRowsAsync(
        IAppDbContext db,
        Product product,
        List<CaptionSpecificationRow> rows,
        CancellationToken cancellationToken)
    {
        var customRows = await LoadEffectiveCustomSpecificationsAsync(db, product.Id, cancellationToken)
            .ConfigureAwait(false);

        foreach (var row in customRows.OrderBy(row => row.Position).ThenBy(row => row.Id))
        {
            string title = row.Title?.Trim() ?? string.Empty;
            string value = row.Value?.Trim() ?? string.Empty;
            if (title.Length == 0 || value.Length == 0)
            {
                continue;
            }

            rows.Add(new CaptionSpecificationRow(string.Empty, title, value));
        }
    }

    /// <summary>
    /// Reads persisted rows and overlays pending tracked changes, so a caption built before
    /// <c>SaveChangesAsync</c> (revision bump inside a product PATCH) sees the new values.
    /// </summary>
    private static async Task<List<ProductAttributeValue>> LoadEffectiveAttributeValuesAsync(
        IAppDbContext db,
        Guid productId,
        CancellationToken cancellationToken)
    {
        var persisted = await db.ProductAttributeValues
            .AsNoTracking()
            .Where(v => v.ProductId == productId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (db is not DbContext context)
        {
            return persisted;
        }

        var byId = persisted.ToDictionary(value => value.Id);
        foreach (var entry in context.ChangeTracker.Entries<ProductAttributeValue>())
        {
            if (entry.Entity.ProductId != productId)
            {
                continue;
            }

            switch (entry.State)
            {
                case EntityState.Added:
                case EntityState.Modified:
                    byId[entry.Entity.Id] = entry.Entity;
                    break;
                case EntityState.Deleted:
                    byId.Remove(entry.Entity.Id);
                    break;
            }
        }

        return byId.Values.ToList();
    }

    private static async Task<List<ProductCustomSpecification>> LoadEffectiveCustomSpecificationsAsync(
        IAppDbContext db,
        Guid productId,
        CancellationToken cancellationToken)
    {
        var persisted = await db.ProductCustomSpecifications
            .AsNoTracking()
            .Where(s => s.ProductId == productId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (db is not DbContext context)
        {
            return persisted;
        }

        var byId = persisted.ToDictionary(specification => specification.Id);
        foreach (var entry in context.ChangeTracker.Entries<ProductCustomSpecification>())
        {
            if (entry.Entity.ProductId != productId)
            {
                continue;
            }

            switch (entry.State)
            {
                case EntityState.Added:
                case EntityState.Modified:
                    byId[entry.Entity.Id] = entry.Entity;
                    break;
                case EntityState.Deleted:
                    byId.Remove(entry.Entity.Id);
                    break;
            }
        }

        return byId.Values.ToList();
    }

    private static string FormatNumber(decimal number, string? unitSymbol)
    {
        string formatted = number.ToString("0.####", CultureInfo.InvariantCulture);
        return string.IsNullOrEmpty(unitSymbol) ? formatted : $"{formatted} {unitSymbol}";
    }
}
