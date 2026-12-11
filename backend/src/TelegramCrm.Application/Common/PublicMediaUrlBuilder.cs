using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.Application.Common;

/// <summary>
/// The single place that turns a persisted media key into an absolute public URL (hotfix
/// 2026-12: shop logo on share surfaces).
/// </summary>
public interface IPublicMediaUrlBuilder
{
    /// <summary>
    /// Resolves a stored key to the absolute public URL a crawler can fetch, or <c>null</c> when the key
    /// cannot be served (blank, malformed, belongs to another tenant, or has no file behind it).
    /// </summary>
    /// <remarks>
    /// Never throws for a user-facing share path: an unusable key degrades to <c>null</c> so the caller can
    /// fall back (default icon / article without a photo) instead of publishing a URL that 404s.
    /// </remarks>
    Task<string?> BuildAbsoluteAsync(
        Guid tenantId,
        string? storagePath,
        string publicBaseUrl,
        CancellationToken ct = default);
}

/// <summary>
/// Default <see cref="IPublicMediaUrlBuilder"/>: validates the persisted key against the
/// <c>SaveAsync</c> shape <c>{tenantId}/{entity}/{id}/{file}</c>, proves the object exists, and then joins
/// it onto the public origin.
/// </summary>
public sealed partial class PublicMediaUrlBuilder : IPublicMediaUrlBuilder
{
    /// <summary>
    /// Mandatory key segments. Three is the shape written before the entity segment existed
    /// (<c>{tenantId}/{assetId}/logo.png</c>) and it points at a path the static-file route does not serve.
    /// </summary>
    public const int MinKeySegments = 4;

    private readonly IFileStorageService _storage;
    private readonly ILogger<PublicMediaUrlBuilder> _logger;

    public PublicMediaUrlBuilder(IFileStorageService storage, ILogger<PublicMediaUrlBuilder> logger)
    {
        _storage = storage;
        _logger = logger;
    }

    public async Task<string?> BuildAbsoluteAsync(
        Guid tenantId,
        string? storagePath,
        string publicBaseUrl,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(storagePath))
        {
            return null;
        }

        var raw = storagePath.Trim();

        // Legacy rows may already carry an absolute URL (an earlier upload wrote the CDN/origin form):
        //   * remote/CDN base -> authoritative, passthrough (it is not this app's URL to validate);
        //   * own-origin     -> re-validated as a key, because it points at this app's own static-file
        //                       route and may be exactly the stale path that 404s.
        if (IsAbsoluteHttpUrl(raw))
        {
            if (!TryMapOwnOriginAbsoluteToKey(raw, publicBaseUrl, out var mappedKey))
            {
                return raw;
            }

            raw = mappedKey;
        }

        var key = NormalizeKey(raw);
        if (!HasUsableKeyShape(tenantId, key))
        {
            LogKeyRejected(tenantId, key);
            return null;
        }

        Stream? probe;
        try
        {
            // Read access is the only availability signal this layer has. The stream is never read:
            // existence, not content, is what the caller needs.
            probe = await _storage.OpenReadAsync(tenantId, key, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or NotSupportedException or ArgumentException)
        {
            probe = null;
        }

        if (probe is null)
        {
            LogFileMissing(tenantId, key);
            return null;
        }

        try
        {
            var publicUrl = _storage.GetPublicUrl(key);
            if (IsAbsoluteHttpUrl(publicUrl))
            {
                // A remote/CDN base already produced an absolute URL: it is authoritative, so never prefix it.
                return publicUrl.Trim();
            }

            return publicBaseUrl.TrimEnd('/') + "/" + publicUrl.TrimStart('/');
        }
        finally
        {
            // Disposed on every path that opened it, not only the one that returns a URL.
            await probe.DisposeAsync().ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Maps an absolute value that sits on this app's own origin back to the storage key it denotes, so it
    /// goes through the same validation/probe/join as a bare key. Returns <c>false</c> for a foreign origin,
    /// a different scheme/port, or a value that does not parse as a URI — the caller passes those through
    /// untouched (a CDN base is authoritative). Never throws.
    /// </summary>
    private bool TryMapOwnOriginAbsoluteToKey(string value, string publicBaseUrl, out string key)
    {
        key = string.Empty;

        if (!Uri.TryCreate(value, UriKind.Absolute, out var absolute))
        {
            return false;
        }

        // Without an absolute public origin there is no own origin to claim: keep the value as-is.
        if (string.IsNullOrWhiteSpace(publicBaseUrl) ||
            !Uri.TryCreate(publicBaseUrl.Trim(), UriKind.Absolute, out var origin))
        {
            return false;
        }

        // Uri normalizes the default port (443 for https, 80 for http) and lowercases the host, so an
        // explicit default port and a different host casing still match here.
        if (!string.Equals(absolute.Scheme, origin.Scheme, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(absolute.Host, origin.Host, StringComparison.OrdinalIgnoreCase) ||
            absolute.Port != origin.Port)
        {
            return false;
        }

        var path = absolute.AbsolutePath;
        var prefix = StoragePublicPathPrefix();
        if (prefix.Length > 1 && path.StartsWith(prefix + "/", StringComparison.Ordinal))
        {
            path = path[(prefix.Length + 1)..];
        }

        try
        {
            key = Uri.UnescapeDataString(path);
        }
        catch (UriFormatException)
        {
            return false;
        }

        return true;
    }

    /// <summary>
    /// Path prefix the static-file route serves the storage root under (<c>/files</c> by default), derived
    /// from the storage layer itself so it cannot drift from <see cref="IFileStorageService.GetPublicUrl"/>.
    /// An empty key is the documented way to ask for the base; a base with no path (<c>/</c>) yields no prefix.
    /// </summary>
    private string StoragePublicPathPrefix()
    {
        var baseUrl = _storage.GetPublicUrl(string.Empty).Trim();
        if (Uri.TryCreate(baseUrl, UriKind.Absolute, out var absoluteBase))
        {
            baseUrl = absoluteBase.AbsolutePath;
        }

        return "/" + baseUrl.Replace('\\', '/').Trim('/');
    }

    /// <summary>
    /// <c>\</c>→<c>/</c>, duplicate slashes collapsed, leading/trailing slashes trimmed. Splitting with
    /// <see cref="StringSplitOptions.RemoveEmptyEntries"/> does all three in one pass.
    /// </summary>
    private static string NormalizeKey(string raw) =>
        string.Join('/', raw.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries));

    /// <summary>
    /// True only for the key shape the storage layer could have written: <c>{tenantId}/{entity}/{id}/{file}</c>
    /// with no scheme, no <c>.</c>/<c>..</c> segment, and inside the caller's own tenant namespace. This is a
    /// shape gate, not a path oracle: it requires at least four segments and existence is the authority —
    /// <see cref="IFileStorageService.OpenReadAsync"/> is what proves a file really sits at the key.
    /// </summary>
    private static bool HasUsableKeyShape(Guid tenantId, string key)
    {
        if (key.Contains("://", StringComparison.Ordinal) || HasSchemeSegment(key))
        {
            return false;
        }

        var segments = key.Split('/');
        if (segments.Length < MinKeySegments)
        {
            return false;
        }

        foreach (var segment in segments)
        {
            if (segment is "." or "..")
            {
                return false;
            }
        }

        // Ordinal, not case-insensitive: the tenant segment is written from Guid.ToString() by SaveAsync,
        // so anything else is not a key this tenant's storage produced.
        return key.StartsWith($"{tenantId}/", StringComparison.Ordinal);
    }

    /// <summary>
    /// Rejects a segment that starts with a URI scheme (<c>https:</c>, <c>javascript:</c>, <c>file:</c> …).
    /// Duplicate-slash collapsing turns <c>https://host</c> into <c>https:/host</c>, so a per-segment
    /// scheme check is what actually catches an embedded absolute URL.
    /// </summary>
    private static bool HasSchemeSegment(string key)
    {
        foreach (var segment in key.Split('/'))
        {
            var colon = segment.IndexOf(':', StringComparison.Ordinal);
            if (colon <= 0)
            {
                continue;
            }

            var scheme = segment.AsSpan(0, colon);
            if (!char.IsAsciiLetter(scheme[0]))
            {
                continue;
            }

            var schemeShaped = true;
            foreach (var c in scheme[1..])
            {
                if (!char.IsAsciiLetterOrDigit(c) && c is not ('+' or '-' or '.'))
                {
                    schemeShaped = false;
                    break;
                }
            }

            if (schemeShaped)
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsAbsoluteHttpUrl(string value) =>
        value.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
        value.StartsWith("https://", StringComparison.OrdinalIgnoreCase);

    [LoggerMessage(
        EventId = 2120,
        EventName = "PublicMediaKeyRejected",
        Level = LogLevel.Warning,
        Message = "Public media key rejected for tenant {TenantId}: {StoragePath}.")]
    private partial void LogKeyRejected(Guid tenantId, string storagePath);

    [LoggerMessage(
        EventId = 2121,
        EventName = "PublicMediaFileMissing",
        Level = LogLevel.Warning,
        Message = "Public media file is missing or unreadable for tenant {TenantId}: {StoragePath}.")]
    private partial void LogFileMissing(Guid tenantId, string storagePath);
}
