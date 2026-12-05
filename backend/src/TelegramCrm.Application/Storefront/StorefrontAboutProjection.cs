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
/// Keys are trimmed before every check, then the consumed keys are matched case-insensitively, so a
/// merchant-entered <c>Instagram </c> reaches the buyer as <c>instagram</c> instead of being silently dropped.
/// A custom key, by contrast, is published with the merchant's own spelling (W8-7): «راهنمای سایز» stays
/// «راهنمای سایز», and <c>Size Guide</c> stays <c>Size Guide</c> — neither lower-cased nor transliterated. No
/// row identity (<c>Id</c>, <c>TenantId</c>, timestamps) ever reaches this projection.
/// </para>
/// <para>
/// The structured contact keys of W6-8 (<c>support_telegram_accounts</c>, <c>support_phone</c>,
/// <c>support_email</c>, <c>telegram_channel</c>, <c>instagram</c>, <c>website</c>, <c>working_hours</c>,
/// <c>shop_address</c>) are consumed by their own fields and are never repeated in <c>customFields</c>: they
/// are settings, not merchant-authored labels. The legacy <c>support_telegram</c> key keeps its exact old
/// meaning and mirrors the first account's handle, so a client built before W6-8 keeps working.
/// </para>
/// <para>
/// W7-1 adds the multi-value twins of the five contact scalars (<c>support_phones</c>, <c>support_emails</c>,
/// <c>telegram_channels</c>, <c>instagram_profiles</c>, <c>websites</c>), stored on the same key/value table as
/// JSON string arrays. They are consumed settings too: never repeated in <c>customFields</c>. A channel's list
/// wins when it holds at least one usable entry, a shop that only ever wrote the scalar still gets a one-item
/// list, and the scalar field always mirrors the list's first entry so an old client keeps working.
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

    /// <summary>Setting key holding the JSON array of support phone numbers (W7-1).</summary>
    public const string SupportPhonesKey = "support_phones";

    /// <summary>Setting key holding the JSON array of support e-mail addresses (W7-1).</summary>
    public const string SupportEmailsKey = "support_emails";

    /// <summary>Setting key holding the JSON array of Telegram channel handles (W7-1).</summary>
    public const string TelegramChannelsKey = "telegram_channels";

    /// <summary>Setting key holding the JSON array of Instagram handles (W7-1).</summary>
    public const string InstagramProfilesKey = "instagram_profiles";

    /// <summary>Setting key holding the JSON array of website URLs (W7-1).</summary>
    public const string WebsitesKey = "websites";

    /// <summary>Setting key holding the shop's working hours (free text).</summary>
    public const string WorkingHoursKey = "working_hours";

    /// <summary>Setting key holding the shop's street address (free text).</summary>
    public const string ShopAddressKey = "shop_address";

    /// <summary>Setting key holding the shipping note.</summary>
    public const string ShippingNoteKey = "shipping_note";

    /// <summary>Every key this projection consumes; none of them may reach `customFields` (F-5).</summary>
    public static readonly IReadOnlyList<string> ConsumedKeys =
    [
        StoreBioKey, SupportTelegramKey, SupportTelegramAccountsKey,
        SupportPhoneKey, SupportPhonesKey, SupportEmailKey, SupportEmailsKey,
        TelegramChannelKey, TelegramChannelsKey, InstagramKey, InstagramProfilesKey,
        WebsiteKey, WebsitesKey, WorkingHoursKey, ShopAddressKey, ShippingNoteKey,
    ];

    /// <summary>Maximum number of custom fields exposed on the public shop payload.</summary>
    public const int MaxCustomFields = 20;

    /// <summary>Maximum length of one exposed custom field value.</summary>
    public const int MaxCustomFieldValueLength = 300;

    /// <summary>
    /// Maximum length of one exposed custom-field name, measured on the trimmed key. Persian/Arabic text counts
    /// one UTF-16 code unit per letter, exactly like <see cref="string.Length"/>; the public-key regex and this
    /// constant must agree (the regex is written with the same <c>64</c>).
    /// </summary>
    public const int MaxCustomFieldKeyLength = 64;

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

    /// <summary>Maximum number of values accepted per multi-value contact channel (W7-1).</summary>
    public const int MaxContactListItems = 5;

    /// <summary>
    /// Maximum length of one Telegram channel handle. The accepted handle grammar
    /// (<see cref="SupportHandleRegex"/>) already caps it at 32 characters; the constant exists so the write-side
    /// validator and the projection reject an over-long entry on the same rule.
    /// </summary>
    public const int MaxTelegramChannelLength = 32;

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
        string? supportPhonesJson = null;
        string? supportEmailsJson = null;
        string? telegramChannelsJson = null;
        string? instagramProfilesJson = null;
        string? websitesJson = null;
        string? workingHours = null;
        string? shopAddress = null;
        string? shippingNote = null;
        var customFields = new Dictionary<string, string>(StringComparer.Ordinal);

        foreach (var setting in settings)
        {
            var customKey = setting.Key.Trim();
            if (customKey.Length == 0)
            {
                continue;
            }

            // Consumed keys are matched case-insensitively; a custom field keeps the merchant's own spelling.
            var key = customKey.ToLowerInvariant();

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
                case SupportPhonesKey:
                    supportPhonesJson ??= display;
                    continue;
                case SupportEmailKey:
                    supportEmail ??= NullIfEmpty(Truncate(display, MaxSupportEmailLength));
                    continue;
                case SupportEmailsKey:
                    supportEmailsJson ??= display;
                    continue;
                case TelegramChannelKey:
                    telegramChannel ??= NormalizeAccountHandle(display);
                    continue;
                case TelegramChannelsKey:
                    telegramChannelsJson ??= display;
                    continue;
                case InstagramKey:
                    instagram ??= NullIfEmpty(Truncate(display, MaxInstagramLength));
                    continue;
                case InstagramProfilesKey:
                    instagramProfilesJson ??= display;
                    continue;
                case WebsiteKey:
                    website ??= NormalizeWebsite(display);
                    continue;
                case WebsitesKey:
                    websitesJson ??= display;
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

            if (display.Length == 0 || !IsPublicCustomKey(customKey, key))
            {
                continue;
            }

            customFields.TryAdd(customKey, Truncate(display, MaxCustomFieldValueLength));
        }

        // W7-1: one list per contact channel. The list is authoritative when it holds a usable entry,
        // otherwise the already-projected legacy scalar becomes the one-item list, and the scalar field is
        // re-pointed at item 1 so both shapes always agree.
        var supportPhones = ResolveContactChannel(supportPhonesJson, supportPhone, StorefrontContactChannel.Phone);
        supportPhone = supportPhones.Count > 0 ? supportPhones[0] : null;

        var supportEmails = ResolveContactChannel(supportEmailsJson, supportEmail, StorefrontContactChannel.Email);
        supportEmail = supportEmails.Count > 0 ? supportEmails[0] : null;

        var telegramChannels = ResolveContactChannel(
            telegramChannelsJson, telegramChannel, StorefrontContactChannel.TelegramChannel);
        telegramChannel = telegramChannels.Count > 0 ? telegramChannels[0] : null;

        var instagramProfiles = ResolveContactChannel(
            instagramProfilesJson, instagram, StorefrontContactChannel.Instagram);
        instagram = instagramProfiles.Count > 0 ? instagramProfiles[0] : null;

        var websites = ResolveContactChannel(websitesJson, website, StorefrontContactChannel.Website);
        website = websites.Count > 0 ? websites[0] : null;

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
            supportPhones,
            supportEmail,
            supportEmails,
            telegramChannel,
            telegramChannels,
            instagram,
            instagramProfiles,
            website,
            websites,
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
    /// Reads a W7-1 multi-value contact setting (<c>support_phones</c>, <c>support_emails</c>,
    /// <c>telegram_channels</c>, <c>instagram_profiles</c>, <c>websites</c>) as a JSON array of strings.
    /// </summary>
    /// <remarks>
    /// Defensive in the same way <see cref="ParseSupportAccounts"/> is: bad JSON, a non-array document, a
    /// non-string entry and an entry that cannot be published are dropped rather than surfaced, duplicates are
    /// not repeated, and the result never exceeds <see cref="MaxContactListItems"/>. A value stored as a JSON
    /// string wrapping the array is unwrapped once, mirroring the merchant panel's <c>jsonb</c> writes.
    /// </remarks>
    /// <param name="raw">The stored setting value (raw or JSON-string-wrapped array document).</param>
    /// <param name="channel">Which contact channel the entries belong to; drives the per-entry rules.</param>
    public static IReadOnlyList<string> ParseContactList(string? raw, StorefrontContactChannel channel)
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
            var inner = document.RootElement.GetString();
            if (string.IsNullOrWhiteSpace(inner))
            {
                return [];
            }

            using var innerDocument = TryParseJson(inner);
            return innerDocument is null ? [] : ReadContactEntries(innerDocument.RootElement, channel);
        }

        return ReadContactEntries(document.RootElement, channel);
    }

    /// <summary>
    /// Normalises one entry of a multi-value contact channel exactly the way the public payload renders it, or
    /// returns <c>null</c> when the entry must not be published: a blank, an invalid Telegram handle, a website
    /// that is not an absolute <c>https:</c> URL, an e-mail without <c>@</c>, or an over-long value.
    /// </summary>
    /// <remarks>
    /// An over-long entry is dropped rather than truncated — unlike the legacy scalar fields, whose truncation
    /// predates W7-1 — because half a phone number or half an e-mail is not the value the merchant wrote. The
    /// write-side validator rejects it with <c>400</c>, so this only tolerates a hand-edited row.
    /// </remarks>
    public static string? NormalizeContactEntry(string? raw, StorefrontContactChannel channel)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var value = raw.Trim();

        return channel switch
        {
            StorefrontContactChannel.Phone =>
                value.Length <= MaxSupportPhoneLength ? value : null,
            StorefrontContactChannel.Email =>
                value.Length <= MaxSupportEmailLength && value.Contains('@') ? value : null,
            StorefrontContactChannel.TelegramChannel =>
                NormalizeAccountHandle(value) is { Length: <= MaxTelegramChannelLength } handle ? handle : null,
            StorefrontContactChannel.Instagram =>
                value.Length <= MaxInstagramLength ? value : null,
            StorefrontContactChannel.Website =>
                value.Length <= MaxWebsiteLength ? NormalizeWebsite(value) : null,
            _ => null,
        };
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

    private static List<string> ReadContactEntries(JsonElement root, StorefrontContactChannel channel)
    {
        if (root.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var entries = new List<string>(MaxContactListItems);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var entry in root.EnumerateArray())
        {
            if (entries.Count >= MaxContactListItems)
            {
                break;
            }

            var value = entry.ValueKind == JsonValueKind.String
                ? NormalizeContactEntry(entry.GetString(), channel)
                : null;

            if (value is null || !seen.Add(value))
            {
                continue;
            }

            entries.Add(value);
        }

        return entries;
    }

    /// <summary>
    /// Resolves one contact channel of W7-1: the list wins when it holds at least one usable entry, otherwise
    /// the already-projected legacy scalar becomes a one-item list. Returns an empty list when neither shape
    /// holds a publishable value, so the projection never invents an entry.
    /// </summary>
    /// <remarks>
    /// The scalar is not re-normalised here: the projection already applied the channel's scalar rules (handle
    /// validation, the <c>https:</c> prefix, and the legacy truncation), and re-checking a truncated value —
    /// an e-mail cut at 254 characters may no longer contain its <c>@</c> — would silently drop a value that
    /// existing clients still read.
    /// </remarks>
    private static IReadOnlyList<string> ResolveContactChannel(
        string? rawList,
        string? scalar,
        StorefrontContactChannel channel)
    {
        var entries = ParseContactList(rawList, channel);
        if (entries.Count > 0)
        {
            return entries;
        }

        return scalar is null ? [] : [scalar];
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

    /// <summary>
    /// The single public gate for a custom-field name (W8-7): the trimmed key must survive the character/length
    /// grammar and must not be reserved. <paramref name="normalizedKey"/> is the lower-cased form, so the
    /// reserved-segment filter keeps its case-insensitive meaning while the published key stays verbatim.
    /// </summary>
    private static bool IsPublicCustomKey(string key, string normalizedKey) =>
        CustomFieldKeyRegex().IsMatch(key) && !IsReservedKey(normalizedKey);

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

    /// <summary>
    /// Any printable character, 1–<see cref="MaxCustomFieldKeyLength"/> UTF-16 code units: Persian, Arabic,
    /// upper/lower Latin, digits, spaces and punctuation all pass; the C0 controls and DEL
    /// (<c>\0..\x1F</c>, <c>\x7F</c>) do not — a name carrying one is never published. Input is already
    /// trimmed, and <c>\z</c> (not <c>$</c>) closes the match so a trailing newline cannot slip through.
    /// Keep the <c>64</c> in step with <see cref="MaxCustomFieldKeyLength"/>.
    /// </summary>
    [GeneratedRegex(@"\A[^\x00-\x1F\x7F]{1,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex CustomFieldKeyRegex();
}

/// <summary>
/// The five multi-value contact channels of W7-1. Each channel has a legacy scalar setting key and a JSON
/// string-array setting key; the channel kind decides how an entry is validated and rendered.
/// </summary>
public enum StorefrontContactChannel
{
    /// <summary>Support phone number — free text, capped at <see cref="StorefrontAboutProjection.MaxSupportPhoneLength"/>.</summary>
    Phone,

    /// <summary>Support e-mail address — must contain <c>@</c>.</summary>
    Email,

    /// <summary>Telegram channel handle — normalised through <see cref="StorefrontAboutProjection.NormalizeAccountHandle"/>.</summary>
    TelegramChannel,

    /// <summary>Instagram profile — free text, capped at <see cref="StorefrontAboutProjection.MaxInstagramLength"/>.</summary>
    Instagram,

    /// <summary>Website URL — absolute <c>https:</c> only.</summary>
    Website,
}

/// <summary>Projected «About &amp; Support» content of one shop, ready to append to <see cref="StorefrontShopDto"/>.</summary>
public sealed record StorefrontAboutContent(
    string? StoreBio,
    string? SupportTelegram,
    IReadOnlyList<StorefrontSupportAccountDto> SupportTelegramAccounts,
    string? SupportPhone,
    IReadOnlyList<string> SupportPhones,
    string? SupportEmail,
    IReadOnlyList<string> SupportEmails,
    string? TelegramChannel,
    IReadOnlyList<string> TelegramChannels,
    string? Instagram,
    IReadOnlyList<string> Instagrams,
    string? Website,
    IReadOnlyList<string> Websites,
    string? WorkingHours,
    string? ShopAddress,
    string? ShippingNote,
    IReadOnlyList<StorefrontCustomFieldDto> CustomFields);
