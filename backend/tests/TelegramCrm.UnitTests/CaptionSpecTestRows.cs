using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests;

/// <summary>
/// Maps the pre-v0.11.0 test fixture shape onto the §4.6 <see cref="CaptionSpecificationRow"/>:
/// a flat row with no group header, and selected options joined with the shop language's list
/// separator — the same value the old composer rendered.
/// </summary>
internal static class CaptionSpecTestRows
{
    public static CaptionSpecificationRow From(CaptionSpecTestRow row, bool rightToLeft) =>
        new(
            string.Empty,
            row.Key ?? string.Empty,
            row.Values is { Count: > 0 }
                ? string.Join(rightToLeft ? "، " : ", ", row.Values)
                : row.Value ?? string.Empty);

    public static List<CaptionSpecificationRow> From(
        IEnumerable<CaptionSpecTestRow> rows,
        bool rightToLeft = true) =>
        rows.Select(row => From(row, rightToLeft)).ToList();
}

internal sealed record CaptionSpecTestRow(string Key, string Value, IReadOnlyList<string>? Values = null);
