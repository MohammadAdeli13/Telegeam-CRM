using System.Text.Json;
using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Common;

public sealed record CategorySpecificationDefinitionDto(string Key, string Type, IReadOnlyList<string> Options);

/// <summary>One row of a product's specification sheet, in the merchant's order.</summary>
/// <remarks>
/// Shared by the merchant panel and the storefront product page: both features reference this type
/// from <c>Application.Common</c> so neither feature's DTO namespace depends on the other's.
/// </remarks>
public sealed record ProductSpecificationDto(string Key, string Value, IReadOnlyList<string>? Values = null);

/// <summary>
/// Canonical (de)serialisation of a product's specification sheet. The stored document is always a
/// <c>jsonb</c> array of <c>{"key","value"}</c> objects in the merchant's order — camelCase keys,
/// trimmed strings, never <c>null</c> (an empty sheet is <c>[]</c>).
/// </summary>
public static class ProductSpecifications
{
    /// <summary>Maximum number of rows in one product's sheet.</summary>
    public const int MaxRows = 30;

    /// <summary>Maximum length of a specification key after trimming.</summary>
    public const int MaxKeyLength = 64;

    /// <summary>Maximum length of a specification value after trimming.</summary>
    public const int MaxValueLength = 512;

    private const string _emptyDocument = "[]";

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        // `values` is genuinely optional: a text row must keep the historical {key,value} shape.
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>
    /// Serialises the rows to canonical JSON, trimming every key and value. Returns <c>[]</c> for an
    /// empty (or absent) sheet.
    /// </summary>
    public static string Serialize(IReadOnlyList<ProductSpecificationDto>? specifications)
    {
        if (specifications is null || specifications.Count == 0)
        {
            return _emptyDocument;
        }

        // Defence in depth behind the validator: a row that is `null` (only reachable through a hand-made
        // request or hand-edited data) is skipped rather than dereferenced, so this never throws a 500.
        var rows = new List<SpecificationRow>(specifications.Count);
        foreach (var specification in specifications)
        {
            if (specification is null)
            {
                continue;
            }

            var selected = specification.Values is { Count: > 0 }
                ? specification.Values.Select(v => v.Trim()).ToArray()
                : null;
            var value = selected is { Length: > 0 } ? string.Join("، ", selected) : specification.Value?.Trim() ?? string.Empty;
            rows.Add(new SpecificationRow(specification.Key?.Trim() ?? string.Empty, value, selected));
        }

        return JsonSerializer.Serialize(rows, _json);
    }

    /// <summary>
    /// Reads a stored sheet back. Tolerant by design: a row without both a string key and a string
    /// value is skipped rather than failing the read — the write path never produces one.
    /// </summary>
    public static IReadOnlyList<ProductSpecificationDto> Deserialize(string? specificationsJson)
    {
        if (string.IsNullOrWhiteSpace(specificationsJson))
        {
            return [];
        }

        JsonDocument? document;
        try
        {
            document = JsonDocument.Parse(specificationsJson);
        }
        catch (JsonException)
        {
            return [];
        }

        using (document)
        {
            if (document.RootElement.ValueKind != JsonValueKind.Array)
            {
                return [];
            }

            var rows = new List<ProductSpecificationDto>(document.RootElement.GetArrayLength());
            foreach (var row in document.RootElement.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object ||
                    !row.TryGetProperty("key", out var key) || key.ValueKind != JsonValueKind.String ||
                    !row.TryGetProperty("value", out var value) || value.ValueKind != JsonValueKind.String)
                {
                    continue;
                }

                var values = row.TryGetProperty("values", out var selected) && selected.ValueKind == JsonValueKind.Array
                    ? selected.EnumerateArray()
                        .Where(item => item.ValueKind == JsonValueKind.String)
                        .Select(item => item.GetString() ?? string.Empty)
                        .Where(item => item.Length != 0)
                        .ToArray()
                    : [];

                rows.Add(new ProductSpecificationDto(
                    key.GetString() ?? string.Empty,
                    value.GetString() ?? string.Empty,
                    values is { Length: > 0 } ? values : null));
            }

            return rows;
        }
    }

    private sealed record SpecificationRow(string Key, string Value, string[]? Values);
}
