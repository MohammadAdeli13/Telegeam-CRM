using System.Text.RegularExpressions;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// The one place that knows what a carrier name and a tracking code may look like (v0.4.0-contract §2.5/§2.6).
/// </summary>
/// <remarks>
/// Both the merchant PATCH endpoint and the bulk CSV/XLSX import go through these rules, so a code the importer
/// accepts can never be one the single-order endpoint would reject.
/// </remarks>
public static class OrderTrackingRules
{
    /// <summary>Maximum stored carrier name length (the column is 80, the wire contract 64).</summary>
    public const int MaxCarrierLength = 64;

    /// <summary>Maximum stored tracking-code length.</summary>
    public const int MaxTrackingCodeLength = 64;

    /// <summary>Shortest accepted tracking code.</summary>
    public const int MinTrackingCodeLength = 2;

    /// <summary>Carriers and postal services use letters, digits and a handful of separators.</summary>
    public static Regex TrackingCodePattern { get; } = new(
        $"^[A-Za-z0-9._-]{{{MinTrackingCodeLength},{MaxTrackingCodeLength}}}$",
        RegexOptions.CultureInvariant | RegexOptions.Compiled);

    /// <summary>Trims a carrier name; blank becomes <c>null</c>.</summary>
    /// <exception cref="DomainException"><c>422 tracking_invalid</c> when the value is too long.</exception>
    public static string? NormalizeCarrier(string? raw)
    {
        if (!TryNormalizeCarrier(raw, out var carrier))
        {
            throw InvalidTracking($"A carrier name must be at most {MaxCarrierLength} characters.");
        }

        return carrier;
    }

    /// <summary>Validates and trims a tracking code.</summary>
    /// <exception cref="DomainException"><c>422 tracking_invalid</c> when the value does not match the shape.</exception>
    public static string NormalizeTrackingCode(string raw)
    {
        if (!TryNormalizeTrackingCode(raw, out var code))
        {
            throw InvalidTracking(
                $"A tracking code must be {MinTrackingCodeLength}..{MaxTrackingCodeLength} characters of [A-Za-z0-9._-].");
        }

        return code;
    }

    /// <summary>Non-throwing carrier normalisation, used to report per-row import errors instead of failing the file.</summary>
    public static bool TryNormalizeCarrier(string? raw, out string? carrier)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            carrier = null;
            return true;
        }

        var trimmed = raw.Trim();
        carrier = trimmed.Length <= MaxCarrierLength ? trimmed : null;
        return carrier is not null;
    }

    /// <summary>Non-throwing tracking-code validation, used to report per-row import errors instead of failing the file.</summary>
    public static bool TryNormalizeTrackingCode(string? raw, out string code)
    {
        code = raw?.Trim() ?? string.Empty;
        return TrackingCodePattern.IsMatch(code);
    }

    private static DomainException InvalidTracking(string message) =>
        new("tracking_invalid", message);
}
