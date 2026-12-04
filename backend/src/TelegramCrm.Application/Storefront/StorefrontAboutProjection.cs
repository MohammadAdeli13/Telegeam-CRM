using System.Text.Json;
using System.Text.RegularExpressions;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Builds the buyer-facing «About &amp; Support» block of <see cref="StorefrontShopDto"/> from the
/// merchant-authored <c>ShopSettings</c> rows (W3-5).
/// </summary>
/// <remarks>
/// <para>
/// Values are stored as <c>jsonb</c>: the Mini App writes plain text as a JSON string, older rows may hold
/// structured JSON, and a hand-edited row may hold anything at all. Parsing therefore mirrors the client
/// helper <c>parseSettingDisplayValue</c> so the merchant sees exactly what the buyer reads.
/// </para>
/// <para>
/// Everything here is defensive: only the three known keys are surfaced verbatim, the support handle is
/// validated instead of echoed (it becomes a link), and custom keys/values are filtered, truncated and capped
/// so a merchant cannot publish arbitrary internal settings — or an unbounded payload — on a public route.
/// Keys are trimmed and lower-cased before every check, so a merchant-entered <c>Instagram </c> reaches the
/// buyer as <c>instagram</c> instead of being silently dropped; the reserved-segment filter still runs on the
/// normalized key. No row identity (<c>Id</c>, <c>TenantId</c>, timestamps) ever reaches this projection.
/// </para>
/// </remarks>
public static partial class StorefrontAboutProjection
{
    /// <summary>Setting key holding the shop's free-text biography.</summary>
    public const string StoreBioKey = "store_bio";

    /// <summary>Setting key holding the support Telegram handle.</summary>
    public const string SupportTelegramKey = "support_telegram";

    /// <summary>Setting key holding the shipping note.</summary>
    public const string ShippingNoteKey = "shipping_note";

    /// <summary>Maximum number of custom fields exposed on the public shop payload.</summary>
    public const int MaxCustomFields = 20;

    /// <summary>Maximum length of one exposed custom field value.</summary>
    public const int MaxCustomFieldValueLength = 300;

    /// <summary>Maximum length of the free-text bio and shipping note exposed on the public shop payload.</summary>
    public const int MaxLongTextLength = 2000;

    /// <summary>Key segments whose presence marks a setting as internal, even when it looks public.</summary>
    private static readonly string[] _reservedKeyPrefixes = ["internal", "secret", "token", "key", "password"];

    private static readonly char[] _keySegmentSeparators = ['.', '_', '-'];

    /// <summary>
    /// Projects the shop's settings rows into the public «About &amp; Support» payload.
    /// </summary>
    /// <param name="settings">The tenant's <c>ShopSettings</c> as <c>(Key, Value)</c> pairs; duplicates keep the first value.</param>
    public static StorefrontAboutContent Project(IEnumerable<KeyValuePair<string, string>> settings)
    {
        ArgumentNullException.ThrowIfNull(settings);

        string? storeBio = null;
        string? supportTelegram = null;
        string? shippingNote = null;
        var customFields = new Dictionary<string, string>(StringComparer.Ordinal);

        foreach (var setting in settings)
        {
            var key = setting.Key.Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(key))
            {
                continue;
            }

            var display = ParseSettingDisplayValue(setting.Value).Trim();

            switch (key)
            {
                case StoreBioKey:
                    storeBio ??= NullIfEmpty(Truncate(display, MaxLongTextLength));
                    continue;
                case SupportTelegramKey:
                    supportTelegram ??= NormalizeSupportTelegram(display);
                    continue;
                case ShippingNoteKey:
                    shippingNote ??= NullIfEmpty(Truncate(display, MaxLongTextLength));
                    continue;
                default:
                    break;
            }

            if (display.Length == 0 || !IsPublicCustomKey(key))
            {
                continue;
            }

            customFields.TryAdd(key, Truncate(display, MaxCustomFieldValueLength));
        }

        var custom = customFields
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Take(MaxCustomFields)
            .Select(pair => new StorefrontCustomFieldDto(pair.Key, pair.Value))
            .ToList();

        return new StorefrontAboutContent(storeBio, supportTelegram, shippingNote, custom);
    }

    /// <summary>
    /// Unwraps a <c>jsonb</c> setting value into display text, mirroring the client
    /// <c>parseSettingDisplayValue</c>: a JSON string yields its text, <c>null</c> yields empty, any other JSON
    /// document yields its raw text, and a value that is not valid JSON is returned unchanged.
    /// </summary>
    public static string ParseSettingDisplayValue(string? rawJson)
    {
        if (string.IsNullOrEmpty(rawJson))
        {
            return string.Empty;
        }

        try
        {
            using var document = JsonDocument.Parse(rawJson);
            var root = document.RootElement;

            return root.ValueKind switch
            {
                JsonValueKind.String => root.GetString() ?? string.Empty,
                JsonValueKind.Null or JsonValueKind.Undefined => string.Empty,
                _ => root.GetRawText(),
            };
        }
        catch (JsonException)
        {
            return rawJson;
        }
    }

    /// <summary>
    /// Strips exactly one leading <c>@</c> and accepts only <c>^[A-Za-z][A-Za-z0-9_]{3,31}$</c>. Anything else —
    /// blanks, spaces, schemes, repeated <c>@</c> — becomes <c>null</c>: the handle is rendered as a
    /// <c>t.me</c> link, so it must never be echoed raw.
    /// </summary>
    public static string? NormalizeSupportTelegram(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var handle = raw.Trim();
        if (handle[0] == '@')
        {
            handle = handle[1..];
        }

        return SupportHandleRegex().IsMatch(handle) ? handle : null;
    }

    private static bool IsPublicCustomKey(string key) =>
        CustomFieldKeyRegex().IsMatch(key) && !IsReservedKey(key);

    /// <summary>
    /// A key is reserved when it starts with <c>_</c> or when any <c>._-</c>-separated segment starts with
    /// <c>internal</c>, <c>secret</c>, <c>token</c>, <c>key</c> or <c>password</c> — so <c>secret_note</c>,
    /// <c>api_key</c> and <c>internal.notes</c> never leave the tenant.
    /// </summary>
    private static bool IsReservedKey(string key)
    {
        if (key[0] == '_')
        {
            return true;
        }

        foreach (var segment in key.Split(_keySegmentSeparators, StringSplitOptions.RemoveEmptyEntries))
        {
            foreach (var prefix in _reservedKeyPrefixes)
            {
                if (segment.StartsWith(prefix, StringComparison.Ordinal))
                {
                    return true;
                }
            }
        }

        return false;
    }

    /// <summary>Cuts at <paramref name="maxLength"/> characters without splitting a surrogate pair.</summary>
    private static string Truncate(string value, int maxLength)
    {
        if (value.Length <= maxLength)
        {
            return value;
        }

        var length = maxLength;
        if (char.IsHighSurrogate(value[length - 1]))
        {
            length--;
        }

        return value[..length];
    }

    private static string? NullIfEmpty(string value) => value.Length == 0 ? null : value;

    [GeneratedRegex("^[A-Za-z][A-Za-z0-9_]{3,31}$", RegexOptions.CultureInvariant)]
    private static partial Regex SupportHandleRegex();

    [GeneratedRegex("^[a-z0-9][a-z0-9_.-]{0,63}$", RegexOptions.CultureInvariant)]
    private static partial Regex CustomFieldKeyRegex();
}

/// <summary>Projected «About &amp; Support» content of one shop, ready to append to <see cref="StorefrontShopDto"/>.</summary>
public sealed record StorefrontAboutContent(
    string? StoreBio,
    string? SupportTelegram,
    string? ShippingNote,
    IReadOnlyList<StorefrontCustomFieldDto> CustomFields);
