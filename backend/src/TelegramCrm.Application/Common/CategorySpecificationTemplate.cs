using System.Text.Json;
using System.Text.Json.Serialization;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Common;

/// <summary>Ordered, typed category specification definitions (ADR-0009 §2.1).</summary>
/// <remarks>
/// The stored document is always an ordered array of <c>{"key","type","options"}</c> objects —
/// camelCase keys, trimmed strings, <c>options</c> empty for <c>text</c>. A legacy array whose first
/// element is a string is still read as <c>text</c> definitions, so a restored dump that missed the
/// data migration stays usable.
/// </remarks>
public static class CategorySpecificationTemplate
{
    public const string InvalidCode = "invalid_specification_template";

    /// <summary>The free-text definition type.</summary>
    public const string TextType = "text";

    /// <summary>The single/multi-choice definition type.</summary>
    public const string ChoiceType = "choice";

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static Dictionary<string, string[]> Errors(IReadOnlyList<CategorySpecificationDefinitionDto>? definitions)
    {
        var errors = new Dictionary<string, string[]>(StringComparer.Ordinal);
        if (definitions is null)
        {
            return errors;
        }

        if (definitions.Count > 30)
        {
            errors["specificationTemplate"] = ["A template may contain at most 30 definitions."];
        }

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < definitions.Count; i++)
        {
            var item = definitions[i];
            var key = item?.Key?.Trim();
            if (string.IsNullOrEmpty(key) || key.Length > 64)
            {
                errors[$"specificationTemplate[{i}].key"] =
                    ["A template key must contain 1 to 64 characters after trimming."];
            }
            else if (!seen.Add(key))
            {
                errors["specificationTemplate"] = ["Template keys must be unique after trimming, ignoring case."];
            }

            var type = item?.Type;
            var options = item?.Options;
            if (!string.Equals(type, TextType, StringComparison.Ordinal) &&
                !string.Equals(type, ChoiceType, StringComparison.Ordinal))
            {
                errors[$"specificationTemplate[{i}].type"] = ["Type must be text or choice."];
            }
            else if (string.Equals(type, TextType, StringComparison.Ordinal) && options is { Count: > 0 })
            {
                errors[$"specificationTemplate[{i}].options"] = ["Text definitions cannot have options."];
            }
            else if (string.Equals(type, ChoiceType, StringComparison.Ordinal))
            {
                if (options is null || options.Count is < 1 or > 20)
                {
                    errors[$"specificationTemplate[{i}].options"] =
                        ["Choice definitions require 1 to 20 options."];
                }
                else
                {
                    var optionKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    for (var j = 0; j < options.Count; j++)
                    {
                        var option = options[j]?.Trim();
                        if (string.IsNullOrEmpty(option) || option.Length > 64)
                        {
                            errors[$"specificationTemplate[{i}].options[{j}]"] =
                                ["Options must contain 1 to 64 characters after trimming."];
                        }
                        else if (!optionKeys.Add(option))
                        {
                            errors[$"specificationTemplate[{i}].options"] =
                                ["Options must be unique after trimming, ignoring case."];
                        }
                    }
                }
            }
        }

        return errors;
    }

    public static string Serialize(IReadOnlyList<CategorySpecificationDefinitionDto>? definitions)
    {
        var errors = Errors(definitions);
        if (errors.Count != 0)
        {
            throw new DomainException(
                InvalidCode,
                "The specification template is invalid.",
                new Dictionary<string, object?> { ["errors"] = errors });
        }

        var normalized = definitions?
            .Select(definition => new CategorySpecificationDefinitionDto(
                definition.Key.Trim(),
                definition.Type,
                (definition.Options ?? []).Select(option => option.Trim()).ToArray()))
            .ToArray() ?? [];

        return JsonSerializer.Serialize(normalized, _json);
    }

    /// <summary>Defensive read of legacy/manual documents; corrupt suggestions are never published.</summary>
    public static IReadOnlyList<CategorySpecificationDefinitionDto> Deserialize(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return [];
        }

        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Array)
            {
                return [];
            }

            if (root.GetArrayLength() > 0 && root[0].ValueKind == JsonValueKind.String)
            {
                var legacy = root.EnumerateArray()
                    .Select(item => item.GetString() ?? string.Empty)
                    .Select(key => new CategorySpecificationDefinitionDto(key.Trim(), TextType, []))
                    .ToArray();

                return Errors(legacy).Count == 0 ? legacy : [];
            }

            var definitions = JsonSerializer.Deserialize<CategorySpecificationDefinitionDto[]>(json, _json) ?? [];
            if (Errors(definitions).Count != 0)
            {
                return [];
            }

            return definitions
                .Select(definition => new CategorySpecificationDefinitionDto(
                    definition.Key.Trim(),
                    definition.Type,
                    (definition.Options ?? []).Select(option => option.Trim()).ToArray()))
                .ToArray();
        }
        catch (JsonException)
        {
            return [];
        }
    }

    /// <summary>
    /// Merges definitions root → … → own. Duplicate keys (trimmed, case-insensitive) keep the position
    /// of their first (ancestor) occurrence while the nearest definition supplies type/options.
    /// </summary>
    public static IReadOnlyList<CategorySpecificationDefinitionDto> Merge(
        IEnumerable<IReadOnlyList<CategorySpecificationDefinitionDto>> rootToOwn)
    {
        var effective = new List<CategorySpecificationDefinitionDto>();
        var positions = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);

        foreach (var definition in rootToOwn.SelectMany(definitions => definitions))
        {
            var key = definition.Key.Trim();
            if (positions.TryGetValue(key, out var index))
            {
                effective[index] = definition;
            }
            else
            {
                positions[key] = effective.Count;
                effective.Add(definition);
            }
        }

        return effective;
    }
}
