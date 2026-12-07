using System.Text.Json;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Common;

/// <summary>Exact-category ordered suggestions, independent of saved product specifications.</summary>
public static class CategorySpecificationTemplate
{
    public const string InvalidCode = "invalid_specification_template";

    public static Dictionary<string, string[]> Errors(IReadOnlyList<string>? keys)
    {
        var errors = new Dictionary<string, string[]>(StringComparer.Ordinal);
        if (keys is null)
        {
            return errors;
        }

        if (keys.Count > 30)
        {
            errors["specificationTemplate"] = ["A template may contain at most 30 keys."];
        }

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < keys.Count; i++)
        {
            var key = keys[i]?.Trim();
            if (string.IsNullOrEmpty(key) || key.Length > 64)
            {
                errors[$"specificationTemplate[{i}]"] = ["A template key must contain 1 to 64 characters after trimming."];
            }
            else if (!seen.Add(key))
            {
                errors["specificationTemplate"] = ["Template keys must be unique after trimming, ignoring case."];
            }
        }

        return errors;
    }

    public static string Serialize(IReadOnlyList<string>? keys)
    {
        var errors = Errors(keys);
        if (errors.Count != 0)
        {
            throw new DomainException(InvalidCode, "The specification template is invalid.",
                new Dictionary<string, object?> { ["errors"] = errors });
        }

        return JsonSerializer.Serialize(keys?.Select(key => key.Trim()).ToArray() ?? []);
    }

    /// <summary>Defensive read of legacy/manual documents; corrupt suggestions are never published.</summary>
    public static IReadOnlyList<string> Deserialize(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return [];
        }

        try
        {
            var keys = JsonSerializer.Deserialize<string[]>(json);
            return keys is null || Errors(keys).Count != 0 ? [] : keys.Select(key => key.Trim()).ToArray();
        }
        catch (JsonException)
        {
            return [];
        }
    }
}
