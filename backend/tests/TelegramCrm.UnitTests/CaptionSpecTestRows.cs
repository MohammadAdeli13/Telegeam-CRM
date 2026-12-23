using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests;

/// <summary>
/// Maps the legacy <see cref="ProductSpecificationDto"/> fixtures (pre-v0.11.0 golden vectors and
/// random generators) onto the §4.6 <see cref="CaptionSpecificationRow"/> shape: a flat row with no
/// group header, and selected options joined with the shop language's list separator — the same
/// value the old composer rendered.
/// </summary>
internal static class CaptionSpecTestRows
{
    public static CaptionSpecificationRow From(ProductSpecificationDto row, bool rightToLeft) =>
        new(
            string.Empty,
            row.Key ?? string.Empty,
            row.Values is { Count: > 0 }
                ? string.Join(rightToLeft ? "، " : ", ", row.Values)
                : row.Value ?? string.Empty);

    public static List<CaptionSpecificationRow> From(
        IEnumerable<ProductSpecificationDto> rows,
        bool rightToLeft = true) =>
        rows.Select(row => From(row, rightToLeft)).ToList();
}
