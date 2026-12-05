using System.Text.Json;
using System.Text.RegularExpressions;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Builds the buyer-facing «About &amp; Support» block of <see cref="StorefrontShopDto"/> from the
/// merchant-authored <c>ShopSettings</c> rows (W3-5, extended by W6-8).
/// </summary>
/// <remarks>
/// <para>
/// Values are stored as <c>jsonb</c>: the Mini App writes plain text as a JSON string, older rows may hold
/// structured JSON, and a hand-edited row may hold anything at all. Parsing therefore mirrors the client
/// helper <c>parseSettingDisplayValue</c> so the merchant sees exactly what the buyer reads.
/// </para>
/// <para>
/// Everything here is defensive: only the known keys are surfaced verbatim, support handles are validated
/// instead of echoed (they become links), and custom keys/values are filtered, truncated and capped so a
/// merchant cannot publish arbitrary internal settings — or an unbounded payload — on a public route.
/// Keys are trimmed and lower-cased before every check, so a merchant-entered <c>Instagram </c> reaches the
/// buyer as <c>instagram</c> instead of being silently dropped; the reserved-segment filter still runs on the
/// normalized key. No row identity (<c>Id</c>, <c>TenantId</c>, timestamps) ever reaches this projection.
/// </para>
/// <para>
/// The structured contact keys of W6-8 (<c>support_telegram_accounts</c>, <c>support_phone</c>,
/// <c>support_email</c>, <c>telegram_channel</c>, <c>instagram</c>, <c>website</c>, <c>working_hours</c>,
/// <c>shop_address</c>) are consumed by their own fields and are never repeated in <c>customFields</c>: they
/// are settings, not merchant-authored labels. The legacy <c>support_telegram</c> key keeps its exact old
/// meaning and mirrors the first account's handle, so a client built before W6-8 keeps working.
/// </para>
/// </remarks>
public static partial class StorefrontAboutProjection
{
    /// <summary>Setting key holding the shop's free-text biography.</summary>
    public const string StoreBioKey = "store_bio";

    /// <summary>Legacy setting key holding the support Telegram handle (mirrors the first account).</summary>
    public const string SupportTelegramKey = "support_telegram";

    /// <summary>Setting key holding the JSON array of support accounts (W6-8).</summary>
    public const string SupportTelegramAccountsKey = "support_telegram_accounts";

    /// <summary>Setting key holding the support phone number (free text).</summary>
    public const string SupportPhoneKey = "support_phone";

    /// <summary>Setting key holding the support e-mail address (free text).</summary>
    public const string SupportEmailKey = "support_email";

    /// <summary>Setting key holding the shop's Telegram channel handle.</summary>
    public const string TelegramChannelKey = "telegram_channel";

    /// <summary>Setting key holding the shop's Instagram handle or URL text.</summary>
    public const string InstagramKey = "instagram";

    /// <summary>Setting key holding the shop's website (<c>https://</c> only).</summary>
    public const string WebsiteKey = "website";

    /// <summary>Setting key holding the shop's working hours (free text).</summary>
    public const string WorkingHoursKey = "working_hours";

    /// <summary>Setting key holding the shop's street address (free text).</summary>
    public const string ShopAddressKey = "shop_address";

    /// <summary>Setting key holding the shipping note.</summary>
    public const string ShippingNoteKey = "shipping_note";

    /// <summary>Maximum number of custom fields exposed on the public shop payload.</summary>
    public const int MaxCustomFields = 20;

    /// <summary>Maximum length of one exposed custom field value.</summary>
    public const int MaxCustomFieldValueLength = 300;

    /// <summary>Maximum length of the free-text bio and shipping note exposed on the public shop payload.</summary>
    public const int MaxLongTextLength = 2000;

    /// <summary>Maximum number of support Telegram accounts exposed on the public shop payload.</summary>
    public const int MaxSupportAccounts = 5;

    /// <summary>Maximum length of a support account's merchant-authored label.</summary>
    public const int MaxSupportAccountLabelLength = 40;

    /// <summary>Maximum length of the exposed support phone number.</summary>
    public const int MaxSupportPhoneLength = 32;

    /// <summary>Maximum length of the exposed support e-mail address.</summary>
    public const int MaxSupportEmailLength = 254;

    /// <summary>Maximum length of the exposed Instagram handle/URL text.</summary>
    public const int MaxInstagramLength = 64;

    /// <summary>Maximum length of the exposed website URL.</summary>
    public const int MaxWebsiteLength = 300;

    /// <summary>Maximum length of the exposed working-hours text.</summary>
    public const int MaxWorkingHoursLength = 200;

    /// <summary>Maximum length of the exposed shop address.</summary>
    public const int MaxShopAddressLength = 300;

    private const string _websitePrefix = "https://";

    /// <summary>Accepted spellings of a Telegram profile link in front of a handle.</summary>
    private static readonly string[] _telegramLinkPrefixes = ["https://t.me/", "http://t.me/", "t.me/"];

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
        string? legacySupportTelegram = null;
        string? supportAccountsJson = null;
        string? supportPhone = null;
        string? supportEmail = null;
        string? telegramChannel = null;
        string? instagram = null;
        string? website = null;
        string? workingHours = null;
        string? shopAddress = null;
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
                    legacySupportTelegram ??= display;
                    continue;
                case SupportTelegramAccountsKey:
                    supportAccountsJson ??= display;
                    continue;
                case SupportPhoneKey:
                    supportPhone ??= NullIfEmpty(Truncate(display, MaxSupportPhoneLength));
                    continue;
                case SupportEmailKey:
                    supportEmail ??= NullIfEmpty(Truncate(display, MaxSupportEmailLength));
                    continue;
                case TelegramChannelKey:
                    telegramChannel ??= NormalizeAccountHandle(display);
                    continue;
                case InstagramKey:
                    instagram ??= NullIfEmpty(Truncate(display, MaxInstagramLength));
                    continue;
                case WebsiteKey:
                    website ??= NormalizeWebsite(display);
                    continue;
                case WorkingHoursKey:
                    workingHours ??= NullIfEmpty(Truncate(display, MaxWorkingHoursLength));
                    continue;
                case ShopAddressKey:
                    shopAddress ??= NullIfEmpty(Truncate(display, MaxShopAddressLength));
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

        var legacyHandle = NormalizeSupportTelegram(legacySupportTelegram);
        IReadOnlyList<StorefrontSupportAccountDto> accounts = ParseSupportAccounts(supportAccountsJson);

        // Fallback for shops that only ever had the legacy scalar (and for an array that came back empty):
        // the buyer still gets a real button, with no invented role label.
        if (accounts.Count == 0 && legacyHandle is not null)
        {
            accounts = [new StorefrontSupportAccountDto(null, legacyHandle)];
        }

        // Old clients only understand the scalar, so it must always name a usable account: the legacy key when
        // it is valid, otherwise the first account of the structured array.
        var supportTelegram = legacyHandle ?? (accounts.Count > 0 ? accounts[0].Username : null);

        var custom = customFields
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Take(MaxCustomFields)
            .Select(pair => new StorefrontCustomFieldDto(pair.Key, pair.Value))
            .ToList();

        return new StorefrontAboutContent(
            storeBio,
            supportTelegram,
            accounts,
            supportPhone,
            supportEmail,
            telegramChannel,
            instagram,
            website,
            workingHours,
            shopAddress,
            shippingNote,
            custom);
    }

    /// <summary>
    /// Parses the <c>support_telegram_accounts</c> array defensively: bad JSON, a non-array document, a missing
    /// <c>username</c>, an invalid handle and a duplicate handle are all dropped rather than surfaced.
    /// </summary>
    /// <param name="raw">
    /// The stored setting value — either a raw JSON array document or a JSON string wrapping one, as produced by
    /// <see cref="ParseSettingDisplayValue"/>.
    /// </param>
    public static IReadOnlyList<StorefrontSupportAccountDto> ParseSupportAccounts(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return [];
        }

        using var document = TryParseJson(raw);
        if (document is null)
        {
            return [];
        }

        if (document.RootElement.ValueKind == JsonValueKind.String)
        {
            // A value written as a JSON string that itself holds the array; one extra unwrap is enough.
            var inner = document.RootElement.GetString();
            if (string.IsNullOrWhiteSpace(inner))
            {
                return [];
            }

            using var innerDocument = TryParseJson(inner);
            return innerDocument is null ? [] : ReadAccounts(innerDocument.RootElement);
        }

        return ReadAccounts(document.RootElement);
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

    /// <summary>
    /// Normalises a handle the merchant may have pasted in any of the shapes the panel accepts: a bare handle,
    /// <c>@handle</c>, <c>t.me/handle</c> or <c>https://t.me/handle</c>. Returns <c>null</c> for anything that is
    /// not a plausible Telegram username.
    /// </summary>
    public static string? NormalizeAccountHandle(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var handle = raw.Trim();
        foreach (var prefix in _telegramLinkPrefixes)
        {
            if (handle.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                handle = handle[prefix.Length..];
                break;
            }
        }

        return NormalizeSupportTelegram(handle);
    }

    private static List<StorefrontSupportAccountDto> ReadAccounts(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var accounts = new List<StorefrontSupportAccountDto>(MaxSupportAccounts);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var entry in root.EnumerateArray())
        {
            if (accounts.Count >= MaxSupportAccounts)
            {
                break;
            }

            if (entry.ValueKind != JsonValueKind.Object ||
                !entry.TryGetProperty("username", out var usernameElement) ||
                usernameElement.ValueKind != JsonValueKind.String)
            {
                continue;
            }

            var username = NormalizeAccountHandle(usernameElement.GetString());
            if (username is null || !seen.Add(username))
            {
                continue;
            }

            string? label = null;
            if (entry.TryGetProperty("label", out var labelElement) &&
                labelElement.ValueKind == JsonValueKind.String)
            {
                label = NullIfEmpty(
                    Truncate(labelElement.GetString()?.Trim() ?? string.Empty, MaxSupportAccountLabelLength));
            }

            accounts.Add(new StorefrontSupportAccountDto(label, username));
        }

        return accounts;
    }

    private static JsonDocument? TryParseJson(string text)
    {
        try
        {
            return JsonDocument.Parse(text);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>A website is only published when it is an absolute <c>https:</c> URL; anything else is dropped.</summary>
    private static string? NormalizeWebsite(string display)
    {
        if (!display.StartsWith(_websitePrefix, StringComparison.Ordinal) || display.Length == _websitePrefix.Length)
        {
            return null;
        }

        return Truncate(display, MaxWebsiteLength);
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
    IReadOnlyList<StorefrontSupportAccountDto> SupportTelegramAccounts,
    string? SupportPhone,
    string? SupportEmail,
    string? TelegramChannel,
    string? Instagram,
    string? Website,
    string? WorkingHours,
    string? ShopAddress,
    string? ShippingNote,
    IReadOnlyList<StorefrontCustomFieldDto> CustomFields);
